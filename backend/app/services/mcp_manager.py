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


async def _try_refresh_oauth_row(row: McpServerRow, force: bool = False) -> bool:
    """Refresh OAuth access_token for an MCP row if expired (or forced on 401) and persist to DB."""
    if not row.oauth_tokens_enc:
        return False
    try:
        tokens = vault_crypto.decrypt_dict(row.oauth_tokens_enc)
    except Exception:
        return False
    if not tokens.get("refresh_token"):
        return False

    if not force:
        obtained = float(tokens.get("_obtained_at") or 0)
        expires_in = float(tokens.get("expires_in") or 0)
        if obtained > 0 and expires_in > 0 and (time.time() - obtained) < max(60.0, expires_in - 60.0):
            return False

    try:
        from app.services.mcp_oauth import refresh_mcp_oauth_tokens
        from app.database import async_session_factory

        merged = await refresh_mcp_oauth_tokens(row.endpoint, tokens)
        if not merged:
            return False
        enc = vault_crypto.encrypt_dict(merged)
        row.oauth_tokens_enc = enc
        async with async_session_factory() as db:
            db_row = await db.get(McpServerRow, row.id)
            if db_row:
                db_row.oauth_tokens_enc = enc
                db_row.status = "connected"
                await db.commit()
        invalidate_mcp_cache(row.id)
        return True
    except Exception:
        return False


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
        await _try_refresh_oauth_row(row, force=False)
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


_MCP_TOOLS_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_MCP_CACHE_TTL_SEC = 600.0


def invalidate_mcp_cache(mcp_id: str | None = None) -> None:
    """Clear cached tool manifest for one MCP server or all servers."""
    if mcp_id is None:
        _MCP_TOOLS_CACHE.clear()
    else:
        _MCP_TOOLS_CACHE.pop(mcp_id, None)


async def get_mcp_tools_cached(row: McpServerRow, force_refresh: bool = False) -> list[dict[str, Any]]:
    """Return cached tool definitions for an MCP server, fetching live only on miss/expiry."""
    now = time.time()
    if not force_refresh:
        cached = _MCP_TOOLS_CACHE.get(row.id)
        if cached and (now - cached[0]) < _MCP_CACHE_TTL_SEC:
            return cached[1]
    info = await inspect_mcp_server(row)
    if info["status"] == "connected":
        _MCP_TOOLS_CACHE[row.id] = (now, info["tools"])
        return info["tools"]
    return _MCP_TOOLS_CACHE.get(row.id, (0.0, []))[1]


async def inspect_mcp_server(row: McpServerRow, _retried_refresh: bool = False) -> dict[str, Any]:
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
            _MCP_TOOLS_CACHE[row.id] = (time.time(), tools)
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
        if needs_auth and not _retried_refresh and await _try_refresh_oauth_row(row, force=True):
            return await inspect_mcp_server(row, _retried_refresh=True)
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
    try:
        async with open_mcp_session(row) as session:
            res = await session.call_tool(tool_name, arguments)
    except Exception:
        if await _try_refresh_oauth_row(row, force=True):
            async with open_mcp_session(row) as session:
                res = await session.call_tool(tool_name, arguments)
        else:
            raise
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


class _McpSearchArgs(BaseModel):
    query: str = Field(
        default="",
        description="Keywords to search tool names & descriptions (leave empty with server set to browse a server's tools).",
    )
    server: str = Field(
        default="",
        description="Optional MCP server name to filter by (e.g. 'nano', 'notion', 'scrapecreators').",
    )
    limit: int = Field(
        default=10,
        description="Max matching tools to return (1-25).",
    )


class _McpCallArgs(BaseModel):
    server: str = Field(
        ...,
        description="MCP server name (exact name from the Attached MCP servers list, e.g. 'nano', 'notion').",
    )
    tool_name: str = Field(
        ...,
        description="Exact tool name returned by mcp_search.",
    )
    arguments: dict[str, Any] = Field(
        default_factory=dict,
        description="JSON object of arguments matching the tool's inputSchema.",
    )


async def build_langchain_tools_for_mcps(
    mcp_rows: list[McpServerRow],
    tool_log: list[dict[str, Any]],
) -> list[StructuredTool]:
    """Expose lazy MCP discovery & execution (mcp_search + mcp_call) instead of dumping hundreds of schemas."""
    enabled_rows = [r for r in mcp_rows if r.enabled]
    if not enabled_rows:
        return []

    by_name = {r.name.lower(): r for r in enabled_rows}
    by_id = {r.id: r for r in enabled_rows}

    def _resolve_server(name_or_id: str) -> McpServerRow | None:
        key = (name_or_id or "").strip().lower()
        if not key:
            return None
        if key in by_name:
            return by_name[key]
        if name_or_id.strip() in by_id:
            return by_id[name_or_id.strip()]
        for k, row in by_name.items():
            if key in k or k in key:
                return row
        return None

    async def _run_search(query: str = "", server: str = "", limit: int = 10) -> str:
        t0 = time.perf_counter()
        cap = max(1, min(25, int(limit or 10)))
        targets = enabled_rows
        if server.strip():
            matched = _resolve_server(server)
            if not matched:
                avail = ", ".join(r.name for r in enabled_rows)
                return f"MCP server '{server}' not found. Available: {avail}"
            targets = [matched]

        tokens = [tok for tok in "".join(c if c.isalnum() else " " for c in query.lower()).split() if tok]
        scored: list[tuple[int, str, dict[str, Any]]] = []
        server_errors: list[str] = []

        for srv in targets:
            now = time.time()
            cached = _MCP_TOOLS_CACHE.get(srv.id)
            if cached and (now - cached[0]) < _MCP_CACHE_TTL_SEC:
                tools = cached[1]
            else:
                info = await inspect_mcp_server(srv)
                if info["status"] == "connected":
                    tools = info["tools"]
                else:
                    tools = []
                    err_msg = info.get("error") or info["status"]
                    if info["status"] == "needs_auth":
                        # Mark server as needs_auth in DB and try to generate a fresh OAuth re-auth link
                        auth_hint = f"MCP '{srv.name}' OAuth token expired (needs_auth: {err_msg})."
                        try:
                            from app.database import async_session_factory
                            from app.models import UserProfileRow
                            from app.services.mcp_oauth import start_mcp_oauth_flow

                            async with async_session_factory() as err_db:
                                db_srv = await err_db.get(McpServerRow, srv.id)
                                if db_srv:
                                    db_srv.status = "needs_auth"
                                prof = await err_db.get(UserProfileRow, 1)
                                pub = (prof.public_url or "").strip().rstrip("/") if prof else ""
                                await err_db.commit()
                            redir = f"{pub}/api/mcp/oauth/callback" if pub else "http://localhost:8000/api/mcp/oauth/callback"
                            flow = await start_mcp_oauth_flow(srv.id, srv.endpoint, redir)
                            if flow.get("authorizationUrl"):
                                auth_hint += f" Give user this 1-click re-auth link: [Авторизовать {srv.name}]({flow['authorizationUrl']})"
                        except Exception:
                            auth_hint += " Ask user to click 'Авторизовать' on the MCP page."
                        server_errors.append(auth_hint)
                    else:
                        server_errors.append(f"MCP '{srv.name}' unavailable ({err_msg}).")

            for t_meta in tools:
                t_name = str(t_meta.get("name") or "")
                t_desc = str(t_meta.get("description") or "")
                hay_name = t_name.lower()
                hay_desc = t_desc.lower()
                hay_srv = srv.name.lower()
                if not tokens:
                    scored.append((1, srv.name, t_meta))
                else:
                    score = 0
                    for tok in tokens:
                        if tok in hay_name:
                            score += 5
                        if tok in hay_desc:
                            score += 2
                        if tok in hay_srv:
                            score += 3
                    if score > 0:
                        scored.append((score, srv.name, t_meta))

        scored.sort(key=lambda item: (-item[0], item[1], str(item[2].get("name") or "")))
        top = scored[:cap]

        if not top:
            if server_errors:
                out = "\n".join(server_errors)
            else:
                out = (
                    f"No MCP tools matched query='{query}'"
                    + (f" on server='{server}'" if server else "")
                    + ". Try broader English keywords or call mcp_search with empty query and a specific server name."
                )
        else:
            lines: list[str] = []
            if server_errors:
                lines.extend(server_errors)
            lines.append(f"Found {len(scored)} matching MCP tool(s) (showing top {len(top)}):")
            include_schema = bool(tokens) or len(top) <= 12
            for _, srv_name, t_meta in top:
                t_name = t_meta.get("name", "")
                t_desc = " ".join(str(t_meta.get("description") or "").split())[:220]
                if include_schema:
                    schema_str = json.dumps(t_meta.get("inputSchema") or {}, ensure_ascii=False)
                    if len(schema_str) > 900:
                        schema_str = schema_str[:900] + "..."
                    lines.append(f"- {srv_name}.{t_name}: {t_desc}\n  schema: {schema_str}")
                else:
                    lines.append(f"- {srv_name}.{t_name}: {t_desc}")
            out = "\n".join(lines)

        dur = int((time.perf_counter() - t0) * 1000)
        tool_log.append(
            {
                "id": f"tc-{int(time.time() * 1000)}",
                "tool": "mcp.search",
                "category": "mcp",
                "input": json.dumps({"query": query, "server": server, "limit": cap}, ensure_ascii=False),
                "output": out[:800],
                "durationMs": dur,
                "status": "done",
            }
        )
        return out[:12000]

    async def _run_call(server: str, tool_name: str, arguments: dict[str, Any] | None = None) -> str:
        t0 = time.perf_counter()
        srv_row = _resolve_server(server)
        if not srv_row:
            avail = ", ".join(r.name for r in enabled_rows)
            return f"MCP server '{server}' not found. Available: {avail}"

        clean_args = {k: v for k, v in (arguments or {}).items() if v is not None}
        try:
            out = await call_mcp_tool(srv_row, tool_name, clean_args)
            dur = int((time.perf_counter() - t0) * 1000)
            tool_log.append(
                {
                    "id": f"tc-{int(time.time() * 1000)}",
                    "tool": f"mcp.{srv_row.name}.{tool_name}",
                    "category": "mcp",
                    "input": json.dumps(clean_args, ensure_ascii=False)[:400],
                    "output": out[:800],
                    "durationMs": dur,
                    "status": "done",
                }
            )
            return out[:8000]
        except Exception as exc:
            dur = int((time.perf_counter() - t0) * 1000)
            err_txt = f"MCP error ({srv_row.name}.{tool_name}): {exc}"
            tool_log.append(
                {
                    "id": f"tc-{int(time.time() * 1000)}",
                    "tool": f"mcp.{srv_row.name}.{tool_name}",
                    "category": "mcp",
                    "input": json.dumps(clean_args, ensure_ascii=False)[:400],
                    "output": err_txt[:800],
                    "durationMs": dur,
                    "status": "error",
                }
            )
            return err_txt

    return [
        StructuredTool.from_function(
            coroutine=_run_search,
            name="mcp_search",
            description=(
                "Search available tools across connected MCP servers and inspect their exact JSON parameter schemas. "
                "Always call this before mcp_call if you don't know the exact tool_name or required arguments."
            ),
            args_schema=_McpSearchArgs,
        ),
        StructuredTool.from_function(
            coroutine=_run_call,
            name="mcp_call",
            description=(
                "Execute a tool on a connected MCP server using its server name, exact tool_name (from mcp_search), and arguments dict."
            ),
            args_schema=_McpCallArgs,
        ),
    ]
