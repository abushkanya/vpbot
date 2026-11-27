"""Structured context compaction engine (Codex / Gemini style).

Preserves the recent verbatim tail while compressing older turns into a
high-signal structured checkpoint (goals, decisions, exact file paths,
completed work, open tasks, and resolved errors).
"""

import time
from langchain_core.messages import HumanMessage, SystemMessage
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BotRow, MessageRow
from app.services.llm import build_chat_model

KEEP_TAIL_MESSAGES = 6
COMPACTION_MARKER = "[COMPACTION_CHECKPOINT]"

COMPACTION_SYSTEM_PROMPT = """You are a context compaction engine for an autonomous AI agent OS (vpbot).
Compress the conversation history below into a dense, lossless operational checkpoint so the agent can continue seamlessly without losing any critical state.

Rules:
1. NEVER drop exact file paths, hostnames, ports, URLs, command outputs, model names, or user constraints.
2. Preserve all explicit user decisions and preferences.
3. Clearly separate what is DONE vs what is STILL OPEN.
4. Keep it concise, factual, and structured using these exact Markdown sections:

## Goal & Decisions
## Files, Hosts & Tools Touched
## Completed Work
## Open Tasks & Next Steps
## Key Facts & Resolved Errors
"""


def estimate_tokens(text: str) -> int:
    """Fast heuristic token estimator (~3.6 chars per token for mixed EN/RU/code)."""
    return max(1, int(len(text) / 3.6))


async def load_active_context_messages(
    db: AsyncSession,
    bot_id: str,
    max_recent: int = 80,
) -> tuple[str | None, list[MessageRow], int]:
    """Return (latest_checkpoint_text, messages_after_checkpoint, estimated_tokens)."""
    rows = (
        await db.execute(
            select(MessageRow)
            .where(MessageRow.bot_id == bot_id)
            .order_by(MessageRow.created_at.asc())
        )
    ).scalars().all()

    last_cp_idx = -1
    for i, r in enumerate(rows):
        if r.sender_role == "system" and r.content.startswith(COMPACTION_MARKER):
            last_cp_idx = i

    checkpoint_text: str | None = None
    active_rows = rows
    if last_cp_idx >= 0:
        checkpoint_text = rows[last_cp_idx].content[len(COMPACTION_MARKER) :].strip()
        active_rows = rows[last_cp_idx + 1 :]

    if len(active_rows) > max_recent:
        active_rows = active_rows[-max_recent:]

    total_chars = len(checkpoint_text or "") + sum(len(r.content or "") for r in active_rows)
    return checkpoint_text, active_rows, estimate_tokens("x" * total_chars)


async def compact_bot_history(
    db: AsyncSession,
    bot: BotRow,
    keep_tail: int = KEEP_TAIL_MESSAGES,
    model_override: str | None = None,
) -> dict:
    """Compact older turns before the verbatim tail into a structured checkpoint message."""
    prev_cp, active_rows, before_tokens = await load_active_context_messages(db, bot.id, max_recent=500)

    convo_rows = [r for r in active_rows if r.sender_role in ("user", "bot")]
    if len(convo_rows) <= keep_tail and not prev_cp:
        return {
            "compacted": False,
            "reason": f"Слишком мало сообщений для компакции ({len(convo_rows)}). Хвост из {keep_tail} сообщений всегда сохраняется.",
            "beforeTokens": before_tokens,
            "afterTokens": before_tokens,
        }

    to_compress = convo_rows[:-keep_tail] if len(convo_rows) > keep_tail else convo_rows
    transcript_parts: list[str] = []
    if prev_cp:
        transcript_parts.append(f"### Previous Checkpoint\n{prev_cp}")
    for r in to_compress:
        role_lbl = "USER" if r.sender_role == "user" else f"ASSISTANT ({r.sender_name})"
        transcript_parts.append(f"[{role_lbl}]:\n{r.content}")

    transcript = "\n\n".join(transcript_parts)
    llm = await build_chat_model(db, model_id=model_override or bot.model, temperature=0.1)
    ai_resp = await llm.ainvoke(
        [
            SystemMessage(content=COMPACTION_SYSTEM_PROMPT),
            HumanMessage(content=f"Compact this history:\n\n{transcript[:120000]}"),
        ]
    )
    summary = ai_resp.content if isinstance(ai_resp.content, str) else str(ai_resp.content)
    summary = summary.strip()

    cp_row = MessageRow(
        id=f"cmp-{int(time.time() * 1000)}",
        bot_id=bot.id,
        sender_role="system",
        sender_name="Compaction",
        content=f"{COMPACTION_MARKER}\n{summary}",
    )
    db.add(cp_row)
    await db.commit()

    after_tokens = estimate_tokens(summary) + sum(
        estimate_tokens(r.content or "") for r in convo_rows[-keep_tail:]
    )
    return {
        "compacted": True,
        "checkpointMessage": {
            "id": cp_row.id,
            "senderRole": "system",
            "senderName": "Compaction",
            "timestamp": cp_row.created_at.strftime("%H:%M") if cp_row.created_at else "",
            "content": f"Контекст сжат: ~{before_tokens:,} → ~{after_tokens:,} токенов (сохранены последние {min(keep_tail, len(convo_rows))} сообщений).\n\n{summary}",
        },
        "beforeTokens": before_tokens,
        "afterTokens": after_tokens,
    }
