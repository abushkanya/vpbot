"""Main FastAPI application entry point for vpbot."""

import asyncio
import base64
from contextlib import asynccontextmanager
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import time
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy import select

from app.auth import (
    SESSION_COOKIE,
    SESSION_TTL_SECONDS,
    create_session_token,
    is_request_authenticated,
)
from app.config import settings
from app.database import async_session_factory, init_db
from app.models import TriggerRuleRow
from app.routers import bots, browser, console, mcp, servers, workspace
from app.seed import seed_database
from app.services.browser_manager import browser_manager
from app.services.pty_hub import pty_hub
from app.services.scheduler import fire_trigger_for_bot, normalize_webhook_slug, scheduler

_LOGIN_ATTEMPTS: dict[str, list[float]] = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db()
    async with async_session_factory() as db:
        await seed_database(db)
    scheduler.start()
    try:
        yield
    finally:
        await scheduler.stop()
        pty_hub.shutdown()
        await browser_manager.shutdown()


app = FastAPI(
    title="vpbot backend",
    version="0.1.0",
    lifespan=lifespan,
)

origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def owner_auth_middleware(request: Request, call_next):
    """Protect /api/* with HttpOnly session cookie (or Basic Auth fallback) when VPBOT_AUTH_PASSWORD is set."""
    pwd = settings.vpbot_auth_password
    path = request.url.path
    if pwd and path.startswith("/api/"):
        if path.startswith("/api/auth/") or path in ("/api/health", "/api/mcp/oauth/callback"):
            return await call_next(request)
        if not is_request_authenticated(request):
            return JSONResponse(
                status_code=401,
                content={"detail": "Authentication required"},
            )
    return await call_next(request)


class LoginIn(BaseModel):
    username: str
    password: str


@app.get("/api/auth/status")
async def auth_status(request: Request) -> dict:
    enabled = bool(settings.vpbot_auth_password)
    authed = is_request_authenticated(request)
    return {
        "authEnabled": enabled,
        "authenticated": authed,
        "username": settings.vpbot_auth_user if authed else None,
    }


@app.post("/api/auth/login")
async def auth_login(body: LoginIn, request: Request) -> Response:
    pwd = settings.vpbot_auth_password
    if not pwd:
        return JSONResponse({"ok": True, "username": settings.vpbot_auth_user})

    client_ip = request.client.host if request.client else "unknown"
    now = time.time()
    recent = [t for t in _LOGIN_ATTEMPTS.get(client_ip, []) if now - t < 60.0]
    if len(recent) >= 6:
        raise HTTPException(429, "Too many login attempts. Please wait a minute.")

    ok_user = secrets.compare_digest(body.username.strip(), settings.vpbot_auth_user)
    ok_pass = secrets.compare_digest(body.password, pwd)
    if not (ok_user and ok_pass):
        recent.append(now)
        _LOGIN_ATTEMPTS[client_ip] = recent
        await asyncio.sleep(0.35)
        raise HTTPException(401, "Invalid username or password")

    _LOGIN_ATTEMPTS.pop(client_ip, None)
    token = create_session_token(settings.vpbot_auth_user)
    resp = JSONResponse({"ok": True, "username": settings.vpbot_auth_user})
    is_https = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    resp.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=is_https,
        path="/",
    )
    return resp


@app.post("/api/auth/logout")
async def auth_logout() -> Response:
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(key=SESSION_COOKIE, path="/")
    return resp

app.include_router(workspace.router)
app.include_router(bots.router)
app.include_router(browser.router)
app.include_router(mcp.router)
app.include_router(servers.router)
app.include_router(console.router)


@app.api_route("/hooks/{slug:path}", methods=["POST", "GET"])
async def receive_webhook(slug: str, request: Request) -> dict:
    """Receive external webhook/postback requests (JSON, form, query params, or raw text) and wake matching triggers."""
    target_slug = normalize_webhook_slug(slug)
    if not target_slug:
        raise HTTPException(400, "Missing webhook slug")

    async with async_session_factory() as db:
        rows = (
            await db.execute(
                select(TriggerRuleRow).where(
                    TriggerRuleRow.type == "webhook",
                    TriggerRuleRow.enabled.is_(True),
                )
            )
        ).scalars().all()

    matched = [r for r in rows if normalize_webhook_slug(r.schedule) == target_slug]
    if not matched:
        raise HTTPException(404, f"No enabled webhook trigger for '/hooks/{target_slug}'")

    # Verify webhook secret when configured on any matched trigger
    supplied_secret = (
        request.headers.get("x-webhook-secret")
        or (
            request.headers.get("authorization", "")[7:].strip()
            if (request.headers.get("authorization") or "").lower().startswith("bearer ")
            else ""
        )
        or request.query_params.get("token", "")
    ).strip()

    authorized_triggers: list[TriggerRuleRow] = []
    for trg in matched:
        expected = (trg.webhook_secret or "").strip()
        if expected:
            if supplied_secret and secrets.compare_digest(supplied_secret, expected):
                authorized_triggers.append(trg)
        else:
            authorized_triggers.append(trg)

    if not authorized_triggers:
        raise HTTPException(401, "Invalid or missing webhook token")

    payload_parts: dict[str, object] = {"method": request.method, "slug": target_slug}
    if request.query_params:
        clean_q = {k: v for k, v in request.query_params.items() if k.lower() != "token"}
        if clean_q:
            payload_parts["query"] = clean_q

    if request.method == "POST":
        ctype = (request.headers.get("content-type") or "").lower()
        raw_body = await request.body()
        if raw_body:
            if "application/json" in ctype:
                try:
                    payload_parts["body"] = json.loads(raw_body.decode("utf-8", errors="replace"))
                except Exception:
                    payload_parts["body"] = raw_body.decode("utf-8", errors="replace")[:4000]
            elif "application/x-www-form-urlencoded" in ctype or "multipart/form-data" in ctype:
                try:
                    form = await request.form()
                    payload_parts["body"] = {k: str(v) for k, v in form.items()}
                except Exception:
                    payload_parts["body"] = raw_body.decode("utf-8", errors="replace")[:4000]
            else:
                text = raw_body.decode("utf-8", errors="replace")[:4000]
                try:
                    payload_parts["body"] = json.loads(text)
                except Exception:
                    payload_parts["body"] = text

    payload_str = json.dumps(payload_parts, ensure_ascii=False, indent=2)
    triggered_ids: list[str] = []
    for trg in authorized_triggers:
        asyncio.create_task(fire_trigger_for_bot(trg.id, payload_str))
        triggered_ids.append(trg.id)

    return {"ok": True, "slug": target_slug, "triggered": triggered_ids}


# Serve built frontend SPA when running inside Docker or production single-container mode
_WEB_DIST = next(
    (p for p in [Path("/app/web_dist"), Path(__file__).resolve().parents[2] / "web" / "dist"] if (p / "index.html").exists()),
    None,
)
if _WEB_DIST is not None:
    assets_dir = _WEB_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        candidate = (_WEB_DIST / full_path).resolve()
        if full_path and candidate.is_file() and candidate.is_relative_to(_WEB_DIST.resolve()):
            return FileResponse(str(candidate))
        return FileResponse(
            str(_WEB_DIST / "index.html"),
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )
