"""Bot CRUD, memory files, access controls, and live LangChain chat routes."""

import asyncio
import base64
import json
import mimetypes
import re
import time
from pathlib import Path
from typing import Any
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import async_session_factory, get_db
from app.models import BotRow, MessageRow, ProviderRow, ServerHostRow, VaultSecretRow
from app.routers.workspace import serialize_bot
from app.schemas import BotCreateIn, BotPatchIn, ChatSendIn, MemoryFileSaveIn
from app.services.agent import _append_audit_log, _run_local_command, run_bot_turn, stream_bot_turn
from app.services.compaction import compact_bot_history
from app.services.room import serialize_room_members, stream_room_turn
from app.services.ssh_manager import run_ssh_command
from app.services.vault import vault_crypto
from app.services.workspace import (
    bot_workspace_dir,
    delete_bot_file,
    list_bot_files,
    write_bot_file,
)

router = APIRouter(prefix="/api/bots", tags=["bots"])

# Active detached background bot runs so closing a tab or backgrounding mobile PWA
# NEVER aborts generation; only explicit POST /api/bots/{bot_id}/stop cancels a run.
_ACTIVE_RUNS: dict[str, dict[str, Any]] = {}


@router.post("")
async def create_bot(body: BotCreateIn, db: AsyncSession = Depends(get_db)) -> dict:
    bid = f"{'grp' if body.kind == 'group' else 'bot'}-{int(time.time() * 1000)}"
    initials = "".join(w[0].upper() for w in body.name.strip().split()[:2]) or "B"
    ws_dir = bot_workspace_dir(bid)
    write_bot_file(bid, "SOUL.md", f"# {body.name.strip()}\n\nRole: {body.role.strip()}\n")
    write_bot_file(bid, "RULES.md", "# Bot Rules\n\n- Follow global RULES.md.\n")
    write_bot_file(bid, "MEMORY.md", "# Long-Term Memory\n\n")

    members_json: str | None = None
    room_responder_json: str | None = None
    effective_model = body.model
    bot_map: dict[str, BotRow] | None = None
    summary_status = "Готов к задачам"
    welcome_text = f"Бот «{body.name.strip()}» создан ({body.model})."

    if body.kind == "group":
        all_single = (await db.execute(select(BotRow).where(BotRow.kind == "single"))).scalars().all()
        bot_map = {b.id: b for b in all_single}
        wanted_ids = body.memberIds or []
        selected_members = [bot_map[mid] for mid in wanted_ids if mid in bot_map]
        if not selected_members and all_single:
            selected_members = [all_single[0]]
        members_json = json.dumps(serialize_room_members(selected_members), ensure_ascii=False)
        if body.defaultResponder:
            room_responder_json = json.dumps(body.defaultResponder, ensure_ascii=False)
        elif selected_members:
            room_responder_json = json.dumps({"kind": "member", "botId": selected_members[0].id}, ensure_ascii=False)
        else:
            room_responder_json = json.dumps({"kind": "everyone"}, ensure_ascii=False)
        if not effective_model or effective_model == "multi-model":
            effective_model = selected_members[0].model if selected_members else "deepseek-chat"
        names_str = ", ".join(m.name for m in selected_members) if selected_members else "нет участников"
        summary_status = f"Комната · {len(selected_members)} участн."
        welcome_text = f"Комната «{body.name.strip()}» создана. Участники: {names_str}."

    row = BotRow(
        id=bid,
        name=body.name.strip(),
        kind=body.kind,
        avatar_text=initials,
        avatar_shape=body.avatarShape,
        avatar_color=body.avatarColor,
        role=body.role.strip() or ("Мультиагентная комната" if body.kind == "group" else "Personal AI Agent"),
        summary_status=summary_status,
        model=effective_model,
        provider_id="",
        status="idle",
        workspace_dir=str(ws_dir),
        members_json=members_json,
        room_bulletin=(body.roomBulletin or "").strip(),
        room_responder_json=room_responder_json,
        room_max_hops=max(0, min(5, body.roomMaxHops)) if body.roomMaxHops is not None else 3,
        server_ids_json=json.dumps(["srv-local"]),
        mcp_ids_json="[]",
        vault_ids_json="[]",
    )
    db.add(row)
    welcome = MessageRow(
        id=f"init-{int(time.time() * 1000)}",
        bot_id=bid,
        sender_role="system",
        sender_name="vpbot",
        content=welcome_text,
    )
    db.add(welcome)
    await db.commit()

    prov = await db.get(ProviderRow, row.provider_id)
    return serialize_bot(row, [welcome], prov.name if prov else "Default", bot_map=bot_map)


@router.patch("/{bot_id}")
async def patch_bot(
    bot_id: str,
    body: BotPatchIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(BotRow, bot_id)
    if not row:
        raise HTTPException(404, "Bot not found")

    if body.name is not None:
        row.name = body.name
    if body.role is not None:
        row.role = body.role
    if body.model is not None:
        row.model = body.model
    if body.pinned is not None:
        row.pinned = body.pinned
    if body.isOrchestrator is not None:
        row.is_orchestrator = body.isOrchestrator
    if body.avatarShape is not None:
        row.avatar_shape = body.avatarShape
    if body.avatarColor is not None:
        row.avatar_color = body.avatarColor
    if body.workspaceDir is not None:
        row.workspace_dir = body.workspaceDir
    if body.memoryLimitKb is not None:
        row.memory_limit_kb = body.memoryLimitKb
    if body.status is not None:
        row.status = body.status
    if body.goal is not None:
        row.goal_json = json.dumps(body.goal, ensure_ascii=False)
    if body.browserEngine is not None:
        row.browser_engine = body.browserEngine
    if body.roomBulletin is not None:
        row.room_bulletin = body.roomBulletin
    if body.defaultResponder is not None:
        row.room_responder_json = json.dumps(body.defaultResponder, ensure_ascii=False)
    if body.roomMaxHops is not None:
        row.room_max_hops = max(0, min(5, int(body.roomMaxHops)))
    if body.memberIds is not None and row.kind == "group":
        all_single = (await db.execute(select(BotRow).where(BotRow.kind == "single"))).scalars().all()
        by_id = {b.id: b for b in all_single}
        selected = [by_id[mid] for mid in body.memberIds if mid in by_id]
        row.members_json = json.dumps(serialize_room_members(selected), ensure_ascii=False)
        if selected and (not row.model or row.model == "multi-model"):
            row.model = selected[0].model

    await db.commit()
    return {"ok": True}


@router.delete("/{bot_id}")
async def delete_bot(bot_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(BotRow, bot_id)
    if not row:
        raise HTTPException(404, "Bot not found")
    await db.delete(row)
    await db.commit()
    return {"ok": True}


@router.put("/{bot_id}/files/{filename}")
async def save_bot_file(
    bot_id: str,
    filename: str,
    body: MemoryFileSaveIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(BotRow, bot_id)
    if not row:
        raise HTTPException(404, "Bot not found")
    write_bot_file(bot_id, filename, body.content)
    return {"files": list_bot_files(bot_id)}


@router.delete("/{bot_id}/files/{filename}")
async def remove_bot_file(
    bot_id: str,
    filename: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(BotRow, bot_id)
    if not row:
        raise HTTPException(404, "Bot not found")
    delete_bot_file(bot_id, filename)
    return {"files": list_bot_files(bot_id)}


@router.post("/{bot_id}/access/{kind}/{target_id}/toggle")
async def toggle_bot_access(
    bot_id: str,
    kind: str,
    target_id: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(BotRow, bot_id)
    if not row:
        raise HTTPException(404, "Bot not found")

    field_map = {
        "server": "server_ids_json",
        "mcp": "mcp_ids_json",
        "vault": "vault_ids_json",
    }
    col = field_map.get(kind)
    if not col:
        raise HTTPException(400, "Invalid access kind")

    items: list[str] = json.loads(getattr(row, col) or "[]")
    if target_id in items:
        items = [x for x in items if x != target_id]
    else:
        items.append(target_id)
    setattr(row, col, json.dumps(items))
    await db.commit()
    return {"items": items}


@router.post("/{bot_id}/messages")
async def send_message(
    bot_id: str,
    body: ChatSendIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Persist user message, invoke live LangChain/LangGraph agent, return assistant reply."""
    bot = await db.get(BotRow, bot_id)
    if not bot:
        raise HTTPException(404, "Bot not found")

    user_msg = MessageRow(
        id=f"u-{int(time.time() * 1000)}",
        bot_id=bot.id,
        sender_role="user",
        sender_name="Ты",
        content=body.content,
        is_voice=body.isVoice,
    )
    db.add(user_msg)
    bot.status = "working"
    await db.commit()

    try:
        reply = await run_bot_turn(
            db,
            bot,
            user_text=body.content,
            model_override=body.model,
        )
        return {
            "userMessage": {
                "id": user_msg.id,
                "senderRole": "user",
                "senderName": "Ты",
                "timestamp": user_msg.created_at.strftime("%H:%M") if user_msg.created_at else "",
                "content": user_msg.content,
                "isVoice": user_msg.is_voice,
            },
            "assistantMessage": reply,
            "summaryStatus": bot.summary_status,
            "memoryFiles": list_bot_files(bot.id),
        }
    except Exception as exc:
        bot.status = "error"
        await db.commit()
        raise HTTPException(500, f"Agent execution failed: {exc}") from exc


@router.post("/{bot_id}/compact")
async def compact_bot(bot_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    """Manually trigger structured context compaction (/compact)."""
    bot = await db.get(BotRow, bot_id)
    if not bot:
        raise HTTPException(404, "Bot not found")
    return await compact_bot_history(db, bot)


@router.post("/{bot_id}/messages/stream")
async def send_message_stream(
    bot_id: str,
    body: ChatSendIn,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Persist user message and stream assistant tokens, reasoning, and tool calls over SSE."""
    bot = await db.get(BotRow, bot_id)
    if not bot:
        raise HTTPException(404, "Bot not found")

    # Handle /compact slash command directly
    if body.content.strip().lower() == "/compact":
        async def compact_gen():
            async with async_session_factory() as stream_db:
                stream_bot = await stream_db.get(BotRow, bot_id)
                if not stream_bot:
                    return
                res = await compact_bot_history(stream_db, stream_bot, model_override=body.model)
                cp_msg = res.get("checkpointMessage") or {
                    "id": f"cmp-{int(time.time() * 1000)}",
                    "senderRole": "system",
                    "senderName": "Compaction",
                    "timestamp": "",
                    "content": res.get("reason", "Компакция не требуется."),
                }
                yield f"data: {json.dumps({'type': 'done', 'assistantMessage': cp_msg, 'summaryStatus': stream_bot.summary_status, 'memoryFiles': list_bot_files(stream_bot.id)}, ensure_ascii=False)}\n\n"

        return StreamingResponse(compact_gen(), media_type="text/event-stream")

    user_msg = MessageRow(
        id=f"u-{int(time.time() * 1000)}",
        bot_id=bot.id,
        sender_role="user",
        sender_name="Ты",
        content=body.content,
        is_voice=body.isVoice,
    )
    db.add(user_msg)
    bot.status = "working"
    await db.commit()

    # Cleanly stop any previous active run for this bot before starting a new one
    prev = _ACTIVE_RUNS.pop(bot_id, None)
    if prev and prev.get("task") and not prev["task"].done():
        prev["task"].cancel()
        try:
            await asyncio.wait_for(asyncio.shield(prev["task"]), timeout=2.0)
        except (asyncio.CancelledError, asyncio.TimeoutError, Exception):
            pass

    queues: set[asyncio.Queue[dict[str, Any] | None]] = set()
    events: list[dict[str, Any]] = []
    client_q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
    queues.add(client_q)

    def _record_event(ev: dict[str, Any]) -> None:
        et = ev.get("type")
        # Coalesce consecutive token/reasoning deltas so replay buffer stays compact
        if et in ("token", "reasoning") and events and events[-1].get("type") == et:
            events[-1] = {**events[-1], "delta": str(events[-1].get("delta", "")) + str(ev.get("delta", ""))}
        else:
            events.append(ev)

    def _broadcast(ev: dict[str, Any] | None) -> None:
        if ev is not None:
            _record_event(ev)
        for q in list(queues):
            try:
                q.put_nowait(ev)
            except Exception:
                pass

    async def _background_runner() -> None:
        try:
            async with async_session_factory() as stream_db:
                stream_bot = await stream_db.get(BotRow, bot_id)
                if not stream_bot:
                    _broadcast({"type": "error", "message": "Bot not found"})
                    return
                try:
                    if stream_bot.kind == "group":
                        async for payload in stream_room_turn(
                            stream_db,
                            stream_bot,
                            user_text=body.content,
                            reasoning_effort=body.reasoningEffort,
                        ):
                            _broadcast(payload)
                    else:
                        effective_text = body.content
                        if effective_text.strip().lower().startswith("/goal"):
                            goal_desc = effective_text.strip()[5:].strip()
                            if goal_desc:
                                effective_text = (
                                    f"[SLASH COMMAND /goal] The user is setting a formal Goal for you: \"{goal_desc}\".\n"
                                    "1. Immediately call `set_bot_goal` with a clear title and concrete comma-separated acceptance criteria.\n"
                                    "2. Begin executing the goal thoroughly until all criteria are genuinely satisfied.\n"
                                    "3. Call `evaluate_goal_with_judge` with your verified evidence before concluding."
                                )
                        async for payload in stream_bot_turn(
                            stream_db,
                            stream_bot,
                            user_text=effective_text,
                            model_override=body.model,
                            reasoning_effort=body.reasoningEffort,
                        ):
                            _broadcast(payload)
                except asyncio.CancelledError:
                    stream_bot.status = "idle"
                    await stream_db.commit()
                    raise
                except Exception as exc:
                    stream_bot.status = "error"
                    await stream_db.commit()
                    err_text = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
                    _broadcast({"type": "error", "message": err_text})
        finally:
            _broadcast(None)
            cur = _ACTIVE_RUNS.get(bot_id)
            if cur and cur.get("queues") is queues:
                _ACTIVE_RUNS.pop(bot_id, None)

    task = asyncio.create_task(_background_runner())
    _ACTIVE_RUNS[bot_id] = {"task": task, "queues": queues, "events": events}

    async def event_gen():
        try:
            while True:
                try:
                    ev = await asyncio.wait_for(client_q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    # Keepalive comment prevents Cloudflare/nginx idle timeouts during long tool calls
                    yield ": ping\n\n"
                    continue
                if ev is None:
                    break
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
        finally:
            # Detach this HTTP client ONLY; background task keeps running until completion or /stop
            queues.discard(client_q)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/{bot_id}/stream")
async def attach_bot_stream(bot_id: str) -> StreamingResponse:
    """Re-attach to an in-progress background bot run: replays buffered thinking/tools/tokens then streams live."""
    run = _ACTIVE_RUNS.get(bot_id)
    if not run or (run.get("task") and run["task"].done()):
        async def idle_gen():
            yield f"data: {json.dumps({'type': 'idle'})}\n\n"

        return StreamingResponse(
            idle_gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    sub_q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
    # Snapshot buffered events synchronously before subscribing to live queue (single-threaded asyncio loop)
    snapshot = list(run["events"])
    run["queues"].add(sub_q)

    async def reattach_gen():
        try:
            for ev in snapshot:
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
            while True:
                try:
                    ev = await asyncio.wait_for(sub_q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                if ev is None:
                    break
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
        finally:
            run["queues"].discard(sub_q)

    return StreamingResponse(
        reattach_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/{bot_id}/stop")
async def stop_bot_run(bot_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    """Explicitly cancel an active background generation for this bot immediately."""
    run = _ACTIVE_RUNS.pop(bot_id, None)
    bot = await db.get(BotRow, bot_id)
    if bot and bot.status == "working":
        bot.status = "idle"
        await db.commit()
    cancelled = False
    if run:
        # Close all attached SSE subscribers immediately
        for q in list(run.get("queues") or ()):
            try:
                q.put_nowait(None)
            except Exception:
                pass
        task = run.get("task")
        if task and not task.done():
            task.cancel()
            cancelled = True
    return {"ok": True, "cancelled": cancelled}


class ApprovalDecisionIn(BaseModel):
    decision: str  # approved | rejected
    editedCommand: str | None = None


class SecretSubmitIn(BaseModel):
    values: dict[str, str] = {}
    saveToVault: bool = True
    cancelled: bool = False


@router.post("/{bot_id}/messages/{message_id}/approval")
async def resolve_approval(
    bot_id: str,
    message_id: str,
    body: ApprovalDecisionIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Execute or reject a Guard HITL approval card directly from the chat UI."""
    bot = await db.get(BotRow, bot_id)
    msg = await db.get(MessageRow, message_id)
    if not bot or not msg or msg.bot_id != bot_id or not msg.approval_json:
        raise HTTPException(404, "Approval message not found")

    apr = json.loads(msg.approval_json)
    cmd = (body.editedCommand or apr.get("command") or "").strip()
    apr["command"] = cmd
    apr["status"] = "approved" if body.decision == "approved" else "rejected"
    msg.approval_json = json.dumps(apr, ensure_ascii=False)
    bot.status = "idle"

    result_msg_dict = None
    if apr["status"] == "approved" and cmd:
        host_name = str(apr.get("host") or "local")
        allowed_ids = set(json.loads(bot.server_ids_json or "[]"))
        all_servers = (await db.execute(select(ServerHostRow))).scalars().all()
        target = next(
            (
                s for s in all_servers
                if s.id in allowed_ids and (
                    (s.is_local and host_name in ("local", "vpbot-host", s.name))
                    or host_name.lower() in s.name.lower()
                    or host_name == s.host
                )
            ),
            next((s for s in all_servers if s.id in allowed_ids and s.is_local), None),
        )
        t0 = time.perf_counter()
        if not target or target.is_local:
            code, output = await _run_local_command(cmd, cwd=bot.workspace_dir)
        else:
            code, output = await run_ssh_command(target, cmd)
        dur = int((time.perf_counter() - t0) * 1000)
        res_text = f"Одобренная команда выполнена (`exit {code}`):\n```\n$ {cmd}\n{output or '(no output)'}\n```"
        _append_audit_log(
            bot,
            message_id,
            {
                "id": f"apr-exec-{int(time.time() * 1000)}",
                "tool": "hitl.approved_run",
                "category": "ssh",
                "input": cmd[:400],
                "output": (output or "")[:800],
                "durationMs": dur,
                "status": "done" if code == 0 else "error",
            },
        )
        out_row = MessageRow(
            id=f"b-{int(time.time() * 1000)}",
            bot_id=bot.id,
            sender_role="bot",
            sender_name=bot.name,
            sender_badge=bot.model,
            content=res_text,
        )
        db.add(out_row)
        await db.commit()
        result_msg_dict = {
            "id": out_row.id,
            "senderRole": "bot",
            "senderName": out_row.sender_name,
            "senderBadge": out_row.sender_badge,
            "timestamp": out_row.created_at.strftime("%H:%M") if out_row.created_at else "",
            "content": out_row.content,
        }
    else:
        await db.commit()

    return {"approval": apr, "resultMessage": result_msg_dict}


@router.post("/{bot_id}/messages/{message_id}/secret")
async def submit_secret_prompt(
    bot_id: str,
    message_id: str,
    body: SecretSubmitIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Encrypt user-entered credentials from an inline chat prompt straight into Vault (never exposed to LLM)."""
    bot = await db.get(BotRow, bot_id)
    msg = await db.get(MessageRow, message_id)
    if not bot or not msg or msg.bot_id != bot_id or not msg.secret_request_json:
        raise HTTPException(404, "Secret request message not found")

    sec_req = json.loads(msg.secret_request_json)
    if body.cancelled:
        sec_req["status"] = "cancelled"
        msg.secret_request_json = json.dumps(sec_req, ensure_ascii=False)
        bot.status = "idle"
        await db.commit()
        return {"secretRequest": sec_req, "saved": False}

    ref = str(sec_req.get("ref") or f"vault.secret_{int(time.time())}").strip()
    domain_val = sec_req.get("targetDomain") or sec_req.get("domain")
    domains = [domain_val] if domain_val else []
    fields = list(body.values.keys())
    vault_row = (
        await db.execute(select(VaultSecretRow).where(VaultSecretRow.ref == ref))
    ).scalar_one_or_none()

    if body.saveToVault and body.values:
        if vault_row:
            vault_row.payload_enc = vault_crypto.encrypt_dict(body.values)
            vault_row.fields_json = json.dumps(fields)
            if domains:
                vault_row.domains_json = json.dumps(domains)
        else:
            vault_row = VaultSecretRow(
                id=f"sec-{int(time.time() * 1000)}",
                ref=ref,
                kind="login" if len(fields) > 1 else "api_key",
                domains_json=json.dumps(domains),
                fields_json=json.dumps(fields),
                payload_enc=vault_crypto.encrypt_dict(body.values),
            )
            db.add(vault_row)
            await db.flush()

        # Automatically grant this bot access to the secret it requested
        cur_v = json.loads(bot.vault_ids_json or "[]")
        if vault_row.id not in cur_v:
            cur_v.append(vault_row.id)
            bot.vault_ids_json = json.dumps(cur_v)

    sec_req["status"] = "submitted"
    msg.secret_request_json = json.dumps(sec_req, ensure_ascii=False)
    bot.status = "idle"
    await db.commit()
    return {"secretRequest": sec_req, "saved": True, "ref": ref}


class UploadFileIn(BaseModel):
    filename: str
    mimeType: str = "application/octet-stream"
    dataBase64: str


@router.post("/{bot_id}/uploads")
async def upload_bot_file(
    bot_id: str,
    body: UploadFileIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Save an uploaded image or file into the bot's workspace uploads directory."""
    bot = await db.get(BotRow, bot_id)
    if not bot:
        raise HTTPException(404, "Bot not found")

    raw_b64 = body.dataBase64
    if "," in raw_b64 and raw_b64.startswith("data:"):
        raw_b64 = raw_b64.split(",", 1)[1]
    try:
        raw_bytes = base64.b64decode(raw_b64)
    except Exception:
        raise HTTPException(400, "Invalid base64 payload")
    if len(raw_bytes) > 15 * 1024 * 1024:
        raise HTTPException(413, "File exceeds 15MB limit")

    safe_orig = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(body.filename or "image.png").name)
    if not safe_orig:
        safe_orig = "image.png"
    stored_name = f"{int(time.time() * 1000)}_{safe_orig}"
    uploads_dir = bot_workspace_dir(bot_id) / "uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)
    dest = uploads_dir / stored_name
    dest.write_bytes(raw_bytes)

    is_image = body.mimeType.startswith("image/") or dest.suffix.lower() in (
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp",
    )
    return {
        "url": f"/api/bots/{bot_id}/uploads/{stored_name}",
        "path": str(dest),
        "filename": safe_orig,
        "mimeType": body.mimeType,
        "isImage": is_image,
    }


@router.get("/{bot_id}/uploads/{filename}")
async def get_bot_upload(bot_id: str, filename: str) -> FileResponse:
    """Serve an uploaded image or attachment from the bot's workspace."""
    safe_name = Path(filename).name
    target = bot_workspace_dir(bot_id) / "uploads" / safe_name
    if not target.exists() or not target.is_file():
        raise HTTPException(404, "Upload not found")
    media_type = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
    return FileResponse(target, media_type=media_type)
