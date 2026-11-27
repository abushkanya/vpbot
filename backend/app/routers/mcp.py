"""MCP server CRUD, live tool discovery, and OAuth 2.1 metadata endpoints."""

import time
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import McpServerRow
from app.schemas import McpCreateIn
from app.services.mcp_manager import discover_oauth_metadata, inspect_mcp_server
from app.services.vault import vault_crypto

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
    return {"ok": True}
