"""Real multi-tab Chromium browser manager (Playwright + CDP Screencast + @ref snapshots)."""

import asyncio
import base64
import json
import re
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

# Ported from OpenMausBot server/browser/cdp/snapshot.ts & refs.ts
_AX_INTERACTIVE = {
    "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox",
    "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider",
    "spinbutton", "treeitem", "iframe",
}
_AX_VALUED = {"textbox", "searchbox", "combobox", "spinbutton", "slider"}
_AX_FLATTENED = {"generic", "none", "presentation", "GenericContainer", "Section", "LabelText", "Div", "group-unnamed"}
_AX_SKIPPED = {"InlineTextBox", "LineBreak", "ListMarker"}
_AX_STYLE_CANDIDATES = {
    "generic", "none", "presentation", "GenericContainer", "Section", "LabelText", "img",
    "image", "listitem", "cell", "gridcell", "row", "paragraph", "StaticText", "heading",
    "figure", "article", "group",
}
_REF_RE = re.compile(r"^(?:aria-ref\s*=\s*)?@?(e\d+)$")

_STYLE_READ_JS = """function (...nodes) {
  return nodes.map((node) => {
    const element = node && node.nodeType === 1 ? node : (node && node.parentElement);
    if (!element) return false;
    const cursor = getComputedStyle(element).cursor;
    const parent = element.parentElement || (element.getRootNode && element.getRootNode().host) || null;
    return cursor === "pointer" && !(parent && getComputedStyle(parent).cursor === "pointer");
  });
}"""

_SELECT_JS = """function (needle) {
  const el = this;
  if (!el || el.tagName.toLowerCase() !== "select") return { ok: false, error: "not_select" };
  const q = String(needle || "").trim().toLowerCase();
  const opts = Array.from(el.options || []);
  const found =
    opts.find(o => (o.value || "").toLowerCase() === q) ||
    opts.find(o => (o.text || "").trim().toLowerCase() === q) ||
    opts.find(o => (o.text || "").toLowerCase().includes(q) || (o.value || "").toLowerCase().includes(q));
  if (!found) return { ok: false, error: "no_match", sample: opts.slice(0, 10).map(o => (o.text || o.value || "").trim()) };
  el.value = found.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, value: found.value, label: (found.text || "").trim() };
}"""


def _parse_ref(target: str) -> str | None:
    m = _REF_RE.match(target.strip())
    return m.group(1) if m else None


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
    ref_counter: int = 0
    refs_by_id: dict[str, int] = field(default_factory=dict)
    refs_by_node: dict[int, str] = field(default_factory=dict)

    def ref_for(self, backend_node_id: int) -> str:
        existing = self.refs_by_node.get(backend_node_id)
        if existing:
            return existing
        self.ref_counter += 1
        ref = f"e{self.ref_counter}"
        self.refs_by_id[ref] = backend_node_id
        self.refs_by_node[backend_node_id] = ref
        return ref

    def resolve_ref(self, target: str) -> int | None:
        ref = _parse_ref(target)
        return self.refs_by_id.get(ref) if ref else None

    def clear_refs(self) -> None:
        self.refs_by_id.clear()
        self.refs_by_node.clear()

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


_STEALTH_INIT_SCRIPT = """
Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
if (!window.chrome) { window.chrome = { runtime: {} }; }
Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
"""


MAX_AGENT_TABS = 10
WARN_AGENT_TABS = 5


def normalize_browser_engine(raw: str | None) -> str:
    val = (raw or "").strip().lower()
    if val in ("chromium-stealth", "patchright-chromium", ""):
        return "chromium-stealth"
    if val in ("chromium-standard", "chromium-cdp", "chromium"):
        return "chromium-standard"
    if val in ("firefox", "camoufox"):
        return "firefox"
    return "chromium-stealth"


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
        engine: str = "chromium-stealth",
        control: str = "agent",
    ) -> dict[str, Any]:
        norm_engine = normalize_browser_engine(engine)
        async with self._lock:
            inst = self._instances.get(bot_id)
            if inst and inst.active_page():
                # If user requested a different browser engine, recreate context with the new engine
                if normalize_browser_engine(inst.engine) == norm_engine:
                    inst.control = control
                    if url and url != "about:blank":
                        await self._safe_goto(inst.active_page(), url)
                    return await self._snapshot(inst)
                old = self._instances.pop(bot_id, None)
                if old:
                    try:
                        await old.context.close()
                    except Exception:
                        pass

            pw = await self._ensure_pw()
            safe_id = "".join(c for c in bot_id if c.isalnum() or c in ("-", "_"))
            profile_dir = settings.data_dir / "browser_profiles" / (
                f"{safe_id}-firefox" if norm_engine == "firefox" else safe_id
            )
            profile_dir.mkdir(parents=True, exist_ok=True)

            import platform as _plat

            is_linux = _plat.system().lower() == "linux"
            context: BrowserContext | None = None

            if norm_engine == "firefox":
                try:
                    context = await pw.firefox.launch_persistent_context(
                        user_data_dir=str(profile_dir),
                        headless=True,
                        viewport={"width": 1280, "height": 800},
                        locale="en-US",
                        ignore_https_errors=True,
                    )
                except Exception as exc:
                    raise RuntimeError(
                        f"Playwright Firefox is not installed or failed to launch ({exc}). "
                        "Install via `playwright install firefox` or switch engine to `chromium-stealth`."
                    )
            else:
                args = ["--no-sandbox", "--disable-dev-shm-usage"] if is_linux else []
                if norm_engine == "chromium-stealth":
                    args.append("--disable-blink-features=AutomationControlled")
                launch_kwargs: dict[str, Any] = {
                    "user_data_dir": str(profile_dir),
                    "headless": True,
                    "viewport": {"width": 1280, "height": 800},
                    "locale": "en-US",
                    "user_agent": DESKTOP_USER_AGENT,
                    "ignore_https_errors": True,
                    "args": args,
                }
                if norm_engine == "chromium-stealth":
                    launch_kwargs["ignore_default_args"] = ["--enable-automation"]

                # Prefer real system Chrome, then Playwright's full Chromium binary, then default.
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
                if norm_engine == "chromium-stealth":
                    await context.add_init_script(_STEALTH_INIT_SCRIPT)

            page = context.pages[0] if context.pages else await context.new_page()
            inst = BotBrowserInstance(
                bot_id=bot_id,
                engine=norm_engine,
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
            "title": "Browser not started",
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

    def tab_count(self, bot_id: str) -> int:
        inst = self._instances.get(bot_id)
        if not inst:
            return 0
        for tid, p in list(inst.tabs.items()):
            if p.is_closed():
                inst.tabs.pop(tid, None)
        return len(inst.tabs)

    async def new_tab(
        self,
        bot_id: str,
        url: str = "https://example.com",
        *,
        max_tabs: int | None = None,
    ) -> dict[str, Any]:
        inst = self._instances.get(bot_id)
        if not inst:
            return await self.open(bot_id, url=url)
        for tid, p in list(inst.tabs.items()):
            if p.is_closed():
                inst.tabs.pop(tid, None)
        if max_tabs is not None and len(inst.tabs) >= max_tabs:
            open_list = ", ".join(inst.tabs.keys())
            raise RuntimeError(
                f"Tab limit reached ({len(inst.tabs)}/{max_tabs} tabs open: {open_list}). "
                "Close an unused tab with browser_action(action='close_tab', tab_id=...) "
                "or reuse an existing tab with browser_action(action='navigate', url=...)."
            )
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

    async def _capture_page_state(self, page: Page) -> dict[str, str]:
        try:
            return await page.evaluate(
                "() => ({ url: location.href, title: document.title || '', text: (document.body ? document.body.innerText : '').slice(0, 120000) })"
            )
        except Exception:
            return {"url": page.url, "title": "", "text": ""}

    def _describe_page_change(self, before: dict[str, str], after: dict[str, str]) -> str:
        """Ported from OpenMausBot's describePageChange: tells the agent exactly what changed after an action."""
        if after["url"] != before["url"]:
            title_part = f' ("{after["title"]}")' if after["title"] else ""
            return (
                f"Page navigated to {after['url']}{title_part}. "
                "Refs from earlier snapshots no longer apply; call browser_action(action='snapshot') before acting on refs."
            )
        prev_lines = [ln.strip() for ln in before["text"].splitlines() if ln.strip()]
        next_lines = [ln.strip() for ln in after["text"].splitlines() if ln.strip()]
        prev_counts: dict[str, int] = {}
        for ln in prev_lines:
            prev_counts[ln] = prev_counts.get(ln, 0) + 1
        added: list[str] = []
        for ln in next_lines:
            if prev_counts.get(ln, 0) > 0:
                prev_counts[ln] -= 1
            else:
                added.append(ln)
        next_counts: dict[str, int] = {}
        for ln in next_lines:
            next_counts[ln] = next_counts.get(ln, 0) + 1
        removed: list[str] = []
        for ln in prev_lines:
            if next_counts.get(ln, 0) > 0:
                next_counts[ln] -= 1
            else:
                removed.append(ln)

        if not added and not removed:
            return "The visible text of the page did not change."
        parts: list[str] = []
        if added:
            parts.append("Appeared: " + ", ".join(repr(x[:120]) for x in added[:12]))
        if removed:
            parts.append("Disappeared: " + ", ".join(repr(x[:120]) for x in removed[:8]))
        return " ".join(parts)

    async def eval_js(self, bot_id: str, expression: str) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        try:
            res = await page.evaluate(expression)
            out = str(res)
            return out[:6000]
        except Exception as exc:
            return f"Eval error: {type(exc).__name__}: {exc}"

    async def _cdp_click_node(self, cdp: CDPSession, backend_node_id: int) -> None:
        """Click a Chrome backendDOMNodeId via scrollIntoView + boxModel CDP mouse events, falling back to DOM click."""
        try:
            await cdp.send("DOM.scrollIntoViewIfNeeded", {"backendNodeId": backend_node_id})
        except Exception:
            pass
        try:
            box = await cdp.send("DOM.getBoxModel", {"backendNodeId": backend_node_id})
            quad = box.get("model", {}).get("content") or box.get("model", {}).get("border")
            if quad and len(quad) >= 8:
                xs = [quad[0], quad[2], quad[4], quad[6]]
                ys = [quad[1], quad[3], quad[5], quad[7]]
                cx = sum(xs) / 4.0
                cy = sum(ys) / 4.0
                if max(xs) - min(xs) >= 1 and max(ys) - min(ys) >= 1:
                    await cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": cx, "y": cy})
                    await cdp.send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": cx, "y": cy, "button": "left", "clickCount": 1})
                    await cdp.send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": cx, "y": cy, "button": "left", "clickCount": 1})
                    return
        except Exception:
            pass
        resolved = await cdp.send("DOM.resolveNode", {"backendNodeId": backend_node_id})
        obj_id = resolved.get("object", {}).get("objectId")
        if not obj_id:
            raise RuntimeError("Node is no longer attached to DOM; call browser_action(action='snapshot') again.")
        await cdp.send(
            "Runtime.callFunctionOn",
            {"objectId": obj_id, "functionDeclaration": "function() { this.click(); }"},
        )

    async def click_target(self, bot_id: str, target: str) -> str:
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        before = await self._capture_page_state(page)
        try:
            backend_id = inst.resolve_ref(target)
            if backend_id is not None:
                cdp = await inst.context.new_cdp_session(page)
                try:
                    await self._cdp_click_node(cdp, backend_id)
                finally:
                    await cdp.detach()
            elif _parse_ref(target):
                return f"Stale ref '{target}'. Call browser_action(action='snapshot') to get fresh refs."
            else:
                loc = page.locator(target.strip()).first
                try:
                    await loc.click(timeout=5000)
                except Exception:
                    try:
                        await page.get_by_text(target.strip(), exact=False).first.click(timeout=3500)
                    except Exception:
                        await loc.click(force=True, timeout=3500)
            await asyncio.sleep(0.45)
            after = await self._capture_page_state(page)
            if after["url"] != before["url"]:
                inst.clear_refs()
            diff = self._describe_page_change(before, after)
            return f"Clicked '{target}'. {diff}"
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
        before = await self._capture_page_state(page)
        try:
            backend_id = inst.resolve_ref(target)
            if backend_id is not None:
                cdp = await inst.context.new_cdp_session(page)
                try:
                    resolved = await cdp.send("DOM.resolveNode", {"backendNodeId": backend_id})
                    obj_id = resolved.get("object", {}).get("objectId")
                    if not obj_id:
                        return f"Stale ref '{target}'. Call browser_action(action='snapshot') again."
                    tag_res = await cdp.send(
                        "Runtime.callFunctionOn",
                        {
                            "objectId": obj_id,
                            "functionDeclaration": "function() { return (this.tagName || '').toLowerCase(); }",
                            "returnByValue": True,
                        },
                    )
                    tag = str(tag_res.get("result", {}).get("value") or "")
                    if tag == "select":
                        await cdp.detach()
                        return await self.select_option(bot_id, target, value)
                    await self._cdp_click_node(cdp, backend_id)
                    await cdp.send(
                        "Runtime.callFunctionOn",
                        {
                            "objectId": obj_id,
                            "functionDeclaration": """function(val) {
                                this.focus();
                                if ('value' in this) {
                                    this.value = val;
                                    this.dispatchEvent(new Event('input', { bubbles: true }));
                                    this.dispatchEvent(new Event('change', { bubbles: true }));
                                } else if (this.isContentEditable) {
                                    this.textContent = val;
                                    this.dispatchEvent(new Event('input', { bubbles: true }));
                                }
                            }""",
                            "arguments": [{"value": value}],
                        },
                    )
                finally:
                    try:
                        await cdp.detach()
                    except Exception:
                        pass
            elif _parse_ref(target):
                return f"Stale ref '{target}'. Call browser_action(action='snapshot') to get fresh refs."
            else:
                loc = page.locator(target.strip()).first
                tag = await loc.evaluate("el => el.tagName.toLowerCase()")
                if tag == "select":
                    return await self.select_option(bot_id, target, value)
                await loc.click(timeout=5000)
                await loc.fill(value, timeout=5000)

            if press_enter:
                await page.keyboard.press("Enter")
                await asyncio.sleep(0.5)
            else:
                await asyncio.sleep(0.25)
            after = await self._capture_page_state(page)
            diff = self._describe_page_change(before, after)
            return f"Filled '{target}' with '{value}'. {diff}"
        except Exception as exc:
            return f"Fill failed on '{target}': {type(exc).__name__}: {exc}"

    async def select_option(self, bot_id: str, target: str, value: str) -> str:
        """Fast 1ms JS select matching value -> exact label -> substring label (OpenMausBot actions.ts pattern)."""
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        before = await self._capture_page_state(page)
        try:
            backend_id = inst.resolve_ref(target)
            res: dict[str, Any] = {}
            if backend_id is not None:
                cdp = await inst.context.new_cdp_session(page)
                try:
                    resolved = await cdp.send("DOM.resolveNode", {"backendNodeId": backend_id})
                    obj_id = resolved.get("object", {}).get("objectId")
                    if not obj_id:
                        return f"Stale ref '{target}'. Call browser_action(action='snapshot') again."
                    call = await cdp.send(
                        "Runtime.callFunctionOn",
                        {
                            "objectId": obj_id,
                            "functionDeclaration": _SELECT_JS,
                            "arguments": [{"value": value}],
                            "returnByValue": True,
                        },
                    )
                    res = call.get("result", {}).get("value") or {}
                finally:
                    await cdp.detach()
            elif _parse_ref(target):
                return f"Stale ref '{target}'. Call browser_action(action='snapshot') to get fresh refs."
            else:
                loc = page.locator(target.strip()).first
                res = await loc.evaluate(
                    """(el, needle) => {
                        if (!el || el.tagName.toLowerCase() !== 'select') return { ok: false, error: 'not_select' };
                        const q = String(needle || '').trim().toLowerCase();
                        const opts = Array.from(el.options || []);
                        const found =
                            opts.find(o => (o.value || '').toLowerCase() === q) ||
                            opts.find(o => (o.text || '').trim().toLowerCase() === q) ||
                            opts.find(o => (o.text || '').toLowerCase().includes(q) || (o.value || '').toLowerCase().includes(q));
                        if (!found) return { ok: false, error: 'no_match', sample: opts.slice(0, 10).map(o => (o.text || o.value || '').trim()) };
                        el.value = found.value;
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        return { ok: true, value: found.value, label: (found.text || '').trim() };
                    }""",
                    value,
                )

            if not res.get("ok"):
                return f"Select failed on '{target}': {res}"
            await asyncio.sleep(0.3)
            after = await self._capture_page_state(page)
            diff = self._describe_page_change(before, after)
            return f"Selected '{res.get('label') or value}' in '{target}'. {diff}"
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
            return f"Scrolled by {delta_y}px. Current URL: {page.url}"
        except Exception as exc:
            return f"Scroll failed: {type(exc).__name__}: {exc}"

    async def snapshot_refs(self, bot_id: str, max_chars: int = 24000) -> str:
        """Full CDP Accessibility.getFullAXTree snapshot with backendDOMNodeId refs & cursor:pointer detection (OpenMausBot snapshot.ts port)."""
        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return "Browser is not open."
        page = inst.active_page()
        assert page is not None
        cdp = await inst.context.new_cdp_session(page)
        try:
            title = await page.title()
            ax_resp = await cdp.send("Accessibility.getFullAXTree")
            nodes: list[dict[str, Any]] = ax_resp.get("nodes", [])
            by_id = {n["nodeId"]: n for n in nodes if "nodeId" in n}
            root = next((n for n in nodes if not n.get("parentId")), nodes[0] if nodes else None)

            def _ax_text(val: Any) -> str:
                if not isinstance(val, dict):
                    return ""
                v = val.get("value")
                return "" if v is None else str(v)

            def _clean(s: str, limit: int) -> str:
                c = " ".join(s.split())
                return c[: limit - 1] + "…" if len(c) > limit else c

            def _out_role(role: str) -> str:
                if role == "StaticText":
                    return "text"
                if role in ("Iframe", "IframePresentational"):
                    return "iframe"
                if len(role) > 1 and role[0].isupper() and role[1].islower():
                    return role[0].lower() + role[1:]
                return role

            budget = [6000]

            def _build(node: dict[str, Any] | None) -> list[dict[str, Any]]:
                if not node or budget[0] <= 0:
                    return []
                role = _ax_text(node.get("role"))
                if role in _AX_SKIPPED:
                    return []
                children: list[dict[str, Any]] = []
                for cid in node.get("childIds") or []:
                    children.extend(_build(by_id.get(cid)))
                if node.get("ignored") or role in ("RootWebArea", "WebArea"):
                    return children
                budget[0] -= 1
                props = {
                    p["name"]: _ax_text(p.get("value")) if isinstance(p.get("value"), dict) else p.get("value")
                    for p in (node.get("properties") or [])
                    if "name" in p
                }
                return [
                    {
                        "role": role,
                        "name": _clean(_ax_text(node.get("name")), 160),
                        "value": _ax_text(node.get("value")),
                        "props": props,
                        "backend_id": node.get("backendDOMNodeId"),
                        "children": children,
                        "pointer": False,
                    }
                ]

            items = _build(root)

            # Fast single-pass cursor:pointer detection across ALL visible elements (no 300-node cap!)
            # Collect all backendDOMNodeIds of pointer-edge elements via CDP DOM.describeNode or batch resolve
            candidates: list[dict[str, Any]] = []

            def _collect_candidates(it: dict[str, Any]) -> None:
                if it["backend_id"] is not None and it["role"] in _AX_STYLE_CANDIDATES:
                    # Skip bare StaticText nodes (cursor is set on their element parent, e.g. cell/div/span)
                    if it["role"] != "StaticText":
                        candidates.append(it)
                for ch in it["children"]:
                    _collect_candidates(ch)

            for it in items:
                _collect_candidates(it)

            if candidates:
                group = f"vpbot-snap-{bot_id}"
                try:
                    # Resolve in parallel batches so even 1000+ nodes finish in <30ms
                    async def _resolve_one(it: dict[str, Any]):
                        try:
                            r = await cdp.send(
                                "DOM.resolveNode",
                                {"backendNodeId": it["backend_id"], "objectGroup": group},
                            )
                            oid = r.get("object", {}).get("objectId")
                            return (it, oid) if oid else None
                        except Exception:
                            return None

                    resolved_raw = await asyncio.gather(*(_resolve_one(it) for it in candidates))
                    resolved_pairs = [p for p in resolved_raw if p is not None]
                    # Check cursor:pointer in chunks of 250 arguments
                    for start in range(0, len(resolved_pairs), 250):
                        chunk = resolved_pairs[start : start + 250]
                        call = await cdp.send(
                            "Runtime.callFunctionOn",
                            {
                                "objectId": chunk[0][1],
                                "functionDeclaration": _STYLE_READ_JS,
                                "arguments": [{"objectId": oid} for _, oid in chunk],
                                "returnByValue": True,
                            },
                        )
                        flags = call.get("result", {}).get("value") or []
                        for (it, _), is_ptr in zip(chunk, flags):
                            if is_ptr and _out_role(it["role"]) not in _AX_INTERACTIVE:
                                it["pointer"] = True
                except Exception:
                    pass
                finally:
                    try:
                        await cdp.send("Runtime.releaseObjectGroup", {"objectGroup": group})
                    except Exception:
                        pass

            lines: list[str] = []

            def _only_text(it: dict[str, Any]) -> str | None:
                chs = it["children"]
                if not chs:
                    return None
                if all(c["role"] == "StaticText" and not c["children"] and not c["pointer"] for c in chs):
                    return _clean(" ".join(c["name"] for c in chs), 200)
                return None

            def _render(it: dict[str, Any], depth: int) -> None:
                if len(lines) >= 2500:
                    return
                role = _out_role(it["role"])
                interactive = role in _AX_INTERACTIVE or it["pointer"]
                if it["role"] in _AX_FLATTENED and not it["name"] and not interactive:
                    for ch in it["children"]:
                        _render(ch, depth)
                    return
                indent = "  " * min(depth, 10)
                if it["role"] == "StaticText":
                    c = _clean(it["name"], 200)
                    if c:
                        lines.append(f"{indent}- text: {c}")
                    return

                ref = inst.ref_for(it["backend_id"]) if interactive and it["backend_id"] is not None else None
                parts = [f"{indent}- {role}"]
                if it["name"]:
                    parts.append(json.dumps(it["name"], ensure_ascii=False))
                props = it["props"]
                if props.get("checked") in ("true", True):
                    parts.append("[checked]")
                if props.get("disabled") in ("true", True):
                    parts.append("[disabled]")
                if props.get("expanded") in ("true", True):
                    parts.append("[expanded]")
                if props.get("selected") in ("true", True):
                    parts.append("[selected]")
                if ref:
                    parts.append(f"[ref=@{ref}]")
                if role in _AX_VALUED and it["value"]:
                    parts.append(f'[value={json.dumps(_clean(it["value"], 80), ensure_ascii=False)}]')
                if it["pointer"]:
                    parts.append("[cursor=pointer]")
                header = " ".join(parts)

                if role in _AX_VALUED:
                    lines.append(header)
                    return

                inline = _only_text(it)
                if inline is not None:
                    lines.append(header if (inline == it["name"] or not inline) else f"{header}: {inline}")
                    return

                at = len(lines)
                lines.append(header)
                for ch in it["children"]:
                    if ch["role"] == "StaticText" and _clean(ch["name"], 200) == it["name"]:
                        continue
                    _render(ch, depth + 1)
                if len(lines) > at + 1:
                    lines[at] = f"{header}:"

            for it in items:
                _render(it, 0)

            tree = "\n".join(lines)
            if len(tree) > max_chars:
                # Keep both top and bottom (popups/modals/calendars mount at end of body!)
                half = max_chars // 2 - 40
                tree = tree[:half] + "\n... (middle truncated) ...\n" + tree[-half:]
            header = f"URL: {page.url}\nTitle: {title}\nAccessibility tree (pass @eN to browser_action with action='click'|'fill'|'select'|'fill_secret'):"
            return header + "\n" + (tree or "(empty)")
        except Exception as exc:
            return f"Snapshot failed: {type(exc).__name__}: {exc}"
        finally:
            try:
                await cdp.detach()
            except Exception:
                pass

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
        """OpenMausBot / T3Code-style binary JPEG CDP screencast with client-paced ack & direct CDP input."""
        await ws.accept()
        cdp: CDPSession | None = None
        attached_page: Page | None = None
        closed = False
        unacked_sids: list[int] = []
        send_lock = asyncio.Lock()

        async def _detach_cdp() -> None:
            nonlocal cdp, attached_page
            unacked_sids.clear()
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

        async def _send_json_safe(payload: dict[str, Any]) -> None:
            async with send_lock:
                await ws.send_json(payload)

        async def _send_bytes_safe(raw: bytes) -> None:
            async with send_lock:
                await ws.send_bytes(raw)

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
                    if not data:
                        return
                    raw_jpeg = base64.b64decode(data)
                    inst.last_screenshot_b64 = "data:image/jpeg;base64," + data
                    inst.last_updated = datetime.now().strftime("%H:%M:%S")
                    if isinstance(sid, int):
                        unacked_sids.append(sid)

                    async def _push_bin() -> None:
                        try:
                            await _send_bytes_safe(raw_jpeg)
                        except Exception:
                            pass

                    asyncio.create_task(_push_bin())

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
            """Sync tabs/URL/title and keep CDP attached to the active tab."""
            while not closed:
                inst = self._instances.get(bot_id)
                if not inst or not inst.active_page():
                    await _detach_cdp()
                    try:
                        await _send_json_safe({"type": "state", "state": self.idle_state()})
                    except Exception:
                        break
                    await asyncio.sleep(1.0)
                    continue

                page = inst.active_page()
                assert page is not None
                if page is not attached_page:
                    await _attach_page(inst, page)

                try:
                    snap = await self._snapshot(inst, capture=False)
                    meta_snap = {**snap, "screenshotUrl": None}
                    await _send_json_safe({"type": "state", "state": meta_snap})
                except Exception:
                    break
                await asyncio.sleep(1.0)

        meta_task = asyncio.create_task(_meta_loop())
        try:
            while True:
                msg = await ws.receive_json()
                mtype = msg.get("type") or msg.get("action")
                if mtype == "ack":
                    # Client finished painting a binary frame -> ack Chromium so it sends the next frame
                    if unacked_sids and cdp is not None:
                        sid = unacked_sids.pop(0)
                        try:
                            await cdp.send("Page.screencastFrameAck", {"sessionId": sid})
                        except Exception:
                            pass
                    continue

                inst = self._instances.get(bot_id)
                page = inst.active_page() if inst else None

                if mtype == "click" and page and cdp is not None:
                    vp = page.viewport_size or {"width": 1280, "height": 800}
                    x = max(1.0, min(vp["width"] - 1.0, vp["width"] * (float(msg.get("xPct", 50)) / 100.0)))
                    y = max(1.0, min(vp["height"] - 1.0, vp["height"] * (float(msg.get("yPct", 50)) / 100.0)))
                    await cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
                    await cdp.send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1})
                    await cdp.send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1})
                elif mtype == "wheel" and page and cdp is not None:
                    vp = page.viewport_size or {"width": 1280, "height": 800}
                    x = max(1.0, min(vp["width"] - 1.0, vp["width"] * (float(msg.get("xPct", 50)) / 100.0)))
                    y = max(1.0, min(vp["height"] - 1.0, vp["height"] * (float(msg.get("yPct", 50)) / 100.0)))
                    dx = float(msg.get("deltaX", 0))
                    dy = float(msg.get("deltaY", 0))
                    await cdp.send(
                        "Input.dispatchMouseEvent",
                        {
                            "type": "mouseWheel",
                            "x": x,
                            "y": y,
                            "deltaX": dx,
                            "deltaY": dy,
                        },
                    )
                elif mtype == "type" and page:
                    text = str(msg.get("text", ""))
                    if text:
                        await page.keyboard.type(text)
                    if bool(msg.get("pressEnter", False)):
                        await page.keyboard.press("Enter")
                elif mtype == "key" and page:
                    key = str(msg.get("key", ""))
                    if key:
                        await page.keyboard.press(key)
                elif mtype == "navigate":
                    await self.navigate(bot_id, str(msg.get("url", "")))
                elif mtype == "history":
                    await self.history_nav(bot_id, str(msg.get("dir", "reload")))
                elif mtype == "new_tab":
                    await self.new_tab(bot_id, str(msg.get("url", "https://www.google.com")))
                elif mtype == "select_tab":
                    await self.select_tab(bot_id, str(msg.get("tabId", "")))
                elif mtype == "close_tab":
                    await self.close_tab(bot_id, str(msg.get("tabId", "")))
                elif mtype == "control":
                    await self.set_control(bot_id, str(msg.get("control", "user")))
        except (WebSocketDisconnect, Exception):
            pass
        finally:
            closed = True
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

    async def take_screenshot(self, bot_id: str, full_page: bool = False) -> dict[str, Any]:
        """Capture a screenshot of the active browser tab, save to uploads, and return base64 for multimodal LLM."""
        import time as _time
        from app.services.workspace import bot_workspace_dir

        inst = self._instances.get(bot_id)
        if not inst or not inst.active_page():
            return {"ok": False, "error": "Browser is not open. Call browser_open first."}
        page = inst.active_page()
        assert page is not None
        try:
            raw = await page.screenshot(type="jpeg", quality=82, full_page=bool(full_page))
            fname = f"{int(_time.time() * 1000)}_screenshot.jpg"
            up_dir = bot_workspace_dir(bot_id) / "uploads"
            up_dir.mkdir(parents=True, exist_ok=True)
            dest = up_dir / fname
            dest.write_bytes(raw)
            b64 = base64.b64encode(raw).decode("ascii")
            title = ""
            try:
                title = (await page.title()) or page.url
            except Exception:
                title = page.url
            return {
                "ok": True,
                "url": f"/api/bots/{bot_id}/uploads/{fname}",
                "path": str(dest),
                "pageUrl": page.url,
                "title": title,
                "base64": b64,
                "mimeType": "image/jpeg",
            }
        except Exception as exc:
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}


browser_manager = BrowserManager()
