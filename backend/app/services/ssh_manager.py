"""SSH key generation (ed25519), TOFU host-key verification, and one-shot SSH execution."""

import hashlib
import secrets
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


def build_known_hosts(server: ServerHostRow) -> Any:
    """Return an asyncssh known_hosts object pinned to the server's TOFU host key, or None if not yet pinned."""
    raw_key = (getattr(server, "host_key", None) or "").strip()
    if not raw_key:
        return None
    port = server.port or 22
    host_entry = f"[{server.host}]:{port}" if port != 22 else server.host
    try:
        return asyncssh.import_known_hosts(f"{host_entry} {raw_key}\n")
    except Exception:
        return None


def _extract_server_host_key(conn: asyncssh.SSHClientConnection) -> str | None:
    try:
        hk = conn.get_server_host_key()
        if hk is None:
            return None
        return hk.export_public_key("openssh").decode("ascii").strip()
    except Exception:
        return None


async def test_ssh_connection(server: ServerHostRow, timeout: int = 10) -> tuple[bool, str, str | None]:
    """Verify SSH connectivity using the stored ed25519 key and TOFU host-key pinning.

    Returns (ok, detail, host_key_openssh).
    """
    try:
        key = _load_asyncssh_key(server)
        kh = build_known_hosts(server)
        async with asyncssh.connect(
            server.host,
            port=server.port or 22,
            username=server.username,
            client_keys=[key],
            known_hosts=kh,
            connect_timeout=timeout,
        ) as conn:
            captured_hk = _extract_server_host_key(conn)
            res = await conn.run("uname -srm || hostname", check=False, timeout=timeout)
            info = (res.stdout or "").strip() or "SSH handshake OK"
            return True, info, captured_hk
    except Exception as exc:
        return False, str(exc), None


async def run_ssh_command(
    server: ServerHostRow,
    command: str,
    timeout: int = 30,
) -> tuple[int, str]:
    """Run a one-shot command on a remote host over SSH and close immediately."""
    try:
        key = _load_asyncssh_key(server)
        kh = build_known_hosts(server)
        async with asyncssh.connect(
            server.host,
            port=server.port or 22,
            username=server.username,
            client_keys=[key],
            known_hosts=kh,
            connect_timeout=12,
        ) as conn:
            res = await conn.run(command, check=False, timeout=timeout)
            combined = ((res.stdout or "") + ("\n" + res.stderr if res.stderr else "")).strip()
            return int(res.exit_status or 0), combined[:8000]
    except Exception as exc:
        return 1, f"SSH error: {exc}"
