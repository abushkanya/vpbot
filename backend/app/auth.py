"""Shared owner authentication helpers for HTTP middleware and WebSocket endpoints."""

import base64
import hashlib
import hmac
import secrets
import time
from fastapi import Request, WebSocket

from app.config import settings

SESSION_COOKIE = "vpbot_session"
SESSION_TTL_SECONDS = 30 * 24 * 3600  # 30 days


def _session_signing_key() -> bytes:
    """Derive a stable HMAC signing key from auth password + vault.key so sessions survive restarts."""
    material = (settings.vpbot_auth_password or "vpbot-dev").encode("utf-8")
    try:
        if settings.vault_key_path.exists():
            material += settings.vault_key_path.read_bytes()
    except Exception:
        pass
    return hashlib.sha256(material).digest()


def create_session_token(username: str) -> str:
    exp = int(time.time()) + SESSION_TTL_SECONDS
    payload = f"{username}:{exp}".encode("utf-8")
    sig = hmac.new(_session_signing_key(), payload, hashlib.sha256).hexdigest()
    return base64.urlsafe_b64encode(f"{username}:{exp}:{sig}".encode("utf-8")).decode("ascii")


def verify_session_token(token: str) -> str | None:
    if not token:
        return None
    try:
        raw = base64.urlsafe_b64decode(token.encode("ascii")).decode("utf-8")
        username, exp_str, sig = raw.rsplit(":", 2)
        if int(exp_str) < int(time.time()):
            return None
        expected = hmac.new(
            _session_signing_key(), f"{username}:{exp_str}".encode("utf-8"), hashlib.sha256
        ).hexdigest()
        if secrets.compare_digest(sig, expected) and secrets.compare_digest(username, settings.vpbot_auth_user):
            return username
    except Exception:
        return None
    return None


def _check_auth(cookie_tok: str, auth_header: str) -> bool:
    pwd = settings.vpbot_auth_password
    if not pwd:
        return True
    if verify_session_token(cookie_tok):
        return True
    if auth_header.startswith("Basic "):
        try:
            decoded = base64.b64decode(auth_header[6:]).decode("utf-8")
            u, p = decoded.split(":", 1)
            return secrets.compare_digest(u, settings.vpbot_auth_user) and secrets.compare_digest(p, pwd)
        except Exception:
            return False
    return False


def is_request_authenticated(request: Request) -> bool:
    return _check_auth(
        request.cookies.get(SESSION_COOKIE, ""),
        request.headers.get("authorization") or "",
    )


def is_websocket_authenticated(ws: WebSocket) -> bool:
    return _check_auth(
        ws.cookies.get(SESSION_COOKIE, ""),
        ws.headers.get("authorization") or "",
    )
