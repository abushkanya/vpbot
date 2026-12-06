"""Live browser control REST + WebSocket CDP Screencast endpoints for BrowserPane UI."""

from typing import Literal
from fastapi import APIRouter, WebSocket
from pydantic import BaseModel

from app.auth import is_websocket_authenticated
from app.services.browser_manager import browser_manager

router = APIRouter(tags=["browser"])


class BrowserOpenIn(BaseModel):
    url: str = "https://example.com"
    engine: str = "chromium-stealth"
    control: Literal["agent", "user"] = "user"


class BrowserNavIn(BaseModel):
    url: str


class BrowserControlIn(BaseModel):
    control: Literal["agent", "user"]


class BrowserClickIn(BaseModel):
    xPct: float
    yPct: float


class BrowserTypeIn(BaseModel):
    text: str
    pressEnter: bool = False


class BrowserHistoryIn(BaseModel):
    action: Literal["back", "forward", "reload"]


@router.get("/api/bots/{bot_id}/browser")
async def get_browser(bot_id: str) -> dict:
    return await browser_manager.get_state(bot_id)


@router.post("/api/bots/{bot_id}/browser/open")
async def open_browser(bot_id: str, body: BrowserOpenIn) -> dict:
    return await browser_manager.open(
        bot_id, url=body.url, engine=body.engine, control=body.control
    )


@router.post("/api/bots/{bot_id}/browser/close")
async def close_browser(bot_id: str) -> dict:
    return await browser_manager.close(bot_id)


@router.post("/api/bots/{bot_id}/browser/control")
async def set_browser_control(bot_id: str, body: BrowserControlIn) -> dict:
    return await browser_manager.set_control(bot_id, body.control)


@router.post("/api/bots/{bot_id}/browser/navigate")
async def navigate_browser(bot_id: str, body: BrowserNavIn) -> dict:
    return await browser_manager.navigate(bot_id, body.url)


@router.post("/api/bots/{bot_id}/browser/history")
async def browser_history(bot_id: str, body: BrowserHistoryIn) -> dict:
    return await browser_manager.history_nav(bot_id, body.action)


@router.post("/api/bots/{bot_id}/browser/tabs")
async def new_browser_tab(bot_id: str, body: BrowserNavIn | None = None) -> dict:
    return await browser_manager.new_tab(
        bot_id, url=body.url if body else "https://example.com"
    )


@router.post("/api/bots/{bot_id}/browser/tabs/{tab_id}/select")
async def select_browser_tab(bot_id: str, tab_id: str) -> dict:
    return await browser_manager.select_tab(bot_id, tab_id)


@router.delete("/api/bots/{bot_id}/browser/tabs/{tab_id}")
async def close_browser_tab(bot_id: str, tab_id: str) -> dict:
    return await browser_manager.close_tab(bot_id, tab_id)


@router.post("/api/bots/{bot_id}/browser/click")
async def click_browser(bot_id: str, body: BrowserClickIn) -> dict:
    return await browser_manager.click_pct(bot_id, body.xPct, body.yPct)


@router.post("/api/bots/{bot_id}/browser/type")
async def type_browser(bot_id: str, body: BrowserTypeIn) -> dict:
    return await browser_manager.type_text(bot_id, body.text, body.pressEnter)


@router.websocket("/ws/browser/{bot_id}")
async def browser_ws(websocket: WebSocket, bot_id: str) -> None:
    if not is_websocket_authenticated(websocket):
        await websocket.close(code=4401, reason="Authentication required")
        return
    await browser_manager.stream_screencast(bot_id, websocket)
