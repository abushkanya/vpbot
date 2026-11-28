"""Main FastAPI application entry point for vpbot."""

import asyncio
import base64
from contextlib import asynccontextmanager
import json
from pathlib import Path
import secrets
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select

from app.config import settings
from app.database import async_session_factory, init_db
from app.models import TriggerRuleRow
from app.routers import bots, browser, console, mcp, servers, workspace
from app.seed import seed_database
from app.services.browser_manager import browser_manager
from app.services.pty_hub import pty_hub
from app.services.scheduler import fire_trigger_for_bot, normalize_webhook_slug, scheduler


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
    """Protect vpbot with HTTP Basic Auth when VPBOT_AUTH_PASSWORD is set (for public VPS)."""
    pwd = settings.vpbot_auth_password
    if pwd and not request.url.path.startswith("/hooks/"):
        auth = request.headers.get("authorization") or ""
        ok = False
        if auth.startswith("Basic "):
            try:
                decoded = base64.b64decode(auth[6:]).decode("utf-8")
                u, p = decoded.split(":", 1)
                ok = secrets.compare_digest(u, settings.vpbot_auth_user) and secrets.compare_digest(p, pwd)
            except Exception:
                ok = False
        if not ok:
            return Response(
                content="Authentication required",
                status_code=401,
                headers={"WWW-Authenticate": 'Basic realm="vpbot"'},
            )
    return await call_next(request)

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

    payload_parts: dict[str, object] = {"method": request.method, "slug": target_slug}
    if request.query_params:
        payload_parts["query"] = dict(request.query_params)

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
    for trg in matched:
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
        return FileResponse(str(_WEB_DIST / "index.html"))
