"""MCP client manager supporting Streamable HTTP, stdio, and OAuth 2.1 metadata discovery."""

import json
import shlex
import time
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import urlparse

import httpx
try:
    import httpx2 as _mcp_http  # mcp >= 2.x uses httpx2
except ImportError:
    import httpx as _mcp_http  # type: ignore[no-redef]
from langchain_core.tools import StructuredTool
from mcp import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client
from mcp.client.streamable_http import streamable_http_client
from pydantic import BaseModel, Field, create_model

from app.models import McpServerRow
from app.services.vault import vault_crypto


def _decrypt_headers(row: McpServerRow) -> dict[str, str]:
    headers: dict[str, str] = {}
    if row.headers_enc:
        try:
            headers.update(vault_crypto.decrypt_dict(row.headers_enc))
        except Exception:
            pass
    if row.oauth_tokens_enc:
        try:
            tokens = vault_crypto.decrypt_dict(row.oauth_tokens_enc)
            access_token = tokens.get("access_token")
            if access_token:
                headers["Authorization"] = f"Bearer {access_token}"
        except Exception:
            pass
    return headers


def _decrypt_env(row: McpServerRow) -> dict[str, str] | None:
    if not row.env_enc:
        return None
    try:
        return {str(k): str(v) for k, v in vault_crypto.decrypt_dict(row.env_enc).items()}
    except Exception:
        return None


@asynccontextmanager
async def open_mcp_session(row: McpServerRow):
    """Open an initialized MCP ClientSession for HTTP or stdio transport."""
    if row.transport == "stdio":
        parts = shlex.split(row.endpoint)
        if not parts:
            raise ValueError("Empty stdio command for MCP server.")
        params = StdioServerParameters(
            command=parts[0],
            args=parts[1:],
            env=_decrypt_env(row),
        )
        async with stdio_client(params) as (read_stream, write_stream):
            async with ClientSession(read_stream, write_stream) as session:
                await session.initialize()
                yield session
    else:
        headers = _decrypt_headers(row)
        candidates = [row.endpoint]
        if not row.endpoint.endswith("/") and "?" not in row.endpoint:
            candidates.append(row.endpoint + "/")

        last_exc: BaseException | None = None
        for idx, url in enumerate(candidates):
            try:
                async with _mcp_http.AsyncClient(
                    headers=headers, timeout=30.0, follow_redirects=True
                ) as http_client:
                    async with streamable_http_client(url, http_client=http_client) as streams:
                        read_stream, write_stream = streams[0], streams[1]
                        async with ClientSession(read_stream, write_stream) as session:
                            await session.initialize()
                            row.endpoint = url
                            yield session
                            return
            except Exception as exc:
                last_exc = exc
                if idx + 1 < len(candidates):
                    continue
                raise
        if last_exc:
            raise last_exc


async def inspect_mcp_server(row: McpServerRow) -> dict[str, Any]:
    """Connect to an MCP server, discover tools, and report live status."""
    try:
        async with open_mcp_session(row) as session:
            result = await session.list_tools()
            tools = [
                {
                    "name": t.name,
                    "description": t.description or "",
                    "inputSchema": (
                        getattr(t, "input_schema", None)
                        or getattr(t, "inputSchema", None)
                        or {"type": "object", "properties": {}}
                    ),
                }
                for t in result.tools
            ]
            return {
                "status": "connected",
                "toolsCount": len(tools),
                "tools": tools,
                "error": None,
            }
    except Exception as exc:
        def _flatten(e: BaseException) -> str:
            parts = [f"{type(e).__name__}: {e}"]
            subs = getattr(e, "exceptions", None)
            if subs:
                for sub in subs:
                    parts.append(_flatten(sub))
            cause = getattr(e, "__cause__", None) or getattr(e, "__context__", None)
            if cause and cause is not e:
                parts.append(_flatten(cause))
            return " | ".join(parts)

        msg = _flatten(exc)
        low = msg.lower()
        needs_auth = (
            "401" in msg
            or "403" in msg
            or "unauthorized" in low
            or "invalid_token" in low
            or "oauth" in low
        )
        # Some MCP SDK transports wrap HTTP 401 as a generic MCPError without status code.
        # Probe the HTTP endpoint directly to detect 401/403 or WWW-Authenticate / OAuth metadata.
        if not needs_auth and row.transport in ("http", "sse") and row.endpoint.startswith(("http://", "https://")):
            try:
                probe_headers = _decrypt_headers(row)
                async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
                    resp = await client.post(
                        row.endpoint,
                        headers={
                            **probe_headers,
                            "Accept": "application/json, text/event-stream",
                            "Content-Type": "application/json",
                        },
                        json={
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "initialize",
                            "params": {
                                "protocolVersion": "2025-03-26",
                                "capabilities": {},
                                "clientInfo": {"name": "vpbot", "version": "1.0"},
                            },
                        },
                    )
                    if resp.status_code in (401, 403) or "www-authenticate" in {k.lower() for k in resp.headers.keys()}:
                        needs_auth = True
                        msg = f"HTTP {resp.status_code} Authorization required"
            except Exception:
                pass
        return {
            "status": "needs_auth" if needs_auth else "disconnected",
            "toolsCount": 0,
            "tools": [],
            "error": msg[:600],
        }


async def discover_oauth_metadata(endpoint: str) -> dict[str, Any]:
    """Probe RFC 9728 / RFC 8414 OAuth 2.1 metadata for a remote MCP server."""
    parsed = urlparse(endpoint)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    out: dict[str, Any] = {"origin": origin, "protectedResource": None, "authServer": None}
    async with httpx.AsyncClient(timeout=10.0) as client:
        for url, key in [
            (f"{origin}/.well-known/oauth-protected-resource", "protectedResource"),
            (f"{origin}/.well-known/oauth-authorization-server", "authServer"),
        ]:
            try:
                r = await client.get(url)
                if r.status_code == 200:
                    out[key] = r.json()
            except Exception:
                pass
    return out


async def call_mcp_tool(row: McpServerRow, tool_name: str, arguments: dict[str, Any]) -> str:
    """Invoke a single tool on an MCP server and flatten its content blocks to text."""
    async with open_mcp_session(row) as session:
        res = await session.call_tool(tool_name, arguments)
        parts: list[str] = []
        for block in res.content:
            text = getattr(block, "text", None)
            if text is not None:
                parts.append(str(text))
            else:
                parts.append(json.dumps(block.model_dump() if hasattr(block, "model_dump") else str(block), ensure_ascii=False))
        return "\n".join(parts) if parts else "OK"


def _json_schema_to_pydantic(model_name: str, schema: dict[str, Any]) -> type[BaseModel]:
    """Convert a JSON Schema object into a Pydantic v2 model for LangChain StructuredTool."""
    props = schema.get("properties", {}) if isinstance(schema, dict) else {}
    required = set(schema.get("required", [])) if isinstance(schema, dict) else set()
    fields: dict[str, Any] = {}

    type_map: dict[str, Any] = {
        "string": str,
        "integer": int,
        "number": float,
        "boolean": bool,
        "array": list[Any],
        "object": dict[str, Any],
    }

    for key, spec in props.items():
        if not isinstance(spec, dict):
            continue
        py_type = type_map.get(spec.get("type", "string"), Any)
        desc = spec.get("description", "")
        if key in required:
            fields[key] = (py_type, Field(..., description=desc))
        else:
            fields[key] = (py_type | None, Field(default=None, description=desc))

    return create_model(model_name, **fields)


async def build_langchain_tools_for_mcps(
    mcp_rows: list[McpServerRow],
    tool_log: list[dict[str, Any]],
) -> list[StructuredTool]:
    """Discover tools from all enabled MCP servers attached to a bot and wrap as LangChain tools."""
    lc_tools: list[StructuredTool] = []

    for row in mcp_rows:
        if not row.enabled:
            continue
        info = await inspect_mcp_server(row)
        if info["status"] != "connected":
            continue

        safe_srv = "".join(c if c.isalnum() else "_" for c in row.name).strip("_")[:24]
        for t_meta in info["tools"]:
            raw_name = t_meta["name"]
            lc_name = f"mcp_{safe_srv}_{raw_name}"[:60]
            args_model = _json_schema_to_pydantic(f"Args_{lc_name}", t_meta["inputSchema"])

            def _make_runner(srv_row: McpServerRow, t_name: str, full_name: str):
                async def _run(**kwargs: Any) -> str:
                    clean_args = {k: v for k, v in kwargs.items() if v is not None}
                    t0 = time.perf_counter()
                    try:
                        out = await call_mcp_tool(srv_row, t_name, clean_args)
                        dur = int((time.perf_counter() - t0) * 1000)
                        tool_log.append(
                            {
                                "id": f"tc-{int(time.time() * 1000)}",
                                "tool": f"mcp.{srv_row.name}.{t_name}",
                                "category": "mcp",
                                "input": json.dumps(clean_args, ensure_ascii=False)[:400],
                                "output": out[:800],
                                "durationMs": dur,
                                "status": "done",
                            }
                        )
                        return out[:6000]
                    except Exception as exc:
                        dur = int((time.perf_counter() - t0) * 1000)
                        err_txt = f"MCP error ({full_name}): {exc}"
                        tool_log.append(
                            {
                                "id": f"tc-{int(time.time() * 1000)}",
                                "tool": f"mcp.{srv_row.name}.{t_name}",
                                "category": "mcp",
                                "input": json.dumps(clean_args, ensure_ascii=False)[:400],
                                "output": err_txt[:800],
                                "durationMs": dur,
                                "status": "error",
                            }
                        )
                        return err_txt

                return _run

            lc_tools.append(
                StructuredTool.from_function(
                    coroutine=_make_runner(row, raw_name, lc_name),
                    name=lc_name,
                    description=f"[MCP: {row.name}] {t_meta['description'] or raw_name}",
                    args_schema=args_model,
                )
            )

    return lc_tools
