"""Real multi-tab headless Chromium browser manager (Playwright) with persistent per-bot profiles."""

import asyncio
import base64
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from playwright.async_api import BrowserContext, Page, Playwright, async_playwright

from app.config import settings


@dataclass
class BotBrowserInstance:
    bot_id: str
    engine: str
    context: BrowserContext
    tabs: dict[str, Page] = field(default_factory=dict)
    active_tab_id: str = "tab-1"
    control: str = "agent"  # agent | user
    tab_counter: int = 1
    last_screenshot_b64: str | None = None
    last_updated: str = "—"

    def active_page(self) -> Page | None:
        page = self.tabs.get(self.active_tab_id)
        if page and not page.is_closed():
            return page
        for tid, p in list(self.tabs.items()):
            if not p.is_closed():
                self.active_tab_id = tid
                return p
            self.tabs.pop(tid, None)
        return None


class BrowserManager:
    """Manages on-demand, isolated, multi-tab Playwright browser sessions per bot."""

    def __init__(self) -> None:
        self._pw: Playwright | None = None
        self._instances: dict[str, BotBrowserInstance] = {}
        self._lock = asyncio.Lock()

    async def _ensure_pw(self) -> Playwright:
        if self._pw is None:
            self._pw = await async_playwright().start()
        return self._pw

    async def shutdown(self) -> None:
        for bot_id in list(self._instances.keys()):
            await self.close(bot_id)
        if self._pw is not None:
            try:
                await self._pw.stop()
            except Exception:
                pass
            self._pw = None

    async def open(
        self,
        bot_id: str,
        url: str = "https://example.com",
        engine: str = "patchright-chromium",
        control: str = "agent",
    ) -> dict[str, Any]:
        async with self._lock:
            inst = self._instances.get(bot_id)
            if inst and inst.active_page():
                inst.control = control
                if url and url != "about:blank":
                    await self._safe_goto(inst.active_page(), url)
                return await self._snapshot(inst)

            pw = await self._ensure_pw()
            profile_dir = settings.data_dir / "browser_profiles" / "".join(
                c for c in bot_id if c.isalnum() or c in ("-", "_")
            )
            profile_dir.mkdir(parents=True, exist_ok=True)

            context = await pw.chromium.launch_persistent_context(
                user_data_dir=str(profile_dir),
                headless=True,
                viewport={"width": 1280, "height": 800},
                ignore_https_errors=True,
            )
            page = context.pages[0] if context.pages else await context.new_page()
            inst = BotBrowserInstance(
                bot_id=bot_id,
                engine=engine,
                context=context,
                tabs={"tab-1": page},
                active_tab_id="tab-1",
                control=control,
                tab_counter=1,
            )
            self._instances[bot_id] = inst

        if url and url != "about:blank":
            await self._safe_goto(page, url)
        return await self._snapshot(inst)

    async def close(self, bot_id: str) -> dict[str, Any]:
        inst = self._instances.pop(bot_id, None)
        if inst:
            try:
                await inst.context.close()
            except Exception:
                pass
        return self.idle_state()

    def idle_state(self, engine: str = "patchright-chromium") -> dict[str, Any]:
        return {
            "active": False,
            "control": "agent",
            "engine": engine,
            "url": "about:blank",
            "title": "Браузер не запущен",
            "resolution": "1280×800",
            "lastUpdated": "—",
            "screenshotUrl": None,
            "tabs": [],
            "activeTabId": None,
        }

    async def get_state(self, bot_id: str) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return self.idle_state()
        return await self._snapshot(inst)

    async def set_control(self, bot_id: str, control: str) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return self.idle_state()
        inst.control = control
        return await self._snapshot(inst, capture=False)

    async def new_tab(self, bot_id: str, url: str = "https://example.com") -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return await self.open(bot_id, url=url)
        page = await inst.context.new_page()
        inst.tab_counter += 1
        tid = f"tab-{inst.tab_counter}"
        inst.tabs[tid] = page
        inst.active_tab_id = tid
        if url and url != "about:blank":
            await self._safe_goto(page, url)
        return await self._snapshot(inst)

    async def select_tab(self, bot_id: str, tab_id: str) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst or tab_id not in inst.tabs:
            return await self.get_state(bot_id)
        inst.active_tab_id = tab_id
        page = inst.active_page()
        if page:
            await page.bring_to_front()
        return await self._snapshot(inst)

    async def close_tab(self, bot_id: str, tab_id: str) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return self.idle_state()
        page = inst.tabs.pop(tab_id, None)
        if page and not page.is_closed():
            try:
                await page.close()
            except Exception:
                pass
        if not inst.tabs:
            return await self.close(bot_id)
        if inst.active_tab_id == tab_id:
            inst.active_tab_id = next(iter(inst.tabs.keys()))
        return await self._snapshot(inst)

    async def navigate(self, bot_id: str, url: str) -> dict[str, Any]:
        norm = url.strip()
        if norm and not norm.startswith(("http://", "https://")):
            norm = f"https://{norm}"
        inst = self._instances.get(bot_id)
        if not inst:
            return await self.open(bot_id, url=norm)
        page = inst.active_page()
        if page:
            await self._safe_goto(page, norm)
        return await self._snapshot(inst)

    async def history_nav(self, bot_id: str, action: str) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return self.idle_state()
        page = inst.active_page()
        if page:
            try:
                if action == "back":
                    await page.go_back(timeout=10000)
                elif action == "forward":
                    await page.go_forward(timeout=10000)
                else:
                    await page.reload(timeout=15000)
            except Exception:
                pass
        return await self._snapshot(inst)

    async def click_pct(self, bot_id: str, x_pct: float, y_pct: float) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return self.idle_state()
        page = inst.active_page()
        if page:
            vp = page.viewport_size or {"width": 1280, "height": 800}
            x = max(1, min(vp["width"] - 1, vp["width"] * (x_pct / 100.0)))
            y = max(1, min(vp["height"] - 1, vp["height"] * (y_pct / 100.0)))
            await page.mouse.click(x, y)
            await asyncio.sleep(0.35)
        return await self._snapshot(inst)

    async def click_selector(self, bot_id: str, selector: str) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        await page.locator(selector).first.click(timeout=10000)
        await asyncio.sleep(0.3)
        await self._snapshot(inst)
        return f"Clicked '{selector}'. Current URL: {page.url}"

    async def type_text(self, bot_id: str, text: str, press_enter: bool = False) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return self.idle_state()
        page = inst.active_page()
        if page:
            await page.keyboard.type(text)
            if press_enter:
                await page.keyboard.press("Enter")
                await asyncio.sleep(0.5)
        return await self._snapshot(inst)

    async def extract_text(self, bot_id: str, max_chars: int = 8000) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        title = await page.title()
        body = await page.evaluate("() => (document.body && document.body.innerText) ? document.body.innerText : ''")
        links = await page.evaluate(
            "() => Array.from(document.querySelectorAll('a[href]')).slice(0, 20).map(a => `${a.innerText.trim().slice(0,40)} -> ${a.href}`)"
        )
        text = f"URL: {page.url}\nTitle: {title}\n\n{body[:max_chars]}"
        if links:
            text += "\n\nLinks:\n" + "\n".join(links[:15])
        return text

    async def _safe_goto(self, page: Page | None, url: str) -> None:
        if not page:
            return
        try:
            await page.goto(url, wait_until="domcontentloaded", timeout=20000)
            await asyncio.sleep(0.35)
        except Exception:
            pass

    async def _snapshot(self, inst: BotBrowserInstance, capture: bool = True) -> dict[str, Any]:
        page = inst.active_page()
        if not page:
            return self.idle_state(inst.engine)

        if capture:
            try:
                raw = await page.screenshot(type="jpeg", quality=72)
                inst.last_screenshot_b64 = "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
                inst.last_updated = datetime.now().strftime("%H:%M:%S")
            except Exception:
                pass

        tabs_meta = []
        for tid, p in list(inst.tabs.items()):
            if p.is_closed():
                inst.tabs.pop(tid, None)
                continue
            try:
                t_title = (await p.title()) or p.url or "Tab"
            except Exception:
                t_title = p.url or "Tab"
            tabs_meta.append({"id": tid, "title": t_title[:48], "url": p.url})

        try:
            cur_title = (await page.title()) or page.url
        except Exception:
            cur_title = page.url

        return {
            "active": True,
            "control": inst.control,
            "engine": inst.engine,
            "url": page.url,
            "title": cur_title,
            "resolution": "1280×800",
            "lastUpdated": inst.last_updated,
            "screenshotUrl": inst.last_screenshot_b64,
            "tabs": tabs_meta,
            "activeTabId": inst.active_tab_id,
        }


browser_manager = BrowserManager()
