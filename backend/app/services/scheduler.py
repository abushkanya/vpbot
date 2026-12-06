"""Background scheduler for cron triggers and script-based event triggers."""

import asyncio
import logging
import platform
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from croniter import croniter
from sqlalchemy import select

from app.database import async_session_factory
from app.models import BotRow, MessageRow, TriggerRuleRow, UserProfileRow
from app.services.runs import start_background_run

logger = logging.getLogger("vpbot.scheduler")


def normalize_webhook_slug(raw: str) -> str:
    """Normalize a webhook schedule/path (e.g. 'POST /hooks/my-hook' or 'my-hook') to 'my-hook'."""
    s = (raw or "").strip()
    for prefix in ("POST ", "GET ", "PUT ", "PATCH "):
        if s.upper().startswith(prefix):
            s = s[len(prefix) :].strip()
    if "://" in s:
        s = s.split("://", 1)[1]
        s = s.split("/", 1)[1] if "/" in s else ""
    s = s.strip("/")
    if s.lower().startswith("hooks/"):
        s = s[6:].strip("/")
    return s.lower()


def now_in_tz(tz_name: str | None) -> datetime:
    """Return current datetime in the configured IANA timezone (falling back to UTC)."""
    name = (tz_name or "Asia/Tokyo").strip() or "Asia/Tokyo"
    try:
        return datetime.now(ZoneInfo(name))
    except Exception:
        return datetime.now(timezone.utc)


async def execute_trigger_script(script_path: str, timeout: int = 30) -> tuple[bool, str]:
    """Run a trigger script and interpret its stdout protocol.

    Protocol:
    - Ends with 'DO NOT TRIGGER' -> (False, '')
    - Contains 'TRIGGER:' -> (True, payload after 'TRIGGER:')
    """
    path = Path(script_path).expanduser()
    if not path.exists():
        return False, f"Script not found: {path}"

    suffix = path.suffix.lower()
    if suffix == ".py":
        cmd = [sys.executable, str(path)]
    elif suffix == ".ps1":
        cmd = ["pwsh", "-NoProfile", "-File", str(path)]
    elif platform.system().lower().startswith("win"):
        cmd = ["pwsh", "-NoProfile", "-Command", str(path)]
    else:
        cmd = ["sh", str(path)]

    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        proc.kill()
        return False, f"Trigger script timed out after {timeout}s"

    text = (stdout or b"").decode("utf-8", errors="replace").strip()
    if not text:
        return False, ""

    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    last_line = lines[-1] if lines else ""
    if last_line.upper() == "DO NOT TRIGGER":
        return False, ""

    marker = "TRIGGER:"
    idx = text.upper().find(marker)
    if idx != -1:
        payload = text[idx + len(marker) :].strip()
        return True, payload

    return False, ""


async def fire_trigger_for_bot(
    trigger_id: str,
    payload: str = "",
    *,
    wait_for_result: bool = False,
) -> dict | None:
    """Wake the target bot or group room through the shared detached `runs` engine."""
    async with async_session_factory() as db:
        trg = await db.get(TriggerRuleRow, trigger_id)
        if not trg:
            return None
        bot = await db.get(BotRow, trg.bot_id)
        if not bot:
            return None
        profile = await db.get(UserProfileRow, 1)
        now_dt = now_in_tz(profile.timezone if profile else None)

        trg.last_run = now_dt.strftime("%d.%m %H:%M")
        trg.last_status = "running"

        sys_note = f"Триггер «{trg.name}» сработал" + (f": {payload[:180]}" if payload else "")
        db.add(
            MessageRow(
                id=f"trg-{int(time.time() * 1000)}",
                bot_id=bot.id,
                sender_role="system",
                sender_name="Trigger",
                content=sys_note,
            )
        )
        bot_id = bot.id
        full_prompt = trg.prompt if not payload else f"{trg.prompt}\n\nTrigger payload:\n{payload}"
        await db.commit()

    run = await start_background_run(bot_id, full_prompt, wait_if_busy=True)

    async def _finalize_status() -> dict | None:
        try:
            await asyncio.shield(run["task"])
        except BaseException:
            pass
        status_val = "alert" if run.get("error") else "ok"
        async with async_session_factory() as fin_db:
            t_row = await fin_db.get(TriggerRuleRow, trigger_id)
            if t_row:
                t_row.last_status = status_val
                await fin_db.commit()
        for ev in reversed(run.get("events") or []):
            if ev.get("type") == "done" and isinstance(ev.get("assistantMessage"), dict):
                return ev["assistantMessage"]
        return None

    if wait_for_result:
        return await _finalize_status()

    asyncio.create_task(_finalize_status())
    return None


class TriggerScheduler:
    """Lightweight non-blocking asyncio loop checking cron and script-based event triggers."""

    def __init__(self) -> None:
        self._task: asyncio.Task | None = None
        self._last_checked: dict[str, float] = {}
        self._last_cron_minute: dict[str, str] = {}
        self._in_flight: set[str] = set()
        self._bg_tasks: set[asyncio.Task] = set()

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        for t in list(self._bg_tasks):
            t.cancel()
        self._bg_tasks.clear()

    def _spawn(self, trigger_id: str, coro) -> None:
        self._in_flight.add(trigger_id)

        async def _wrapped() -> None:
            try:
                await coro
            except Exception as exc:
                logger.warning("Trigger %s execution failed: %s", trigger_id, exc)
            finally:
                self._in_flight.discard(trigger_id)

        task = asyncio.create_task(_wrapped())
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)

    async def _loop(self) -> None:
        while True:
            try:
                await self._tick()
            except Exception as exc:
                logger.warning("Scheduler tick error: %s", exc)
            await asyncio.sleep(15)

    async def _tick(self) -> None:
        now = time.time()

        async with async_session_factory() as db:
            profile = await db.get(UserProfileRow, 1)
            now_dt = now_in_tz(profile.timezone if profile else None)
            rows = (
                await db.execute(select(TriggerRuleRow).where(TriggerRuleRow.enabled.is_(True)))
            ).scalars().all()

        minute_key = now_dt.strftime("%Y-%m-%d %H:%M")

        for trg in rows:
            if trg.id in self._in_flight:
                continue
            if trg.type == "event" and trg.script_path:
                last = self._last_checked.get(trg.id, 0.0)
                if now - last < max(30, trg.interval_seconds):
                    continue
                self._last_checked[trg.id] = now

                async def _run_event(t_id: str, sp: str) -> None:
                    should_fire, payload = await execute_trigger_script(sp)
                    if should_fire:
                        await fire_trigger_for_bot(t_id, payload, wait_for_result=True)

                self._spawn(trg.id, _run_event(trg.id, trg.script_path))
            elif trg.type == "cron":
                if self._last_cron_minute.get(trg.id) == minute_key:
                    continue
                try:
                    if croniter.match(trg.schedule, now_dt):
                        self._last_cron_minute[trg.id] = minute_key
                        self._spawn(trg.id, fire_trigger_for_bot(trg.id, wait_for_result=True))
                except Exception:
                    continue


scheduler = TriggerScheduler()
