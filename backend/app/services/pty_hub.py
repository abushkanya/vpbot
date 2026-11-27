"""Shared persistent PTY hub so agents and xterm.js users share the exact same live bash/SSH shell."""

import asyncio
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
import fcntl
import os
import platform
import pty
import re
import signal
import struct
import termios
from typing import Any

from fastapi import WebSocket

from app.models import ServerHostRow

_ANSI_RE = re.compile(r"\x1b(?:\[[0-9;?]*[a-zA-Z]|\][^\x07\x1b]*(?:\x07|\x1b\\))")


def _strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text).replace("\r", "")


@dataclass
class PtySession:
    session_id: str
    bot_id: str
    server_id: str
    server_name: str
    host: str
    user: str
    master_fd: int
    proc: asyncio.subprocess.Process
    started_at: str = field(default_factory=lambda: datetime.now().strftime("%H:%M"))
    status: str = "live"  # live | exited
    control: str = "agent"  # agent | user
    raw_chunks: deque[str] = field(default_factory=lambda: deque(maxlen=400))
    clean_lines: deque[str] = field(default_factory=lambda: deque(maxlen=300))
    subscribers: set[WebSocket] = field(default_factory=set)
    total_chars: int = 0
    _loop: asyncio.AbstractEventLoop | None = None

    def to_ui_dict(self) -> dict[str, Any]:
        return {
            "id": self.session_id,
            "serverId": self.server_id,
            "title": f"{self.user}@{self.server_name.split(' ')[0]}",
            "host": self.host,
            "user": self.user,
            "status": self.status,
            "control": self.control,
            "startedAt": self.started_at,
            "lines": [],
        }

    def _on_data(self, data: bytes) -> None:
        text = data.decode("utf-8", errors="replace")
        self.raw_chunks.append(text)
        self.total_chars += len(text)
        clean = _strip_ansi(text)
        for ln in clean.splitlines():
            s = ln.rstrip()
            if s:
                self.clean_lines.append(s)
        for ws in list(self.subscribers):
            asyncio.create_task(self._push_ws(ws, text))

    async def _push_ws(self, ws: WebSocket, text: str) -> None:
        try:
            await ws.send_text(text)
        except Exception:
            self.subscribers.discard(ws)

    def write_raw(self, text: str, from_user: bool = False) -> None:
        if self.status != "live":
            return
        if from_user:
            self.control = "user"
        try:
            os.write(self.master_fd, text.encode("utf-8"))
        except OSError:
            self.status = "exited"

    def resize(self, cols: int, rows: int) -> None:
        if self.status != "live":
            return
        try:
            fcntl.ioctl(
                self.master_fd,
                termios.TIOCSWINSZ,
                struct.pack("HHHH", max(5, rows), max(20, cols), 0, 0),
            )
        except OSError:
            pass

    def close(self) -> None:
        self.status = "exited"
        if self._loop is not None:
            try:
                self._loop.remove_reader(self.master_fd)
            except Exception:
                pass
        try:
            os.close(self.master_fd)
        except OSError:
            pass
        try:
            os.killpg(os.getpgid(self.proc.pid), signal.SIGTERM)
        except Exception:
            try:
                self.proc.terminate()
            except Exception:
                pass


class PtyHub:
    """Manages shared stateful interactive PTY sessions per (bot_id, server_id)."""

    def __init__(self) -> None:
        self._sessions: dict[tuple[str, str], PtySession] = {}

    def get(self, bot_id: str, server_id: str) -> PtySession | None:
        sess = self._sessions.get((bot_id, server_id))
        if sess and sess.status == "live":
            return sess
        # Also allow finding any live session for that server_id if bot_id omitted
        if not bot_id:
            for (b_id, s_id), s in self._sessions.items():
                if s_id == server_id and s.status == "live":
                    return s
        return None

    def list_for_bot(self, bot_id: str) -> list[dict[str, Any]]:
        return [
            s.to_ui_dict()
            for (b_id, _), s in self._sessions.items()
            if b_id == bot_id and s.status == "live"
        ]

    async def open_local_bash(
        self,
        bot_id: str,
        server: ServerHostRow,
        cwd: str | None = None,
        control: str = "agent",
    ) -> PtySession:
        existing = self.get(bot_id, server.id)
        if existing:
            return existing

        if platform.system().lower().startswith("win"):
            raise RuntimeError("Shared POSIX PTY requires Linux container or Linux VPS.")

        master_fd, slave_fd = pty.openpty()
        fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
        env = {**os.environ, "TERM": "xterm-256color"}
        work_dir = cwd if cwd and os.path.isdir(cwd) else "/app/data"
        proc = await asyncio.create_subprocess_exec(
            "/bin/bash",
            "-i",
            stdin=slave_fd,
            stdout=slave_fd,
            stderr=slave_fd,
            cwd=work_dir,
            env=env,
            start_new_session=True,
        )
        os.close(slave_fd)

        loop = asyncio.get_running_loop()
        sess = PtySession(
            session_id=f"pty-{bot_id}-{server.id}",
            bot_id=bot_id,
            server_id=server.id,
            server_name=server.name,
            host=server.host,
            user=server.username or "root",
            master_fd=master_fd,
            proc=proc,
            control=control,
            _loop=loop,
        )

        def _on_readable() -> None:
            try:
                data = os.read(master_fd, 4096)
                if not data:
                    sess.status = "exited"
                    loop.remove_reader(master_fd)
                    return
                sess._on_data(data)
            except OSError:
                sess.status = "exited"
                try:
                    loop.remove_reader(master_fd)
                except Exception:
                    pass

        loop.add_reader(master_fd, _on_readable)
        self._sessions[(bot_id, server.id)] = sess
        # Give bash a moment to print its initial prompt
        await asyncio.sleep(0.25)
        return sess

    async def send_command(
        self,
        bot_id: str,
        server: ServerHostRow,
        command: str,
        cwd: str | None = None,
        wait_seconds: float = 1.0,
    ) -> str:
        sess = await self.open_local_bash(bot_id, server, cwd=cwd, control="agent")
        before_idx = len(sess.raw_chunks)
        payload = command if command.endswith("\n") else (command + "\n")
        sess.write_raw(payload, from_user=False)
        wait_s = max(0.3, min(8.0, float(wait_seconds)))
        await asyncio.sleep(wait_s)
        new_raw = "".join(list(sess.raw_chunks)[before_idx:])
        clean = _strip_ansi(new_raw).strip()
        return clean[:5000] if clean else "(no new output yet)"

    def read_recent(self, bot_id: str, server_id: str, max_lines: int = 50) -> str:
        sess = self.get(bot_id, server_id) or self.get("", server_id)
        if not sess or not sess.clean_lines:
            return "(no active interactive PTY session or output yet)"
        return "\n".join(list(sess.clean_lines)[-max_lines:])

    def close_session(self, bot_id: str, server_id: str) -> bool:
        sess = self._sessions.pop((bot_id, server_id), None)
        if not sess:
            return False
        sess.close()
        return True

    def shutdown(self) -> None:
        for sess in list(self._sessions.values()):
            sess.close()
        self._sessions.clear()


pty_hub = PtyHub()
