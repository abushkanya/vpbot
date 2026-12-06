"""Detached background bot runs shared by the chat endpoint, triggers, and bot-to-bot delegation.

Closing a tab or backgrounding the mobile PWA NEVER aborts generation; only an explicit
POST /api/bots/{bot_id}/stop cancels a run. Any number of SSE clients can attach to a run
(buffered events are replayed on re-attach).
"""

import asyncio
import json
import logging
import time
from typing import Any, AsyncIterator

from app.database import async_session_factory
from app.models import BotRow, MessageRow

logger = logging.getLogger("vpbot.runs")

_ACTIVE_RUNS: dict[str, dict[str, Any]] = {}
# chat_id -> number of fire-and-forget delegations whose replies have not been delivered yet
_PENDING_DELEGATIONS: dict[str, int] = {}
# chat_id -> list of active/recent delegated subagent runs for UI display
_SUBAGENT_RUNS: dict[str, list[dict[str, Any]]] = {}
_BG_TASKS: set[asyncio.Task] = set()


def get_run(bot_id: str) -> dict[str, Any] | None:
    run = _ACTIVE_RUNS.get(bot_id)
    if run and run.get("task") and run["task"].done():
        return None
    return run


def pending_delegations(chat_id: str) -> int:
    return _PENDING_DELEGATIONS.get(chat_id, 0)


def list_subagents(chat_id: str) -> list[dict[str, Any]]:
    """Return active and recent delegated subagent runs for `chat_id`."""
    now = time.time()
    items = _SUBAGENT_RUNS.get(chat_id, [])
    # Keep all running/waiting items, plus completed items from the last 10 minutes
    fresh = [
        it
        for it in items
        if it.get("status") != "done" or (now - float(it.get("_updated_at", 0))) < 600
    ]
    if fresh:
        _SUBAGENT_RUNS[chat_id] = fresh[-12:]
    else:
        _SUBAGENT_RUNS.pop(chat_id, None)
    return [
        {
            "id": it["id"],
            "name": it["name"],
            "model": it["model"],
            "task": it["task"],
            "status": it["status"],
        }
        for it in fresh[-8:]
    ]


def _keep(task: asyncio.Task) -> asyncio.Task:
    _BG_TASKS.add(task)
    task.add_done_callback(_BG_TASKS.discard)
    return task


def _goal_rewrite(text: str) -> str:
    if text.strip().lower().startswith("/goal"):
        goal_desc = text.strip()[5:].strip()
        if goal_desc:
            return (
                f"[SLASH COMMAND /goal] The user is setting a formal Goal for you: \"{goal_desc}\".\n"
                "1. Immediately call `bot_action(action='set_goal', title=..., criteria_csv=...)` with a clear title and concrete comma-separated acceptance criteria.\n"
                "2. Begin executing the goal thoroughly until all criteria are genuinely satisfied.\n"
                "3. Call `bot_action(action='evaluate_goal', content=...)` with your verified evidence before concluding."
            )
    return text


async def start_background_run(
    bot_id: str,
    user_text: str,
    *,
    model: str | None = None,
    reasoning_effort: str | None = None,
    wait_if_busy: bool = False,
) -> dict[str, Any]:
    """Start (or queue behind the current run when wait_if_busy) a detached bot turn and return its run record.

    The user/input MessageRow must already be persisted by the caller.
    """
    from app.services.agent import stream_bot_turn
    from app.services.room import stream_room_turn

    prev = _ACTIVE_RUNS.get(bot_id)
    if wait_if_busy:
        while prev and prev.get("task") and not prev["task"].done():
            try:
                await asyncio.shield(prev["task"])
            except BaseException:
                pass
            prev = _ACTIVE_RUNS.get(bot_id)
    else:
        _ACTIVE_RUNS.pop(bot_id, None)
        if prev and prev.get("task") and not prev["task"].done():
            prev["task"].cancel()
            try:
                await asyncio.wait_for(asyncio.shield(prev["task"]), timeout=2.0)
            except BaseException:
                pass

    queues: set[asyncio.Queue[dict[str, Any] | None]] = set()
    events: list[dict[str, Any]] = []
    run: dict[str, Any] = {"queues": queues, "events": events, "result": None, "error": None}

    def _record_event(ev: dict[str, Any]) -> None:
        et = ev.get("type")
        if et in ("token", "reasoning") and events and events[-1].get("type") == et:
            events[-1] = {**events[-1], "delta": str(events[-1].get("delta", "")) + str(ev.get("delta", ""))}
        else:
            events.append(ev)

    def _broadcast(ev: dict[str, Any] | None) -> None:
        if ev is not None:
            _record_event(ev)
            if ev.get("type") == "done" and isinstance(ev.get("assistantMessage"), dict):
                run["result"] = ev["assistantMessage"].get("content")
            elif ev.get("type") == "error":
                run["error"] = ev.get("message")
        for q in list(queues):
            try:
                q.put_nowait(ev)
            except Exception:
                pass

    async def _runner() -> None:
        try:
            async with async_session_factory() as db:
                bot = await db.get(BotRow, bot_id)
                if not bot:
                    _broadcast({"type": "error", "message": "Bot not found"})
                    return
                effort = reasoning_effort or bot.reasoning_effort or None
                if bot.status != "working":
                    bot.status = "working"
                    await db.commit()
                try:
                    if bot.kind == "group":
                        async for payload in stream_room_turn(db, bot, user_text=user_text, reasoning_effort=effort):
                            _broadcast(payload)
                    else:
                        async for payload in stream_bot_turn(
                            db,
                            bot,
                            user_text=_goal_rewrite(user_text),
                            model_override=model,
                            reasoning_effort=effort,
                        ):
                            _broadcast(payload)
                except asyncio.CancelledError:
                    bot.status = "idle"
                    await db.commit()
                    raise
                except Exception as exc:
                    bot.status = "error"
                    await db.commit()
                    err_text = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
                    _broadcast({"type": "error", "message": err_text})
        finally:
            _broadcast(None)
            cur = _ACTIVE_RUNS.get(bot_id)
            if cur is run:
                _ACTIVE_RUNS.pop(bot_id, None)

    run["task"] = _keep(asyncio.create_task(_runner()))
    _ACTIVE_RUNS[bot_id] = run
    return run


def subscribe(run: dict[str, Any], replay: bool = True) -> AsyncIterator[str]:
    """SSE generator attached to a run (optionally replaying buffered events). Detaching never stops the run."""
    q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
    snapshot = list(run["events"]) if replay else []
    run["queues"].add(q)

    async def gen():
        try:
            for ev in snapshot:
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    # Keepalive comment prevents Cloudflare/nginx idle timeouts during long tool calls
                    yield ": ping\n\n"
                    continue
                if ev is None:
                    break
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
        finally:
            run["queues"].discard(q)

    return gen()


async def stop_run(bot_id: str) -> bool:
    run = _ACTIVE_RUNS.pop(bot_id, None)
    if not run:
        return False
    for q in list(run.get("queues") or ()):
        try:
            q.put_nowait(None)
        except Exception:
            pass
    task = run.get("task")
    if task and not task.done():
        task.cancel()
        return True
    return False


async def _mark_working(bot_id: str) -> None:
    async with async_session_factory() as db:
        b = await db.get(BotRow, bot_id)
        if b and b.status != "working":
            b.status = "working"
            await db.commit()


async def run_delegated_task(
    *,
    from_bot_id: str,
    from_bot_name: str,
    reply_chat_id: str,
    target_id: str,
    task: str,
    wait: bool,
    wake_on_reply: bool,
) -> str:
    """Hand a task to another bot.

    - wait=False (default): fire-and-forget. Target runs in the background; its reply is posted
      into `reply_chat_id`. When `wake_on_reply=True`, `reply_chat_id` gets a fresh turn to react.
      When `wake_on_reply=False`, the reply is simply posted without triggering a new turn.
    - wait=True: blocks until the target finishes and returns its reply in the tool result.
    """
    async with async_session_factory() as db:
        target = await db.get(BotRow, target_id)
        if not target:
            return f"Bot '{target_id}' not found."
        target_name = target.name
        target_model = target.model
        db.add(
            MessageRow(
                id=f"u-del-{int(time.time() * 1000)}",
                bot_id=target.id,
                sender_role="user",
                sender_name=from_bot_name,
                content=f"[От {from_bot_name}] {task}",
            )
        )
        target.status = "working"
        await db.commit()

    sub_entry: dict[str, Any] = {
        "id": f"sub-{int(time.time() * 1000)}-{target_id}",
        "name": target_name,
        "model": target_model,
        "task": " ".join(task.split())[:120],
        "status": "running",
        "_updated_at": time.time(),
    }
    _SUBAGENT_RUNS.setdefault(reply_chat_id, []).append(sub_entry)

    async def _execute() -> tuple[str, bool]:
        run = await start_background_run(
            target_id,
            f"[Передано от {from_bot_name}] {task}",
            wait_if_busy=True,
        )
        try:
            await asyncio.shield(run["task"])
        except BaseException:
            pass
        finally:
            sub_entry["status"] = "done"
            sub_entry["_updated_at"] = time.time()
        if run.get("result"):
            return str(run["result"]), True
        return f"(ошибка: {run.get('error') or 'бот не ответил'})", False

    if wait:
        reply, ok = await _execute()
        return f"[{target_name} ответил]:\n{reply}" if ok else f"Delegation to '{target_name}' failed: {reply}"

    _PENDING_DELEGATIONS[reply_chat_id] = _PENDING_DELEGATIONS.get(reply_chat_id, 0) + 1

    async def _watch() -> None:
        try:
            reply, ok = await _execute()
            content = f"[Ответ от {target_name}] {reply}" if ok else f"[{target_name}: задача не выполнена] {reply}"
            async with async_session_factory() as db:
                db.add(
                    MessageRow(
                        id=f"u-dlr-{int(time.time() * 1000)}",
                        bot_id=reply_chat_id,
                        sender_role="user",
                        sender_name=target_name,
                        content=content,
                        meta_json=json.dumps(
                            {
                                "kind": "delegation_reply",
                                "fromBotId": target_id,
                                "fromBotName": target_name,
                                "wake": wake_on_reply,
                            },
                            ensure_ascii=False,
                        ),
                    )
                )
                await db.commit()
            if wake_on_reply:
                await _mark_working(reply_chat_id)
                await start_background_run(reply_chat_id, content, wait_if_busy=True)
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning("Delegation %s -> %s failed: %s", from_bot_id, target_id, exc)
        finally:
            left = _PENDING_DELEGATIONS.get(reply_chat_id, 1) - 1
            if left > 0:
                _PENDING_DELEGATIONS[reply_chat_id] = left
            else:
                _PENDING_DELEGATIONS.pop(reply_chat_id, None)

    _keep(asyncio.create_task(_watch()))
    return (
        f"Задача передана боту «{target_name}» в фоне. "
        + (
            "Когда он ответит, его ответ придёт в этот чат и ты получишь новый ход, чтобы на него отреагировать. "
            if wake_on_reply
            else "Его ответ придёт в этот чат отдельным сообщением (без твоего нового хода). "
        )
        + "НЕ жди и не опрашивай — коротко сообщи пользователю, что задача передана, и завершай ход."
    )
