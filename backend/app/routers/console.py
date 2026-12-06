"""WebSocket live PTY console router for local shell and remote asyncssh hosts."""

import asyncio
from collections import deque
import json
import platform
import re
from typing import Literal
from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

import asyncssh

from app.auth import is_websocket_authenticated
from app.database import async_session_factory
from app.models import BotRow, ServerHostRow
from app.services.pty_hub import pty_hub
from app.services.ssh_manager import build_known_hosts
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


class ConsoleControlIn(BaseModel):
    control: Literal["agent", "user"]


@router.get("/api/bots/{bot_id}/console/sessions")
async def list_bot_console_sessions(bot_id: str) -> list[dict]:
    """Return all live shared PTY sessions currently open for this bot."""
    return pty_hub.list_for_bot(bot_id)


@router.post("/api/bots/{bot_id}/console/sessions/{server_id}/control")
async def set_bot_console_control(bot_id: str, server_id: str, body: ConsoleControlIn) -> dict:
    """Switch interactive control (agent <-> user) for a live PTY session."""
    ok = pty_hub.set_control(bot_id, server_id, body.control)
    return {"ok": ok, "control": body.control}


@router.delete("/api/bots/{bot_id}/console/sessions/{server_id}")
async def close_bot_console_session(bot_id: str, server_id: str) -> dict:
    """Terminate and remove a live shared PTY session for this bot."""
    closed = pty_hub.close_session(bot_id, server_id)
    return {"ok": True, "closed": closed}


@router.websocket("/ws/console/{server_id}")
async def console_ws(
    ws: WebSocket,
    server_id: str,
    bot_id: str = Query(default="main"),
) -> None:
    """Bidirectional WebSocket <-> shared PTY bridge for xterm.js."""
    if not is_websocket_authenticated(ws):
        await ws.close(code=4401, reason="Authentication required")
        return
    await ws.accept()

    async with async_session_factory() as db:
        server = await db.get(ServerHostRow, server_id)
        bot = await db.get(BotRow, bot_id)

    if not server:
        await ws.send_text("\r\n\x1b[31m[vpbot] Host not found.\x1b[0m\r\n")
        await ws.close()
        return

    if (server.is_local and not platform.system().lower().startswith("win")) or server.connection_type == "ssh":
        await _attach_shared_pty(ws, server, bot_id=bot_id, cwd=bot.workspace_dir if bot else None)
    elif server.is_local:
        await _bridge_local_shell(ws, server)
    else:
        await ws.send_text(
            f"\r\n\x1b[33m[vpbot] Host '{server.name}' uses reverse-connect; waiting for remote agent.\x1b[0m\r\n"
        )
        await ws.close()


async def _attach_shared_pty(
    ws: WebSocket,
    server: ServerHostRow,
    bot_id: str,
    cwd: str | None = None,
) -> None:
    """Attach xterm.js directly to the shared persistent bash or SSH PTY in pty_hub."""
    try:
        sess = await pty_hub.open_session(bot_id, server, cwd=cwd, control="user")
    except Exception as exc:
        await ws.send_text(f"\r\n\x1b[31m[pty error] {exc}\x1b[0m\r\n")
        await ws.close()
        return
    # Replay recent scrollback so user immediately sees commands already run by the bot
    if sess.raw_chunks:
        await ws.send_text("".join(sess.raw_chunks))
    else:
        await ws.send_text(f"\x1b[90m[connected] shared linux bash PTY ({server.name})\x1b[0m\r\n")

    sess.subscribers.add(ws)
    cmd_buf = ""
    try:
        while True:
            raw = await ws.receive_text()
            if raw.startswith("{"):
                try:
                    msg = json.loads(raw)
                    if msg.get("type") == "resize":
                        sess.resize(int(msg.get("cols", 100)), int(msg.get("rows", 30)))
                        continue
                    if msg.get("type") == "control":
                        sess.control = "user" if msg.get("control") == "user" else "agent"
                        continue
                except Exception:
                    pass
            if raw == "\r" and cmd_buf.strip():
                record_console_chunk(server.id, cmd_buf, prefix="[user] $ ")
                cmd_buf = ""
            elif raw in ("\x7f", "\b"):
                cmd_buf = cmd_buf[:-1]
            elif len(raw) == 1 and raw.isprintable():
                cmd_buf += raw
            sess.write_raw(raw, from_user=True)
    except WebSocketDisconnect:
        pass
    finally:
        sess.subscribers.discard(ws)


async def _bridge_local_shell(ws: WebSocket, server: ServerHostRow) -> None:
    is_win = platform.system().lower().startswith("win")
    if not is_win:
        await _bridge_unix_pty(ws, server)
        return

    cmd = ["pwsh", "-NoLogo", "-NoProfile", "-NoExit"]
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


async def _bridge_unix_pty(ws: WebSocket, server: ServerHostRow) -> None:
    """Real POSIX PTY (/bin/bash -i) for Linux containers & VPS hosts."""
    import fcntl
    import os
    import pty
    import signal
    import struct
    import termios

    master_fd, slave_fd = pty.openpty()
    fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
    env = {**os.environ, "TERM": "xterm-256color"}
    proc = await asyncio.create_subprocess_exec(
        "/bin/bash",
        "-i",
        stdin=slave_fd,
        stdout=slave_fd,
        stderr=slave_fd,
        env=env,
        start_new_session=True,
    )
    os.close(slave_fd)

    await ws.send_text(f"\x1b[90m[connected] linux bash PTY ({server.name})\x1b[0m\r\n")
    loop = asyncio.get_running_loop()
    out_queue: asyncio.Queue[bytes | None] = asyncio.Queue()

    def _on_readable() -> None:
        try:
            data = os.read(master_fd, 4096)
            if not data:
                loop.remove_reader(master_fd)
                out_queue.put_nowait(None)
                return
            out_queue.put_nowait(data)
        except OSError:
            try:
                loop.remove_reader(master_fd)
            except Exception:
                pass
            out_queue.put_nowait(None)

    loop.add_reader(master_fd, _on_readable)

    async def sender() -> None:
        try:
            while True:
                data = await out_queue.get()
                if data is None:
                    break
                text = data.decode("utf-8", errors="replace")
                record_console_chunk(server.id, text)
                await ws.send_text(text)
        except Exception:
            pass

    send_task = asyncio.create_task(sender())
    cmd_buf = ""
    try:
        while True:
            raw = await ws.receive_text()
            if raw.startswith("{"):
                try:
                    msg = json.loads(raw)
                    if msg.get("type") == "resize":
                        cols = max(20, int(msg.get("cols", 100)))
                        rows = max(5, int(msg.get("rows", 30)))
                        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                        continue
                except Exception:
                    pass
            if raw == "\r" and cmd_buf.strip():
                record_console_chunk(server.id, cmd_buf, prefix="[user] $ ")
                cmd_buf = ""
            elif raw in ("\x7f", "\b"):
                cmd_buf = cmd_buf[:-1]
            elif len(raw) == 1 and raw.isprintable():
                cmd_buf += raw
            os.write(master_fd, raw.encode("utf-8"))
    except WebSocketDisconnect:
        pass
    finally:
        send_task.cancel()
        try:
            loop.remove_reader(master_fd)
        except Exception:
            pass
        try:
            os.close(master_fd)
        except Exception:
            pass
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except Exception:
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
            known_hosts=build_known_hosts(server),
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
