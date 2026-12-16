"""Structured context compaction & clear engine (Codex / Gemini style).

Supports:
- `/compact [instructions]` — compresses conversation history into a structured checkpoint,
  obeying optional user instructions (e.g. "новая тема, не запоминай о чем мы общались"),
  and generates a short topic title so the UI can collapse the preceding dialogue.
- `/clear` — inserts a clean context boundary so nothing before it is sent to the model.
"""

import asyncio
import json
import re
import time
from langchain_core.messages import HumanMessage, SystemMessage
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BotRow, MessageRow
from app.services.llm import build_chat_model

KEEP_TAIL_MESSAGES = 6
COMPACTION_MARKER = "[COMPACTION_CHECKPOINT]"
CLEAR_MARKER = "[CLEAR_CONTEXT]"

COMPACTION_SYSTEM_PROMPT = """You are a context compaction engine for an autonomous AI agent OS (vpbot).
Compress the conversation history below into a dense operational checkpoint so the agent can continue seamlessly.

Output format:
- Line 1 MUST be: TITLE: <very short 3-6 word topic title of the conversation in the user's language, no quotes, no trailing period>
- Followed by a blank line and the structured Markdown checkpoint.

Rules:
1. If USER COMPACTION INSTRUCTIONS are provided, obey them as TOP PRIORITY — even if they ask to drop/forget previous topics, keep only specific facts, or pivot to a new topic.
2. Otherwise, NEVER drop exact file paths, hostnames, ports, URLs, command outputs, model names, or user constraints.
3. Preserve explicit user decisions and preferences (unless instructed to drop them).
4. Clearly separate what is DONE vs what is STILL OPEN.
5. Keep it concise, factual, and structured using these Markdown sections:

## Goal & Decisions
## Files, Hosts & Tools Touched
## Completed Work
## Open Tasks & Next Steps
## Key Facts & Resolved Errors
"""

TITLE_SYSTEM_PROMPT = (
    "Generate a very short topic title (3 to 6 words) summarizing the conversation below, "
    "in the same language as the user's messages. Output ONLY the plain title, no quotes, no punctuation at the end."
)


def estimate_tokens(text: str) -> int:
    """Fast heuristic token estimator (~3.6 chars per token for mixed EN/RU/code)."""
    return max(1, int(len(text) / 3.6))


def _parse_meta(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _split_title(raw: str) -> tuple[str, str]:
    """Extract leading `TITLE: ...` line from compaction output, returning (title, body)."""
    text = raw.strip()
    m = re.match(r"^(?:\*\*)?TITLE(?:\*\*)?\s*:\s*(.+?)(?:\r?\n|$)", text, flags=re.IGNORECASE)
    if not m:
        return "", text
    title = " ".join(m.group(1).split()).strip("\"'«»*").rstrip(".")[:120]
    body = text[m.end() :].strip()
    return title, body or text


def _fallback_title(rows: list[MessageRow]) -> str:
    """Deterministic short title from the first user message when LLM title is unavailable."""
    first_user = next((r for r in rows if r.sender_role == "user" and (r.content or "").strip()), None)
    if not first_user:
        return "Previous conversation"
    clean = " ".join((first_user.content or "").split())
    clean = re.sub(r"^\[(?:От|Передано от|Ответ от|From|Forwarded from|Reply from)[^\]]*\]\s*", "", clean).strip()
    if len(clean) > 56:
        clean = clean[:55].rstrip() + "…"
    return clean or "Previous conversation"


async def load_active_context_messages(
    db: AsyncSession,
    bot_id: str,
    max_recent: int = 80,
) -> tuple[str | None, list[MessageRow], int]:
    """Return (latest_checkpoint_text, messages_after_boundary, estimated_tokens)."""
    rows = (
        await db.execute(
            select(MessageRow)
            .where(MessageRow.bot_id == bot_id)
            .order_by(MessageRow.created_at.asc())
        )
    ).scalars().all()

    last_boundary_idx = -1
    for i, r in enumerate(rows):
        if r.sender_role == "system" and (
            r.content.startswith(COMPACTION_MARKER) or r.content.startswith(CLEAR_MARKER)
        ):
            last_boundary_idx = i

    checkpoint_text: str | None = None
    active_rows: list[MessageRow] = list(rows)
    if last_boundary_idx >= 0:
        boundary = rows[last_boundary_idx]
        if boundary.content.startswith(CLEAR_MARKER):
            checkpoint_text = None
            active_rows = list(rows[last_boundary_idx + 1 :])
        else:
            checkpoint_text = boundary.content[len(COMPACTION_MARKER) :].strip() or None
            meta = _parse_meta(boundary.meta_json)
            keep_from_id = meta.get("keepFromId")
            tail_before: list[MessageRow] = []
            if keep_from_id:
                for j in range(last_boundary_idx):
                    if rows[j].id == keep_from_id:
                        tail_before = list(rows[j:last_boundary_idx])
                        break
            active_rows = tail_before + list(rows[last_boundary_idx + 1 :])

    if len(active_rows) > max_recent:
        active_rows = active_rows[-max_recent:]

    total_chars = len(checkpoint_text or "") + sum(
        len(r.content or "") + min(6000, len(r.llm_steps_json or ""))
        for r in active_rows
    )
    return checkpoint_text, active_rows, estimate_tokens("x" * total_chars)


async def compact_bot_history(
    db: AsyncSession,
    bot: BotRow,
    keep_tail: int = KEEP_TAIL_MESSAGES,
    model_override: str | None = None,
    instructions: str | None = None,
) -> dict:
    """Compact older turns into a structured checkpoint message, obeying optional user instructions."""
    prev_cp, active_rows, before_tokens = await load_active_context_messages(db, bot.id, max_recent=500)
    clean_instructions = (instructions or "").strip()

    convo_rows = [r for r in active_rows if r.sender_role in ("user", "bot")]
    if not convo_rows and not prev_cp and not clean_instructions:
        return {
            "compacted": False,
            "reason": "No messages to compact.",
            "beforeTokens": before_tokens,
            "afterTokens": before_tokens,
        }
    if keep_tail > 0 and len(convo_rows) <= keep_tail and not prev_cp:
        return {
            "compacted": False,
            "reason": f"Too few messages to compact ({len(convo_rows)}). The last {keep_tail} messages are always kept.",
            "beforeTokens": before_tokens,
            "afterTokens": before_tokens,
        }

    if keep_tail > 0 and len(convo_rows) > keep_tail:
        to_compress = convo_rows[:-keep_tail]
        tail_rows = convo_rows[-keep_tail:]
    else:
        to_compress = convo_rows
        tail_rows = []

    transcript_parts: list[str] = []
    if prev_cp:
        transcript_parts.append(f"### Previous Checkpoint\n{prev_cp}")
    for r in to_compress:
        role_lbl = "USER" if r.sender_role == "user" else f"ASSISTANT ({r.sender_name})"
        step_lines: list[str] = []
        if r.sender_role == "bot" and r.llm_steps_json:
            try:
                steps = json.loads(r.llm_steps_json)
                if isinstance(steps, list):
                    for st in steps:
                        if not isinstance(st, dict):
                            continue
                        if st.get("role") == "ai":
                            for tc in st.get("tool_calls") or []:
                                args_s = json.dumps(tc.get("args") or {}, ensure_ascii=False)[:240]
                                step_lines.append(f"  -> tool_call {tc.get('name')}({args_s})")
                        elif st.get("role") == "tool":
                            out_s = " ".join(str(st.get("content") or "").split())[:500]
                            step_lines.append(f"  <- tool_result {st.get('name')}: {out_s}")
            except Exception:
                pass
        body = (("\n".join(step_lines) + "\n") if step_lines else "") + (r.content or "")
        transcript_parts.append(f"[{role_lbl}]:\n{body}")

    transcript = "\n\n".join(transcript_parts)
    human_parts: list[str] = []
    if clean_instructions:
        human_parts.append(
            f"USER COMPACTION INSTRUCTIONS (OBEY STRICTLY):\n{clean_instructions}"
        )
    if transcript:
        human_parts.append(f"Conversation history to compact:\n\n{transcript[:120000]}")
    else:
        human_parts.append("No prior messages; create a minimal checkpoint reflecting the user instructions.")

    llm = await build_chat_model(db, model_id=model_override or bot.model, temperature=0.1)
    ai_resp = await llm.ainvoke(
        [
            SystemMessage(content=COMPACTION_SYSTEM_PROMPT),
            HumanMessage(content="\n\n".join(human_parts)),
        ]
    )
    raw = ai_resp.content if isinstance(ai_resp.content, str) else str(ai_resp.content)
    title, summary = _split_title(raw)
    if not title:
        title = _fallback_title(to_compress)

    after_tokens = estimate_tokens(summary) + sum(
        estimate_tokens(r.content or "") for r in tail_rows
    )
    meta: dict = {
        "kind": "compaction",
        "title": title,
        "beforeTokens": before_tokens,
        "afterTokens": after_tokens,
    }
    if tail_rows:
        meta["keepFromId"] = tail_rows[0].id
    if clean_instructions:
        meta["instructions"] = clean_instructions[:500]

    cp_row = MessageRow(
        id=f"cmp-{int(time.time() * 1000)}",
        bot_id=bot.id,
        sender_role="system",
        sender_name="Compaction",
        content=f"{COMPACTION_MARKER}\n{summary}",
        meta_json=json.dumps(meta, ensure_ascii=False),
    )
    db.add(cp_row)
    await db.commit()

    return {
        "compacted": True,
        "checkpointMessage": {
            "id": cp_row.id,
            "senderRole": "system",
            "senderName": "Compaction",
            "timestamp": cp_row.created_at.strftime("%H:%M") if cp_row.created_at else "",
            "content": f"{COMPACTION_MARKER}\n{summary}",
            "meta": meta,
        },
        "beforeTokens": before_tokens,
        "afterTokens": after_tokens,
    }


async def clear_bot_context(
    db: AsyncSession,
    bot: BotRow,
    model_override: str | None = None,
) -> dict:
    """/clear — start a brand-new conversation: nothing before this boundary is sent to the model."""
    _, active_rows, _ = await load_active_context_messages(db, bot.id, max_recent=500)
    convo_rows = [r for r in active_rows if r.sender_role in ("user", "bot")]

    title = ""
    if convo_rows:
        transcript = "\n".join(
            f"{'USER' if r.sender_role == 'user' else 'ASSISTANT'}: {(r.content or '')[:600]}"
            for r in convo_rows[-30:]
        )
        try:
            llm = await build_chat_model(db, model_id=model_override or bot.model, temperature=0.1)
            resp = await asyncio.wait_for(
                llm.ainvoke(
                    [
                        SystemMessage(content=TITLE_SYSTEM_PROMPT),
                        HumanMessage(content=transcript[:20000]),
                    ]
                ),
                timeout=15,
            )
            raw = resp.content if isinstance(resp.content, str) else str(resp.content)
            title = " ".join(raw.split()).strip("\"'«»*").rstrip(".")[:120]
        except Exception:
            title = ""
        if not title:
            title = _fallback_title(convo_rows)

    meta = {"kind": "clear", "title": title}
    row = MessageRow(
        id=f"clr-{int(time.time() * 1000)}",
        bot_id=bot.id,
        sender_role="system",
        sender_name="Clear",
        content=CLEAR_MARKER,
        meta_json=json.dumps(meta, ensure_ascii=False),
    )
    db.add(row)
    bot.summary_status = "Новый чат"
    await db.commit()
    return {
        "id": row.id,
        "senderRole": "system",
        "senderName": "Clear",
        "timestamp": row.created_at.strftime("%H:%M") if row.created_at else "",
        "content": CLEAR_MARKER,
        "meta": meta,
    }
