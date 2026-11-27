"""Main FastAPI application entry point for vpbot."""

from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.database import async_session_factory, init_db
from app.routers import bots, browser, console, mcp, servers, workspace
from app.seed import seed_database
from app.services.browser_manager import browser_manager
from app.services.scheduler import scheduler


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

app.include_router(workspace.router)
app.include_router(bots.router)
app.include_router(browser.router)
app.include_router(mcp.router)
app.include_router(servers.router)
app.include_router(console.router)
