"""OAuth 2.1 + PKCE helper for remote MCP servers (RFC 9728 / RFC 8414 / RFC 7591)."""

import base64
import hashlib
import secrets
import time
from typing import Any
from urllib.parse import urlencode

import httpx

from app.services.mcp_manager import discover_oauth_metadata


class PendingOAuthState:
    """In-memory store of active PKCE OAuth authorization flows."""

    def __init__(self) -> None:
        self._flows: dict[str, dict[str, Any]] = {}

    def put(self, state: str, data: dict[str, Any]) -> None:
        self._flows[state] = {**data, "created_at": time.time()}
        # Prune flows older than 15 minutes
        cutoff = time.time() - 900
        for k in [k for k, v in self._flows.items() if v.get("created_at", 0) < cutoff]:
            self._flows.pop(k, None)

    def pop(self, state: str) -> dict[str, Any] | None:
        return self._flows.pop(state, None)


oauth_flows = PendingOAuthState()


def generate_pkce_pair() -> tuple[str, str]:
    """Generate (code_verifier, S256 code_challenge)."""
    verifier = secrets.token_urlsafe(64)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


async def start_mcp_oauth_flow(
    mcp_id: str,
    endpoint: str,
    redirect_uri: str,
    client_id: str | None = None,
    scope: str | None = None,
) -> dict[str, Any]:
    """Discover OAuth 2.1 metadata, dynamically register client if supported, and build auth URL."""
    meta = await discover_oauth_metadata(endpoint)
    auth_server = meta.get("authServer")
    protected = meta.get("protectedResource")

    # Follow authorization_servers pointer from RFC 9728 protected resource metadata
    if not auth_server and protected and isinstance(protected.get("authorization_servers"), list):
        auth_origins = protected["authorization_servers"]
        if auth_origins:
            issuer = str(auth_origins[0]).rstrip("/")
            async with httpx.AsyncClient(timeout=10.0) as client:
                for path in (
                    f"{issuer}/.well-known/oauth-authorization-server",
                    f"{issuer}/.well-known/openid-configuration",
                ):
                    try:
                        r = await client.get(path)
                        if r.status_code == 200:
                            auth_server = r.json()
                            break
                    except Exception:
                        pass

    if not auth_server or not auth_server.get("authorization_endpoint") or not auth_server.get("token_endpoint"):
        raise ValueError(
            "Remote MCP server did not expose OAuth 2.1 authorization_endpoint / token_endpoint metadata."
        )

    resolved_client_id = client_id
    resolved_client_secret: str | None = None

    # Dynamic Client Registration (RFC 7591) when no static client_id provided
    reg_endpoint = auth_server.get("registration_endpoint")
    if not resolved_client_id and reg_endpoint:
        async with httpx.AsyncClient(timeout=12.0) as client:
            reg_resp = await client.post(
                reg_endpoint,
                json={
                    "client_name": "vpbot",
                    "redirect_uris": [redirect_uri],
                    "grant_types": ["authorization_code", "refresh_token"],
                    "response_types": ["code"],
                    "token_endpoint_auth_method": "none",
                },
            )
            if reg_resp.status_code in (200, 201):
                reg_data = reg_resp.json()
                resolved_client_id = reg_data.get("client_id")
                resolved_client_secret = reg_data.get("client_secret")

    if not resolved_client_id:
        raise ValueError(
            "OAuth server does not support dynamic client registration; please provide client_id."
        )

    verifier, challenge = generate_pkce_pair()
    state = secrets.token_urlsafe(24)

    resolved_scope = scope
    if not resolved_scope and protected and isinstance(protected.get("scopes_supported"), list):
        resolved_scope = " ".join(protected["scopes_supported"])

    params = {
        "response_type": "code",
        "client_id": resolved_client_id,
        "redirect_uri": redirect_uri,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": state,
    }
    if resolved_scope:
        params["scope"] = resolved_scope

    auth_url = f"{auth_server['authorization_endpoint']}?{urlencode(params)}"
    oauth_flows.put(
        state,
        {
            "mcp_id": mcp_id,
            "token_endpoint": auth_server["token_endpoint"],
            "client_id": resolved_client_id,
            "client_secret": resolved_client_secret,
            "code_verifier": verifier,
            "redirect_uri": redirect_uri,
        },
    )

    return {
        "authorizationUrl": auth_url,
        "state": state,
        "clientId": resolved_client_id,
    }


async def exchange_oauth_code(state: str, code: str) -> tuple[str, dict[str, Any]]:
    """Exchange authorization code + PKCE verifier for access/refresh tokens."""
    flow = oauth_flows.pop(state)
    if not flow:
        raise ValueError("Invalid or expired OAuth state.")

    form = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": flow["redirect_uri"],
        "client_id": flow["client_id"],
        "code_verifier": flow["code_verifier"],
    }
    if flow.get("client_secret"):
        form["client_secret"] = flow["client_secret"]

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            flow["token_endpoint"],
            data=form,
            headers={"Accept": "application/json"},
        )
        if resp.status_code >= 400:
            raise ValueError(f"Token exchange failed ({resp.status_code}): {resp.text[:300]}")
        tokens = resp.json()

    # Persist OAuth metadata alongside tokens so we can refresh automatically when access_token expires
    tokens["_token_endpoint"] = flow["token_endpoint"]
    tokens["_client_id"] = flow["client_id"]
    if flow.get("client_secret"):
        tokens["_client_secret"] = flow["client_secret"]
    tokens["_obtained_at"] = time.time()

    return flow["mcp_id"], tokens


async def refresh_mcp_oauth_tokens(
    endpoint: str,
    tokens: dict[str, Any],
) -> dict[str, Any] | None:
    """Refresh expired OAuth 2.1 access_token using stored refresh_token."""
    refresh_token = tokens.get("refresh_token")
    if not refresh_token:
        return None

    token_endpoint = tokens.get("_token_endpoint")
    if not token_endpoint:
        meta = await discover_oauth_metadata(endpoint)
        auth_server = meta.get("authServer")
        protected = meta.get("protectedResource")
        if not auth_server and protected and isinstance(protected.get("authorization_servers"), list):
            auth_origins = protected["authorization_servers"]
            if auth_origins:
                issuer = str(auth_origins[0]).rstrip("/")
                async with httpx.AsyncClient(timeout=10.0) as client:
                    for path in (
                        f"{issuer}/.well-known/oauth-authorization-server",
                        f"{issuer}/.well-known/openid-configuration",
                    ):
                        try:
                            r = await client.get(path)
                            if r.status_code == 200:
                                auth_server = r.json()
                                break
                        except Exception:
                            pass
        if auth_server:
            token_endpoint = auth_server.get("token_endpoint")

    if not token_endpoint:
        return None

    form: dict[str, str] = {
        "grant_type": "refresh_token",
        "refresh_token": str(refresh_token),
    }
    if tokens.get("_client_id"):
        form["client_id"] = str(tokens["_client_id"])
    if tokens.get("_client_secret"):
        form["client_secret"] = str(tokens["_client_secret"])

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            token_endpoint,
            data=form,
            headers={"Accept": "application/json"},
        )
        if resp.status_code >= 400:
            return None
        new_tokens = resp.json()

    if not new_tokens.get("access_token"):
        return None

    merged = {
        **tokens,
        **new_tokens,
        "_token_endpoint": token_endpoint,
        "_obtained_at": time.time(),
    }
    if not new_tokens.get("refresh_token"):
        merged["refresh_token"] = refresh_token
    return merged
