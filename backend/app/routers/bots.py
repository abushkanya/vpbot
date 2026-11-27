"""Bot CRUD, memory files, access controls, and live LangChain chat routes."""

import json
import time
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import async_session_factory, get_db
from app.models import BotRow, MessageRow, ProviderRow
from app.routers.workspace import serialize_bot
from app.schemas import BotCreateIn, BotPatchIn, ChatSendIn, MemoryFileSaveIn
from app.services.agent import run_bot_turn, stream_bot_turn
from app.services.compaction import compact_bot_history
from app.services.workspace import (
    bot_workspace_dir,
    delete_bot_file,
    list_bot_files,
    write_bot_file,
)

router = APIRouter(prefix="/api/bots", tags=["bots"])


@router.post("")
async def create_bot(body: BotCreateIn, db: AsyncSession = Depends(get_db)) -> dict:
    bid = f"{'grp' if body.kind == 'group' else 'bot'}-{int(time.time() * 1000)}"
    initials = "".join(w[0].upper() for w in body.name.strip().split()[:2]) or "B"
    ws_dir = bot_workspace_dir(bid)
    write_bot_file(bid, "SOUL.md", f"# {body.name.strip()}\n\nRole: {body.role.strip()}\n")
    write_bot_file(bid, "RULES.md", "# Bot Rules\n\n- Follow global RULES.md.\n")
    write_bot_file(bid, "MEMORY.md", "# Long-Term Memory\n\n")

    row = BotRow(
        id=bid,
        name=body.name.strip(),
        kind=body.kind,
        avatar_text=initials,
        avatar_shape=body.avatarShape,
        avatar_color=body.avatarColor,
        role=body.role.strip() or "Personal AI Agent",
        summary_status="Готов к задачам",
        model=body.model,
        provider_id="prov-env-default",
        status="idle",
        workspace_dir=str(ws_dir),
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
        content=f"Бот «{row.name}» создан ({row.model}).",
    )
    db.add(welcome)
    await db.commit()

    prov = await db.get(ProviderRow, row.provider_id)
    return serialize_bot(row, [welcome], prov.name if prov else "Default")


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

    async def event_gen():
        async with async_session_factory() as stream_db:
            stream_bot = await stream_db.get(BotRow, bot_id)
            if not stream_bot:
                yield f"data: {json.dumps({'type': 'error', 'message': 'Bot not found'}, ensure_ascii=False)}\n\n"
                return
            try:
                async for payload in stream_bot_turn(
                    stream_db,
                    stream_bot,
                    user_text=body.content,
                    model_override=body.model,
                ):
                    yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
            except Exception as exc:
                stream_bot.status = "error"
                await stream_db.commit()
                err_text = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
                yield f"data: {json.dumps({'type': 'error', 'message': err_text}, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
