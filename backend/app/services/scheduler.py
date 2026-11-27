"""Background scheduler for cron triggers and script-based event triggers."""

import asyncio
import logging
import platform
import sys
import time
from datetime import datetime
from pathlib import Path

from croniter import croniter
from sqlalchemy import select

from app.database import async_session_factory
from app.models import BotRow, MessageRow, TriggerRuleRow
from app.services.agent import run_bot_turn

logger = logging.getLogger("vpbot.scheduler")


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


async def fire_trigger_for_bot(trigger_id: str, payload: str = "") -> dict | None:
    """Wake the target bot with the trigger's prompt and optional script/webhook payload."""
    async with async_session_factory() as db:
        trg = await db.get(TriggerRuleRow, trigger_id)
        if not trg:
            return None
        bot = await db.get(BotRow, trg.bot_id)
        if not bot:
            return None

        now_label = datetime.now().strftime("%H:%M")
        trg.last_run = f"Сегодня, {now_label}"
        trg.last_status = "ok"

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
        await db.commit()

        full_prompt = trg.prompt if not payload else f"{trg.prompt}\n\nTrigger payload:\n{payload}"
        return await run_bot_turn(db, bot, full_prompt)


class TriggerScheduler:
    """Lightweight asyncio loop checking cron and script-based event triggers."""

    def __init__(self) -> None:
        self._task: asyncio.Task | None = None
        self._last_checked: dict[str, float] = {}
        self._last_cron_minute: dict[str, str] = {}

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

    async def _loop(self) -> None:
        while True:
            try:
                await self._tick()
            except Exception as exc:
                logger.warning("Scheduler tick error: %s", exc)
            await asyncio.sleep(15)

    async def _tick(self) -> None:
        now = time.time()
        now_dt = datetime.now()
        minute_key = now_dt.strftime("%Y-%m-%d %H:%M")

        async with async_session_factory() as db:
            rows = (
                await db.execute(select(TriggerRuleRow).where(TriggerRuleRow.enabled.is_(True)))
            ).scalars().all()

        for trg in rows:
            if trg.type == "event" and trg.script_path:
                last = self._last_checked.get(trg.id, 0.0)
                if now - last < max(30, trg.interval_seconds):
                    continue
                self._last_checked[trg.id] = now
                should_fire, payload = await execute_trigger_script(trg.script_path)
                if should_fire:
                    await fire_trigger_for_bot(trg.id, payload)
            elif trg.type == "cron":
                if self._last_cron_minute.get(trg.id) == minute_key:
                    continue
                try:
                    if croniter.match(trg.schedule, now_dt):
                        self._last_cron_minute[trg.id] = minute_key
                        await fire_trigger_for_bot(trg.id)
                except Exception:
                    continue


scheduler = TriggerScheduler()
