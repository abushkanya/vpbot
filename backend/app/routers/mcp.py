"""MCP server CRUD, live tool discovery, and OAuth 2.1 metadata endpoints."""

import time
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import McpServerRow, UserProfileRow
from app.schemas import McpCreateIn
from app.services.mcp_manager import discover_oauth_metadata, inspect_mcp_server, invalidate_mcp_cache
from app.services.mcp_oauth import exchange_oauth_code, start_mcp_oauth_flow
from app.services.vault import vault_crypto


class OAuthStartIn(BaseModel):
    clientId: str | None = None
    scope: str | None = None


class McpPatchIn(BaseModel):
    name: str | None = None
    description: str | None = None
    endpoint: str | None = None
    category: str | None = None

router = APIRouter(prefix="/api/mcp", tags=["mcp"])


def _serialize_mcp(m: McpServerRow) -> dict:
    return {
        "id": m.id,
        "name": m.name,
        "description": m.description,
        "category": m.category,
        "transport": m.transport,
        "authType": m.auth_type,
        "endpoint": m.endpoint,
        "enabled": m.enabled,
        "toolsCount": m.tools_count,
        "status": m.status,
    }


@router.get("")
async def list_mcps(db: AsyncSession = Depends(get_db)) -> list[dict]:
    rows = (await db.execute(select(McpServerRow))).scalars().all()
    return [_serialize_mcp(r) for r in rows]


@router.post("")
async def add_mcp(body: McpCreateIn, db: AsyncSession = Depends(get_db)) -> dict:
    mid = f"mcp-{int(time.time() * 1000)}"
    row = McpServerRow(
        id=mid,
        name=body.name.strip(),
        description=body.description.strip(),
        category=body.category,
        transport=body.transport,
        auth_type=body.authType,
        endpoint=body.endpoint.strip(),
        headers_enc=vault_crypto.encrypt_dict(body.headers) if body.headers else None,
        env_enc=vault_crypto.encrypt_dict(body.env) if body.env else None,
        enabled=body.enabled,
        tools_count=0,
        status="disconnected",
    )
    db.add(row)
    await db.commit()

    # Probe server immediately so UI shows real tool count and status
    info = await inspect_mcp_server(row)
    row.status = info["status"]
    row.tools_count = info["toolsCount"]
    await db.commit()

    return {
        **_serialize_mcp(row),
        "tools": info["tools"],
        "error": info["error"],
    }


@router.post("/{mcp_id}/test")
async def test_mcp(mcp_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(McpServerRow, mcp_id)
    if not row:
        raise HTTPException(404, "MCP server not found")
    info = await inspect_mcp_server(row)
    row.status = info["status"]
    row.tools_count = info["toolsCount"]
    await db.commit()
    return info


@router.get("/{mcp_id}/oauth-metadata")
async def mcp_oauth_metadata(mcp_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(McpServerRow, mcp_id)
    if not row:
        raise HTTPException(404, "MCP server not found")
    if row.transport == "stdio":
        raise HTTPException(400, "OAuth metadata applies only to remote HTTP/SSE MCP servers")
    return await discover_oauth_metadata(row.endpoint)


@router.post("/{mcp_id}/oauth/start")
async def mcp_oauth_start(
    mcp_id: str,
    request: Request,
    body: OAuthStartIn | None = None,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Start OAuth 2.1 + PKCE authorization flow for a remote MCP server."""
    row = await db.get(McpServerRow, mcp_id)
    if not row:
        raise HTTPException(404, "MCP server not found")

    profile = await db.get(UserProfileRow, 1)
    public_url = (profile.public_url or "").strip().rstrip("/") if profile else ""
    if public_url:
        redirect_uri = f"{public_url}/api/mcp/oauth/callback"
    else:
        redirect_uri = str(request.url_for("mcp_oauth_callback"))
        fwd_proto = (request.headers.get("x-forwarded-proto") or "").lower()
        cf_visitor = (request.headers.get("cf-visitor") or "").lower()
        host = (request.headers.get("host") or "").lower()
        is_local = host.startswith("localhost") or host.startswith("127.0.0.1")
        if redirect_uri.startswith("http://") and (
            fwd_proto == "https" or '"https"' in cf_visitor or not is_local
        ):
            redirect_uri = "https://" + redirect_uri[len("http://"):]

    try:
        return await start_mcp_oauth_flow(
            mcp_id=row.id,
            endpoint=row.endpoint,
            redirect_uri=redirect_uri,
            client_id=body.clientId if body else None,
            scope=body.scope if body else None,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/oauth/callback", name="mcp_oauth_callback")
async def mcp_oauth_callback(
    state: str,
    code: str,
    db: AsyncSession = Depends(get_db),
) -> HTMLResponse:
    """Receive OAuth 2.1 callback, encrypt tokens in DB, and re-inspect MCP tools."""
    try:
        mcp_id, tokens = await exchange_oauth_code(state, code)
    except ValueError as exc:
        return HTMLResponse(
            f"<html><body style='font-family:sans-serif;padding:24px'><h3>OAuth error</h3><p>{exc}</p></body></html>",
            status_code=400,
        )

    row = await db.get(McpServerRow, mcp_id)
    if not row:
        return HTMLResponse("<html><body>MCP server not found.</body></html>", status_code=404)

    row.oauth_tokens_enc = vault_crypto.encrypt_dict(tokens)
    row.auth_type = "oauth"
    await db.commit()

    info = await inspect_mcp_server(row)
    row.status = info["status"]
    row.tools_count = info["toolsCount"]
    await db.commit()

    ok = info["status"] == "connected"
    status_title = f"MCP «{row.name}» подключён ({row.tools_count} tools)" if ok else f"Токен сохранён, но подключение не прошло"
    status_detail = (
        "Можно закрывать вкладку — инструменты уже доступны боту."
        if ok
        else (info.get("error") or "Проверь настройки сервера на странице MCP.")
    )
    return HTMLResponse(
        f"""
        <!doctype html>
        <html><body style="font-family:system-ui,-apple-system,sans-serif;padding:40px 20px;text-align:center;color:#18181b">
          <h3 style="margin:0 0 8px">{status_title}</h3>
          <p style="margin:0 0 20px;color:#71717a;font-size:14px">{status_detail}</p>
          <a href="/mcp" style="display:inline-block;padding:8px 16px;border-radius:8px;background:#18181b;color:#fff;text-decoration:none;font-size:13px">Вернуться в vpbot</a>
          <script>
            if (window.opener) {{
              window.opener.postMessage({{ type: 'vpbot-mcp-oauth-done', mcpId: '{row.id}', status: '{row.status}', toolsCount: {row.tools_count} }}, '*');
              setTimeout(() => window.close(), 900);
            }} else {{
              setTimeout(() => {{ window.location.href = '/mcp'; }}, 1200);
            }}
          </script>
        </body></html>
        """
    )


@router.patch("/{mcp_id}")
async def update_mcp(mcp_id: str, body: McpPatchIn, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(McpServerRow, mcp_id)
    if not row:
        raise HTTPException(404, "MCP server not found")
    if body.name is not None and body.name.strip():
        row.name = body.name.strip()
    if body.description is not None:
        row.description = body.description.strip()
    if body.endpoint is not None and body.endpoint.strip():
        row.endpoint = body.endpoint.strip()
        invalidate_mcp_cache(row.id)
    if body.category is not None and body.category.strip():
        row.category = body.category.strip()
    await db.commit()
    return _serialize_mcp(row)


@router.patch("/{mcp_id}/toggle")
async def toggle_mcp(mcp_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(McpServerRow, mcp_id)
    if not row:
        raise HTTPException(404, "MCP server not found")
    row.enabled = not row.enabled
    await db.commit()
    return _serialize_mcp(row)


@router.delete("/{mcp_id}")
async def delete_mcp(mcp_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(McpServerRow, mcp_id)
    if row:
        await db.delete(row)
        await db.commit()
    invalidate_mcp_cache(mcp_id)
    return {"ok": True}
