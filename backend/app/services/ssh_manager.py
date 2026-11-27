"""SSH key generation (ed25519), one-shot command execution, and shared PTY session manager."""

import asyncio
import hashlib
import secrets
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import asyncssh
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ed25519

from app.models import ServerHostRow
from app.services.vault import vault_crypto


def generate_ed25519_keypair(comment: str = "vpbot") -> tuple[str, str]:
    """Generate an OpenSSH ed25519 keypair and return (private_pem, public_openssh)."""
    priv = ed25519.Ed25519PrivateKey.generate()
    private_pem = priv.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.OpenSSH,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("ascii")
    public_openssh = (
        priv.public_key()
        .public_bytes(
            encoding=serialization.Encoding.OpenSSH,
            format=serialization.PublicFormat.OpenSSH,
        )
        .decode("ascii")
        + f" {comment}"
    )
    return private_pem, public_openssh


def generate_reverse_token() -> tuple[str, str]:
    """Return (plain_token, sha256_hash) for one-time reverse-connect scripts."""
    token = f"vpb_{secrets.token_urlsafe(24)}"
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    return token, token_hash


def _load_asyncssh_key(server: ServerHostRow) -> asyncssh.SSHKey:
    if not server.private_key_enc:
        raise ValueError(f"Server '{server.name}' has no stored SSH private key.")
    pem = vault_crypto.decrypt_text(server.private_key_enc)
    return asyncssh.import_private_key(pem)


async def test_ssh_connection(server: ServerHostRow, timeout: int = 10) -> tuple[bool, str]:
    """Verify SSH connectivity using the server's stored ed25519 private key."""
    try:
        key = _load_asyncssh_key(server)
        async with asyncssh.connect(
            server.host,
            port=server.port or 22,
            username=server.username,
            client_keys=[key],
            known_hosts=None,
            connect_timeout=timeout,
        ) as conn:
            res = await conn.run("uname -srm || hostname", check=False, timeout=timeout)
            info = (res.stdout or "").strip() or "SSH handshake OK"
            return True, info
    except Exception as exc:
        return False, str(exc)


async def run_ssh_command(
    server: ServerHostRow,
    command: str,
    timeout: int = 30,
) -> tuple[int, str]:
    """Run a one-shot command on a remote host over SSH and close immediately."""
    try:
        key = _load_asyncssh_key(server)
        async with asyncssh.connect(
            server.host,
            port=server.port or 22,
            username=server.username,
            client_keys=[key],
            known_hosts=None,
            connect_timeout=12,
        ) as conn:
            res = await conn.run(command, check=False, timeout=timeout)
            combined = ((res.stdout or "") + ("\n" + res.stderr if res.stderr else "")).strip()
            return int(res.exit_status or 0), combined[:8000]
    except Exception as exc:
        return 1, f"SSH error: {exc}"


@dataclass
class LivePtySession:
    id: str
    bot_id: str
    title: str
    host: str
    user: str
    status: str = "live"  # live | exited
    control: str = "user"  # agent | user
    started_at: str = field(default_factory=lambda: datetime.now().strftime("%H:%M"))
    buffer: list[str] = field(default_factory=list)
    _conn: Any = None
    _proc: Any = None

    def append_output(self, chunk: str) -> None:
        self.buffer.append(chunk)
        if len(self.buffer) > 500:
            self.buffer = self.buffer[-400:]


class PtySessionHub:
    """Tracks active on-demand interactive PTY sessions per bot."""

    def __init__(self) -> None:
        self._sessions: dict[str, LivePtySession] = {}

    def list_for_bot(self, bot_id: str) -> list[dict[str, Any]]:
        out = []
        for s in self._sessions.values():
            if s.bot_id == bot_id:
                out.append(
                    {
                        "id": s.id,
                        "title": s.title,
                        "host": s.host,
                        "user": s.user,
                        "status": s.status,
                        "control": s.control,
                        "startedAt": s.started_at,
                        "lines": [
                            {"id": f"l-{i}", "text": line, "type": "out"}
                            for i, line in enumerate(s.buffer[-120:])
                        ],
                    }
                )
        return out

    def get(self, session_id: str) -> LivePtySession | None:
        return self._sessions.get(session_id)

    async def close(self, session_id: str) -> None:
        sess = self._sessions.pop(session_id, None)
        if not sess:
            return
        sess.status = "exited"
        try:
            if sess._proc is not None:
                sess._proc.close()
        except Exception:
            pass
        try:
            if sess._conn is not None:
                sess._conn.close()
        except Exception:
            pass


pty_hub = PtySessionHub()
