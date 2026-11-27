"""WebSocket live PTY console router for local shell and remote asyncssh hosts."""

import asyncio
from collections import deque
import json
import platform
import re
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

import asyncssh

from app.database import async_session_factory
from app.models import ServerHostRow
from app.services.vault import vault_crypto

router = APIRouter(tags=["console"])

# Shared ring buffer per server_id so agents can inspect recent interactive Console output & user commands
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[a-zA-Z]")
CONSOLE_HISTORY: dict[str, deque[str]] = {}


def record_console_chunk(server_id: str, chunk: str, prefix: str = "") -> None:
    clean = _ANSI_RE.sub("", chunk).replace("\r", "")
    buf = CONSOLE_HISTORY.setdefault(server_id, deque(maxlen=150))
    for ln in clean.splitlines():
        s = ln.rstrip()
        if s:
            buf.append(f"{prefix}{s}" if prefix else s)


def get_console_recent(server_id: str, max_lines: int = 50) -> str:
    buf = CONSOLE_HISTORY.get(server_id)
    if not buf:
        return "(no interactive console output recorded yet for this host)"
    return "\n".join(list(buf)[-max_lines:])


@router.websocket("/ws/console/{server_id}")
async def console_ws(ws: WebSocket, server_id: str) -> None:
    """Bidirectional WebSocket <-> PTY bridge for xterm.js."""
    await ws.accept()

    async with async_session_factory() as db:
        server = await db.get(ServerHostRow, server_id)

    if not server:
        await ws.send_text("\r\n\x1b[31m[vpbot] Host not found.\x1b[0m\r\n")
        await ws.close()
        return

    if server.is_local:
        await _bridge_local_shell(ws, server)
    elif server.connection_type == "ssh":
        await _bridge_ssh_pty(ws, server)
    else:
        await ws.send_text(
            f"\r\n\x1b[33m[vpbot] Host '{server.name}' uses reverse-connect; waiting for remote agent.\x1b[0m\r\n"
        )
        await ws.close()


async def _bridge_local_shell(ws: WebSocket, server: ServerHostRow) -> None:
    is_win = platform.system().lower().startswith("win")
    cmd = ["pwsh", "-NoLogo", "-NoProfile", "-NoExit"] if is_win else ["/bin/bash", "-i"]
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )

    await ws.send_text(f"\x1b[90m[connected] local shell ({server.name})\x1b[0m\r\n")

    async def reader() -> None:
        assert proc.stdout is not None
        try:
            while True:
                chunk = await proc.stdout.read(4096)
                if not chunk:
                    break
                text = chunk.decode("utf-8", errors="replace").replace("\n", "\r\n")
                record_console_chunk(server.id, text)
                await ws.send_text(text)
        except Exception:
            pass

    read_task = asyncio.create_task(reader())
    line_buf = ""

    try:
        while True:
            raw = await ws.receive_text()
            # Handle JSON control frames (resize)
            if raw.startswith("{"):
                try:
                    msg = json.loads(raw)
                    if msg.get("type") == "resize":
                        continue
                except Exception:
                    pass

            if proc.stdin is None:
                break

            # On Windows pipes (non-ConPTY), echo typed chars cleanly and send on Enter
            if is_win:
                if raw == "\x03":
                    await ws.send_text("^C\r\n")
                    line_buf = ""
                    continue
                if raw in ("\x7f", "\b"):
                    if line_buf:
                        line_buf = line_buf[:-1]
                        await ws.send_text("\b \b")
                    continue
                if raw == "\r":
                    await ws.send_text("\r\n")
                    if line_buf.strip():
                        record_console_chunk(server.id, line_buf, prefix="[user] $ ")
                    proc.stdin.write((line_buf + "\n").encode("utf-8"))
                    await proc.stdin.drain()
                    line_buf = ""
                    continue
                if raw.startswith("\x1b"):
                    continue
                line_buf += raw
                await ws.send_text(raw)
            else:
                proc.stdin.write(raw.encode("utf-8"))
                await proc.stdin.drain()
    except WebSocketDisconnect:
        pass
    finally:
        read_task.cancel()
        try:
            proc.terminate()
        except Exception:
            pass


async def _bridge_ssh_pty(ws: WebSocket, server: ServerHostRow) -> None:
    if not server.private_key_enc:
        await ws.send_text("\r\n\x1b[31m[vpbot] No SSH private key stored for this host.\x1b[0m\r\n")
        await ws.close()
        return

    try:
        pem = vault_crypto.decrypt_text(server.private_key_enc)
        key = asyncssh.import_private_key(pem)
        conn = await asyncssh.connect(
            server.host,
            port=server.port or 22,
            username=server.username,
            client_keys=[key],
            known_hosts=None,
            connect_timeout=12,
        )
    except Exception as exc:
        await ws.send_text(f"\r\n\x1b[31m[ssh error] {exc}\x1b[0m\r\n")
        await ws.close()
        return

    proc = await conn.create_process(
        term_type="xterm-256color",
        term_size=(100, 30),
        encoding=None,
    )

    async def reader() -> None:
        try:
            while True:
                data = await proc.stdout.read(4096)
                if not data:
                    break
                out_text = data.decode("utf-8", errors="replace")
                record_console_chunk(server.id, out_text)
                await ws.send_text(out_text)
        except Exception:
            pass

    read_task = asyncio.create_task(reader())
    try:
        while True:
            raw = await ws.receive_text()
            if raw.startswith("{"):
                try:
                    msg = json.loads(raw)
                    if msg.get("type") == "resize":
                        cols = int(msg.get("cols", 100))
                        rows = int(msg.get("rows", 30))
                        proc.change_terminal_size(cols, rows)
                        continue
                except Exception:
                    pass
            proc.stdin.write(raw.encode("utf-8"))
    except WebSocketDisconnect:
        pass
    finally:
        read_task.cancel()
        try:
            proc.close()
            conn.close()
        except Exception:
            pass
