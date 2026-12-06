"""Multi-bot group room routing, @mention resolution, and turn orchestration."""

from __future__ import annotations

import json
import re
import time
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BotRow, MessageRow, UserProfileRow
from app.services.agent import _clean_summary, stream_bot_turn
from app.services.workspace import list_bot_files

MAX_ROOM_HOPS = 3
MAX_TOTAL_ROOM_TURNS = 6


def is_pass_reply(text: str | None) -> bool:
    """Return True if a bot opted out of speaking with empty text or '(pass)'."""
    trimmed = (text or "").strip()
    if not trimmed:
        return True
    return bool(re.match(r"^\(?\s*pass\s*\)?\.?$", trimmed, re.IGNORECASE))


def parse_default_responder(
    raw: str | dict[str, Any] | None,
    members: list[BotRow],
) -> dict[str, Any]:
    """Normalize a room's defaultResponder config against its live member list."""
    parsed: dict[str, Any] | None = None
    if isinstance(raw, dict):
        parsed = raw
    elif isinstance(raw, str) and raw.strip():
        try:
            obj = json.loads(raw)
            if isinstance(obj, dict):
                parsed = obj
        except Exception:
            parsed = None

    member_ids = {m.id for m in members}
    if parsed:
        kind = parsed.get("kind")
        if kind in ("everyone", "mentions"):
            return {"kind": kind}
        if kind == "member" and parsed.get("botId") in member_ids:
            return {"kind": "member", "botId": parsed["botId"]}

    if members:
        return {"kind": "member", "botId": members[0].id}
    return {"kind": "mentions"}


def _is_mention_boundary(text: str, at_idx: int) -> bool:
    if at_idx <= 0:
        return True
    prev = text[at_idx - 1]
    return not (prev.isalnum() or prev == "_")


def _is_name_continuation(after: str) -> bool:
    if not after:
        return False
    ch = after[0]
    return ch.isalnum() or ch == "_"


def resolve_room_mentions(text: str, members: list[BotRow]) -> tuple[list[BotRow], bool]:
    """Resolve @everyone and @BotName mentions in order of appearance.

    Returns (mentioned_bots, is_everyone).
    """
    if "@" not in text or not members:
        return [], False

    # Check @everyone first
    pos = -1
    while True:
        pos = text.find("@", pos + 1)
        if pos == -1:
            break
        if not _is_mention_boundary(text, pos):
            continue
        if text[pos + 1 : pos + 9].lower() == "everyone" and not _is_name_continuation(text[pos + 9 :]):
            return list(members), True

    # Sort candidates by name length descending so longer names win over prefixes
    candidates = sorted(
        [m for m in members if m.name.strip()],
        key=lambda m: len(m.name),
        reverse=True,
    )
    found: list[BotRow] = []
    seen: set[str] = set()
    pos = -1
    while True:
        pos = text.find("@", pos + 1)
        if pos == -1:
            break
        if not _is_mention_boundary(text, pos):
            continue
        rest = text[pos + 1 :]
        rest_low = rest.lower()
        for cand in candidates:
            cname = cand.name.strip()
            if rest_low.startswith(cname.lower()) and not _is_name_continuation(rest[len(cname) :]):
                if cand.id not in seen:
                    found.append(cand)
                    seen.add(cand.id)
                break
    return found, False


def resolve_initial_responders(
    text: str,
    members: list[BotRow],
    default_responder: dict[str, Any],
) -> list[BotRow]:
    """Determine which room members should answer a user message."""
    mentioned, is_everyone = resolve_room_mentions(text, members)
    if is_everyone:
        return list(members)
    if mentioned:
        return mentioned

    kind = default_responder.get("kind")
    if kind == "everyone":
        return list(members)
    if kind == "mentions":
        return []
    if kind == "member":
        lead_id = default_responder.get("botId")
        for m in members:
            if m.id == lead_id:
                return [m]
    return [members[0]] if members else []


async def load_room_members(db: AsyncSession, room: BotRow) -> list[BotRow]:
    """Resolve live BotRow objects for a group room's members_json."""
    raw = json.loads(room.members_json or "[]") if room.members_json else []
    member_ids: list[str] = []
    fallback_names: list[str] = []
    for item in raw:
        if isinstance(item, dict):
            if item.get("id"):
                member_ids.append(str(item["id"]))
            elif item.get("name"):
                fallback_names.append(str(item["name"]).strip().lower())

    all_single = (
        await db.execute(select(BotRow).where(BotRow.kind == "single"))
    ).scalars().all()
    by_id = {b.id: b for b in all_single}
    by_name = {b.name.strip().lower(): b for b in all_single}

    resolved: list[BotRow] = []
    seen: set[str] = set()
    for mid in member_ids:
        b = by_id.get(mid)
        if b and b.id not in seen:
            resolved.append(b)
            seen.add(b.id)
    for nm in fallback_names:
        b = by_name.get(nm)
        if b and b.id not in seen:
            resolved.append(b)
            seen.add(b.id)
    return resolved


def serialize_room_members(members: list[BotRow]) -> list[dict[str, Any]]:
    """Build the members_json list from live BotRow objects."""
    return [
        {
            "id": m.id,
            "name": m.name,
            "role": m.role,
            "model": m.model,
            "color": "text-zinc-800",
            "avatarShape": m.avatar_shape,
            "avatarColor": m.avatar_color,
        }
        for m in members
    ]


def build_room_system_extra(
    room: BotRow,
    member: BotRow,
    members: list[BotRow],
    user_name: str,
    is_goal: bool = False,
) -> str:
    """Build OpenMausBot-style room context instructions for a specific member bot."""
    roster = ", ".join(
        f"{m.name} ({m.role or 'Agent'})" + (" [you]" if m.id == member.id else "")
        for m in members
    )
    parts = [
        "\n\n[GROUP ROOM CONTEXT]",
        f'You are "{member.name}", participating in the multi-agent room "{room.name}".',
        f"Room members: {roster}, and {user_name} (the human).",
    ]
    if (room.room_bulletin or "").strip():
        parts.append(f"Room bulletin (shared instructions for everyone):\n{room.room_bulletin.strip()}")
    parts.append(
        "Rules for this room:\n"
        "- Reply as yourself, concisely and conversationally.\n"
        "- Transcript lines from other participants are prefixed with [Name]: — never impersonate or write on behalf of other bots.\n"
        "- To hand off or ask another member of this room to respond next, mention them as @Name (e.g. @Кодер). They will automatically see the conversation and take the next turn.\n"
        "- If you have nothing meaningful to add, reply with exactly: (pass)"
    )
    if is_goal:
        parts.append(
            "- [ROOM GOAL MODE]: You are coordinating a shared goal in this room. Break down the work, "
            "mention teammates with @Name when you need their input or implementation, verify results, and give a clear final summary when done."
        )
    return "\n".join(parts)


async def stream_room_turn(
    db: AsyncSession,
    room: BotRow,
    user_text: str,
    reasoning_effort: str | None = None,
):
    """Stream sequential multi-bot turns for a group room, including chained @mentions."""
    members = await load_room_members(db, room)
    if not members:
        sys_msg = MessageRow(
            id=f"sys-{int(time.time() * 1000)}",
            bot_id=room.id,
            sender_role="system",
            sender_name="Комната",
            content="В комнате нет участников. Добавь ботов в панели справа (вкладка «Бот»).",
        )
        db.add(sys_msg)
        room.status = "idle"
        await db.commit()
        yield {
            "type": "done",
            "assistantMessage": {
                "id": sys_msg.id,
                "senderRole": "system",
                "senderName": sys_msg.sender_name,
                "timestamp": sys_msg.created_at.strftime("%H:%M") if sys_msg.created_at else "",
                "content": sys_msg.content,
            },
            "summaryStatus": room.summary_status,
            "memoryFiles": await list_bot_files(db, room.id),
        }
        return

    default_resp = parse_default_responder(room.room_responder_json, members)
    is_goal = user_text.strip().lower().startswith("/goal")
    effective_text = user_text
    if is_goal:
        goal_desc = user_text.strip()[5:].strip()
        if goal_desc:
            effective_text = f"[ROOM GOAL]: {goal_desc}"

    if is_goal:
        # Pick explicitly mentioned member, else lead/default member, else first member
        mentioned, _ = resolve_room_mentions(user_text, members)
        if mentioned:
            initial_responders = [mentioned[0]]
        elif default_resp.get("kind") == "member":
            lead = next((m for m in members if m.id == default_resp.get("botId")), members[0])
            initial_responders = [lead]
        else:
            initial_responders = [members[0]]
    else:
        initial_responders = resolve_initial_responders(user_text, members, default_resp)

    if not initial_responders:
        room.status = "idle"
        await db.commit()
        yield {
            "type": "done",
            "assistantMessage": None,
            "summaryStatus": room.summary_status,
            "memoryFiles": await list_bot_files(db, room.id),
        }
        return

    profile = await db.get(UserProfileRow, 1)
    user_name = profile.name if profile else "User"

    max_hops = max(0, min(5, room.room_max_hops if room.room_max_hops is not None else MAX_ROOM_HOPS))
    max_total_turns = min(12, max(len(initial_responders), len(initial_responders) + max_hops * 2))

    # Queue of (member, hop)
    queue: list[tuple[BotRow, int]] = [(m, 0) for m in initial_responders]
    spoken_in_hop0: set[str] = set()
    turns_taken = 0
    last_assistant_msg: dict[str, Any] | None = None

    try:
        while queue and turns_taken < max_total_turns:
            member, hop = queue.pop(0)
            if hop == 0:
                if member.id in spoken_in_hop0:
                    continue
                spoken_in_hop0.add(member.id)

            turns_taken += 1
            extra_prompt = build_room_system_extra(room, member, members, user_name, is_goal=is_goal)

            turn_reply_text = ""
            turn_msg_payload: dict[str, Any] | None = None
            turn_msg_id: str | None = None

            async for ev in stream_bot_turn(
                db,
                member,
                user_text=effective_text,
                model_override=None,
                reasoning_effort=reasoning_effort,
                room=room,
                room_system_extra=extra_prompt,
            ):
                ev_type = ev.get("type")
                if ev_type == "turn_start":
                    turn_msg_id = ev.get("messageId")
                    yield ev
                elif ev_type == "done":
                    turn_msg_payload = ev.get("assistantMessage")
                    turn_reply_text = (turn_msg_payload or {}).get("content", "")
                    if is_pass_reply(turn_reply_text) and turn_msg_id:
                        await db.execute(delete(MessageRow).where(MessageRow.id == turn_msg_id))
                        await db.commit()
                        yield {"type": "turn_pass", "messageId": turn_msg_id}
                        turn_msg_payload = None
                    else:
                        last_assistant_msg = turn_msg_payload
                        yield {
                            "type": "turn_done",
                            "assistantMessage": turn_msg_payload,
                            "summaryStatus": f"{member.name}: {_clean_summary(turn_reply_text, 45)}",
                        }
                else:
                    yield ev

            # Chain @mentions from this bot's reply to other room members (up to room.room_max_hops)
            if turn_msg_payload and hop < max_hops and turn_reply_text:
                other_members = [m for m in members if m.id != member.id]
                chained, _ = resolve_room_mentions(turn_reply_text, other_members)
                queued_ids = {m.id for m, _ in queue}
                for target in chained:
                    if target.id not in queued_ids:
                        queue.append((target, hop + 1))
                        queued_ids.add(target.id)

        room_row = await db.get(BotRow, room.id)
        if room_row:
            room_row.status = "idle"
            if last_assistant_msg:
                room_row.summary_status = (
                    f"{last_assistant_msg['senderName']}: {_clean_summary(last_assistant_msg.get('content', ''), 45)}"
                )
            await db.commit()
            final_summary = room_row.summary_status
        else:
            final_summary = room.summary_status

        yield {
            "type": "done",
            "assistantMessage": last_assistant_msg,
            "summaryStatus": final_summary,
            "memoryFiles": await list_bot_files(db, room.id),
        }
    finally:
        room_row = await db.get(BotRow, room.id)
        if room_row and room_row.status != "idle":
            room_row.status = "idle"
            await db.commit()
