"""Real multi-tab Chromium browser manager (Playwright + CDP Screencast + @ref snapshots)."""

import asyncio
import base64
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from playwright.async_api import BrowserContext, CDPSession, Page, Playwright, async_playwright

from app.config import settings

DESKTOP_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/134.0.0.0 Safari/537.36"
)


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
    """Manages on-demand, isolated, multi-tab Chromium sessions per bot with CDP screencast."""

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

            launch_kwargs: dict[str, Any] = {
                "user_data_dir": str(profile_dir),
                "headless": True,
                "viewport": {"width": 1280, "height": 800},
                "locale": "en-US",
                "user_agent": DESKTOP_USER_AGENT,
                "ignore_https_errors": True,
            }

            # Prefer real system Chrome, then Playwright's full Chromium binary, then default.
            context: BrowserContext | None = None
            for channel in ("chrome", "chromium", None):
                try:
                    if channel:
                        context = await pw.chromium.launch_persistent_context(
                            channel=channel, **launch_kwargs
                        )
                    else:
                        context = await pw.chromium.launch_persistent_context(**launch_kwargs)
                    break
                except Exception:
                    continue
            if context is None:
                raise RuntimeError("Failed to launch Chromium browser context")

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
            await asyncio.sleep(0.25)
        return await self._snapshot(inst)

    async def wheel_scroll(self, bot_id: str, delta_y: int = 500) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return self.idle_state()
        page = inst.active_page()
        if page:
            await page.mouse.wheel(0, delta_y)
            await asyncio.sleep(0.2)
        return await self._snapshot(inst)

    async def type_text(self, bot_id: str, text: str, press_enter: bool = False) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return self.idle_state()
        page = inst.active_page()
        if page:
            if text:
                await page.keyboard.type(text)
            if press_enter:
                await page.keyboard.press("Enter")
                await asyncio.sleep(0.35)
        return await self._snapshot(inst)

    async def press_key(self, bot_id: str, key: str) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        try:
            await page.keyboard.press(key)
            await asyncio.sleep(0.25)
            await self._snapshot(inst)
            return f"Pressed '{key}'. Current URL: {page.url}"
        except Exception as exc:
            return f"Failed to press '{key}': {type(exc).__name__}: {exc}"

    def _resolve_locator(self, page: Page, target: str):
        t = target.strip()
        if t.startswith("@e") and t[2:].isdigit():
            return page.locator(f'[data-vpbot-ref="{t[1:]}"]').first
        return page.locator(t).first

    async def click_target(self, bot_id: str, target: str) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        try:
            loc = self._resolve_locator(page, target)
            try:
                await loc.click(timeout=6000)
            except Exception:
                # Fallback 1: visible text match if not a @ref or CSS selector failed
                if not target.strip().startswith("@e"):
                    try:
                        await page.get_by_text(target.strip(), exact=False).first.click(timeout=4000)
                    except Exception:
                        await loc.click(force=True, timeout=4000)
                else:
                    # Fallback 2: force click (handles custom overlays / Bootstrap dropdowns)
                    await loc.click(force=True, timeout=4000)
            await asyncio.sleep(0.45)
            await self._snapshot(inst)
            return f"Clicked '{target}'. Current URL: {page.url}"
        except Exception as exc:
            return f"Click failed on '{target}': {type(exc).__name__}: {exc}"

    async def fill_target(
        self, bot_id: str, target: str, value: str, press_enter: bool = False
    ) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        try:
            loc = self._resolve_locator(page, target)
            tag = await loc.evaluate("el => el.tagName.toLowerCase()")
            if tag == "select":
                return await self.select_option(bot_id, target, value)
            await loc.click(timeout=6000)
            await loc.fill(value, timeout=6000)
            if press_enter:
                await page.keyboard.press("Enter")
                await asyncio.sleep(0.5)
            else:
                await asyncio.sleep(0.25)
            await self._snapshot(inst)
            return f"Filled '{target}' with '{value}'. Current URL: {page.url}"
        except Exception as exc:
            return f"Fill failed on '{target}': {type(exc).__name__}: {exc}"

    async def select_option(self, bot_id: str, target: str, value: str) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        try:
            loc = self._resolve_locator(page, target)
            # Try matching by value, then by label, then partial label via JS
            try:
                await loc.select_option(value=value, force=True, timeout=4000)
            except Exception:
                try:
                    await loc.select_option(label=value, force=True, timeout=4000)
                except Exception:
                    matched = await loc.evaluate(
                        """(el, needle) => {
                            const q = needle.toLowerCase();
                            const opts = Array.from(el.options || []);
                            const found = opts.find(o =>
                                (o.value || '').toLowerCase() === q ||
                                (o.text || '').toLowerCase().includes(q)
                            );
                            if (!found) return null;
                            el.value = found.value;
                            el.dispatchEvent(new Event('change', { bubbles: true }));
                            return found.text.trim() + ' (' + found.value + ')';
                        }""",
                        value,
                    )
                    if not matched:
                        return f"No option matching '{value}' found in '{target}'."
            await asyncio.sleep(0.35)
            await self._snapshot(inst)
            return f"Selected '{value}' in '{target}'. Current URL: {page.url}"
        except Exception as exc:
            return f"Select failed on '{target}': {type(exc).__name__}: {exc}"

    async def scroll_page(self, bot_id: str, delta_y: int = 600) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        try:
            await page.mouse.wheel(0, delta_y)
            await asyncio.sleep(0.35)
            await self._snapshot(inst)
            return f"Scrolled by {delta_y}px. Current URL: {page.url}"
        except Exception as exc:
            return f"Scroll failed: {type(exc).__name__}: {exc}"

    async def snapshot_refs(self, bot_id: str, limit: int = 60) -> str:
        """Stamp visible interactive elements with @e1, @e2... refs and return compact map."""
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        try:
            title = await page.title()
            items = await page.evaluate(
                """(limit) => {
                    document.querySelectorAll('[data-vpbot-ref]').forEach(el => el.removeAttribute('data-vpbot-ref'));
                    const interactiveTags = new Set(['button', 'a', 'input', 'textarea', 'select', 'summary']);
                    const interactiveRoles = new Set([
                        'button', 'link', 'textbox', 'combobox', 'option',
                        'menuitem', 'tab', 'checkbox', 'radio', 'switch', 'gridcell'
                    ]);
                    const all = Array.from(document.querySelectorAll('*'));
                    const out = [];
                    let idx = 0;
                    for (const el of all) {
                        const tag = el.tagName.toLowerCase();
                        if (tag === 'input' && (el.type || '').toLowerCase() === 'hidden') continue;
                        const role = (el.getAttribute('role') || '').toLowerCase();
                        const style = window.getComputedStyle(el);
                        const r = el.getBoundingClientRect();
                        const isHidden = style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0';

                        const isNative = interactiveTags.has(tag) && (tag !== 'a' || el.hasAttribute('href'));
                        const isAria = interactiveRoles.has(role);
                        const isEditable = el.isContentEditable;
                        const isPointerLeaf = (
                            style.cursor === 'pointer' &&
                            el.children.length <= 2 &&
                            (el.innerText || '').trim().length > 0 &&
                            (el.innerText || '').trim().length <= 60
                        );

                        if (!isNative && !isAria && !isEditable && !isPointerLeaf) continue;
                        if (tag !== 'select' && (isHidden || r.width < 4 || r.height < 4)) continue;
                        if (tag !== 'select' && (r.bottom < 0 || r.top > window.innerHeight + 600)) continue;
                        // Avoid duplicating child pointer elements inside an already-tagged interactive parent
                        if (!isNative && el.closest('[data-vpbot-ref]')) continue;

                        idx += 1;
                        const ref = 'e' + idx;
                        el.setAttribute('data-vpbot-ref', ref);

                        const label = (
                            el.getAttribute('aria-label') ||
                            el.getAttribute('placeholder') ||
                            el.getAttribute('title') ||
                            el.getAttribute('name') ||
                            ''
                        ).trim().slice(0, 50);

                        if (tag === 'select') {
                            const opts = Array.from(el.options || [])
                                .map(o => (o.text || o.value || '').trim())
                                .filter(Boolean)
                                .slice(0, 8)
                                .join(', ');
                            out.push(`@${ref} select name="${el.name || el.id}" label="${label}" options=[${opts}]`);
                        } else {
                            const txt = (el.innerText || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
                            const typeAttr = tag === 'input' ? `[${el.type || 'text'}]` : (role ? `[role=${role}]` : '');
                            out.push(`@${ref} ${tag}${typeAttr} label="${label}" text="${txt}"`);
                        }
                        if (out.length >= limit) break;
                    }
                    return out;
                }""",
                limit,
            )
            header = f"URL: {page.url}\nTitle: {title}\nInteractive elements (use @eN with browser_click / browser_fill / browser_select):"
            return header + "\n" + ("\n".join(items) if items else "(none)")
        except Exception as exc:
            return f"Snapshot failed: {type(exc).__name__}: {exc}"

    async def extract_text(self, bot_id: str, max_chars: int = 8000) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        try:
            title = await page.title()
            body = await page.evaluate(
                "() => (document.body && document.body.innerText) ? document.body.innerText : ''"
            )
            links = await page.evaluate(
                "() => Array.from(document.querySelectorAll('a[href]')).slice(0, 20).map(a => `${a.innerText.trim().slice(0,40)} -> ${a.href}`)"
            )
            text = f"URL: {page.url}\nTitle: {title}\n\n{body[:max_chars]}"
            if links:
                text += "\n\nLinks:\n" + "\n".join(links[:15])
            return text
        except Exception as exc:
            return f"Extract failed: {type(exc).__name__}: {exc}"

    async def stream_screencast(self, bot_id: str, ws: WebSocket) -> None:
        """Stream live CDP Page.startScreencast frames and handle interactive user events over WebSocket."""
        await ws.accept()
        cdp: CDPSession | None = None
        attached_page: Page | None = None
        closed = False

        async def _detach_cdp() -> None:
            nonlocal cdp, attached_page
            if cdp is not None:
                try:
                    await cdp.send("Page.stopScreencast")
                except Exception:
                    pass
                try:
                    await cdp.detach()
                except Exception:
                    pass
                cdp = None
                attached_page = None

        frame_queue: asyncio.Queue[tuple[str, int | None, str]] = asyncio.Queue(maxsize=2)

        async def _frame_sender() -> None:
            while not closed:
                try:
                    data_url, sid, page_url = await frame_queue.get()
                    if cdp is not None and sid is not None:
                        await cdp.send("Page.screencastFrameAck", {"sessionId": sid})
                    await ws.send_json(
                        {
                            "type": "frame",
                            "screenshotUrl": data_url,
                            "lastUpdated": datetime.now().strftime("%H:%M:%S"),
                            "url": page_url,
                        }
                    )
                except asyncio.CancelledError:
                    break
                except Exception:
                    break

        async def _attach_page(inst: BotBrowserInstance, page: Page) -> None:
            nonlocal cdp, attached_page
            if attached_page is page and cdp is not None:
                return
            await _detach_cdp()
            try:
                cdp = await inst.context.new_cdp_session(page)
                attached_page = page

                def _on_frame(params: dict[str, Any]) -> None:
                    if closed:
                        return
                    data = params.get("data")
                    sid = params.get("sessionId")
                    if data:
                        data_url = "data:image/jpeg;base64," + data
                        inst.last_screenshot_b64 = data_url
                        inst.last_updated = datetime.now().strftime("%H:%M:%S")
                        # Drop stale queued frame if sender is busy so UI always shows latest frame in order
                        if frame_queue.full():
                            try:
                                frame_queue.get_nowait()
                            except asyncio.QueueEmpty:
                                pass
                        try:
                            frame_queue.put_nowait((data_url, sid, page.url))
                        except asyncio.QueueFull:
                            pass

                cdp.on("Page.screencastFrame", _on_frame)
                await cdp.send(
                    "Page.startScreencast",
                    {
                        "format": "jpeg",
                        "quality": 70,
                        "maxWidth": 1280,
                        "maxHeight": 800,
                        "everyNthFrame": 1,
                    },
                )
            except Exception:
                await _detach_cdp()

        async def _meta_loop() -> None:
            """Periodically sync tab list, URL, title, and ensure CDP stays attached to the active tab."""
            while not closed:
                inst = self._instances.get(bot_id)
                if not inst or not inst.active_page():
                    await _detach_cdp()
                    try:
                        await ws.send_json({"type": "state", "state": self.idle_state()})
                    except Exception:
                        break
                    await asyncio.sleep(1.0)
                    continue

                page = inst.active_page()
                assert page is not None
                if page is not attached_page:
                    await _attach_page(inst, page)

                try:
                    snap = await self._snapshot(inst, capture=(inst.last_screenshot_b64 is None))
                    # Avoid re-sending 80KB base64 JPEG in periodic metadata ticks
                    meta_snap = {**snap, "screenshotUrl": None}
                    await ws.send_json({"type": "state", "state": meta_snap})
                except Exception:
                    break
                await asyncio.sleep(1.0)

        frame_task = asyncio.create_task(_frame_sender())
        meta_task = asyncio.create_task(_meta_loop())
        try:
            while True:
                msg = await ws.receive_json()
                action = msg.get("action")
                inst = self._instances.get(bot_id)
                page = inst.active_page() if inst else None
                if action == "click" and page:
                    vp = page.viewport_size or {"width": 1280, "height": 800}
                    x = max(1, min(vp["width"] - 1, vp["width"] * (float(msg.get("xPct", 50)) / 100.0)))
                    y = max(1, min(vp["height"] - 1, vp["height"] * (float(msg.get("yPct", 50)) / 100.0)))
                    await page.mouse.click(x, y)
                elif action == "wheel" and page:
                    vp = page.viewport_size or {"width": 1280, "height": 800}
                    x_pct = msg.get("xPct")
                    y_pct = msg.get("yPct")
                    if x_pct is not None and y_pct is not None:
                        x = max(1, min(vp["width"] - 1, vp["width"] * (float(x_pct) / 100.0)))
                        y = max(1, min(vp["height"] - 1, vp["height"] * (float(y_pct) / 100.0)))
                        await page.mouse.move(x, y)
                    delta_x = int(msg.get("deltaX", 0))
                    delta_y = int(msg.get("deltaY", 200))
                    await page.mouse.wheel(delta_x, delta_y)
                elif action == "type" and page:
                    text = str(msg.get("text", ""))
                    if text:
                        await page.keyboard.type(text)
                    if bool(msg.get("pressEnter", False)):
                        await page.keyboard.press("Enter")
                elif action == "key" and page:
                    key = str(msg.get("key", ""))
                    if key:
                        await page.keyboard.press(key)
                elif action == "navigate":
                    await self.navigate(bot_id, str(msg.get("url", "")))
                elif action == "history":
                    await self.history_nav(bot_id, str(msg.get("dir", "reload")))
                elif action == "new_tab":
                    await self.new_tab(bot_id, str(msg.get("url", "https://www.google.com")))
                elif action == "select_tab":
                    await self.select_tab(bot_id, str(msg.get("tabId", "")))
                elif action == "close_tab":
                    await self.close_tab(bot_id, str(msg.get("tabId", "")))
                elif action == "control":
                    await self.set_control(bot_id, str(msg.get("control", "user")))
        except (WebSocketDisconnect, Exception):
            pass
        finally:
            closed = True
            frame_task.cancel()
            meta_task.cancel()
            await _detach_cdp()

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
