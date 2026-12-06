"""Server host management: 3-step SSH ed25519 keygen/verify and reverse-connect tokens."""

import json
import time
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import ServerHostRow
from app.schemas import ServerPrepareSshIn, ServerReverseCreateIn
from app.services.ssh_manager import (
    generate_ed25519_keypair,
    generate_reverse_token,
    test_ssh_connection,
)
from app.services.vault import vault_crypto

router = APIRouter(prefix="/api/servers", tags=["servers"])


def _serialize_server(s: ServerHostRow) -> dict:
    return {
        "id": s.id,
        "name": s.name,
        "host": s.host,
        "port": s.port,
        "user": s.username,
        "isLocal": s.is_local,
        "connectionType": s.connection_type,
        "shell": s.shell,
        "telemetryConfigured": s.telemetry_configured,
        "specs": s.specs,
        "status": s.status,
        "cpu": s.cpu,
        "ram": s.ram,
        "disk": s.disk,
        "tags": json.loads(s.tags_json or "[]"),
    }


@router.post("/ssh/prepare")
async def prepare_ssh_server(
    body: ServerPrepareSshIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Step 1: persist host, generate unique ed25519 keypair, return authorized_keys command."""
    sid = f"srv-{int(time.time() * 1000)}"
    priv_pem, pub_openssh = generate_ed25519_keypair(comment=f"vpbot@{body.name.strip()}")

    row = ServerHostRow(
        id=sid,
        name=body.name.strip(),
        host=body.host.strip(),
        port=body.port,
        username=body.user.strip() or "root",
        is_local=False,
        connection_type="ssh",
        shell="bash",
        telemetry_configured=False,
        private_key_enc=vault_crypto.encrypt_text(priv_pem),
        public_key=pub_openssh,
        specs="SSH ed25519 · ключ в базе",
        status="offline",
        tags_json=json.dumps(["ssh"]),
    )
    db.add(row)
    await db.commit()

    install_cmd = (
        f'mkdir -p ~/.ssh && chmod 700 ~/.ssh && '
        f'echo "{pub_openssh}" >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys'
    )
    return {
        "server": _serialize_server(row),
        "publicKey": pub_openssh,
        "installCommand": install_cmd,
    }


@router.post("/{server_id}/verify")
async def verify_ssh_server(server_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    """Step 2: verify SSH handshake with the server's stored ed25519 key."""
    row = await db.get(ServerHostRow, server_id)
    if not row:
        raise HTTPException(404, "Server not found")
    ok, detail, host_key = await test_ssh_connection(row)
    row.status = "online" if ok else "offline"
    if ok:
        row.specs = detail[:120]
        if host_key and not row.host_key:
            row.host_key = host_key
    await db.commit()
    return {"ok": ok, "detail": detail, "server": _serialize_server(row)}


@router.post("/reverse")
async def create_reverse_server(
    body: ServerReverseCreateIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Create a reverse-connect host (Windows PowerShell or Linux/macOS behind NAT)."""
    sid = f"srv-{int(time.time() * 1000)}"
    token, token_hash = generate_reverse_token()
    shell = "pwsh" if body.os == "win" else "bash"

    row = ServerHostRow(
        id=sid,
        name=body.name.strip(),
        host="reverse-wss (NAT)",
        port=0,
        username="desktop" if body.os == "win" else "user",
        is_local=False,
        connection_type="reverse",
        shell=shell,
        telemetry_configured=False,
        reverse_token_hash=token_hash,
        specs="Windows · PowerShell (reverse)" if body.os == "win" else "Linux/macOS · reverse",
        status="offline",
        tags_json=json.dumps(["reverse", shell]),
    )
    db.add(row)
    await db.commit()

    return {
        "server": _serialize_server(row),
        "token": token,
    }


@router.delete("/{server_id}")
async def delete_server(server_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(ServerHostRow, server_id)
    if not row:
        return {"ok": True}
    if row.is_local:
        raise HTTPException(400, "Cannot delete local host")
    await db.delete(row)
    await db.commit()
    return {"ok": True}
