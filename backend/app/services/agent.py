"""LangChain / LangGraph agent runner with compact action-based tools, native step replay, and compaction."""

import asyncio
import json
import re
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from langchain.agents import create_agent
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import async_session_factory
from app.models import (
    BotRow,
    McpServerRow,
    MessageRow,
    ServerHostRow,
    UserProfileRow,
    VaultSecretRow,
)
from app.services.agent_tools import (
    append_audit_log as _append_audit_log,
    build_bot_tools as _build_tools,
    is_vision_model,
    run_local_command as _run_local_command,
)
from app.services.browser_manager import MAX_AGENT_TABS
from app.services.compaction import (
    compact_bot_history,
    load_active_context_messages,
)
from app.services.llm import build_chat_model, record_usage
from app.services.vault import ephemeral_secrets, vault_crypto
from app.services.workspace import (
    bot_workspace_dir,
    build_topic_index,
    list_bot_files,
    prune_expired_lines,
    read_bot_file,
)


async def _build_system_prompt(
    db: AsyncSession,
    bot: BotRow,
    profile: UserProfileRow | None,
    allowed_servers: list[ServerHostRow],
    attached_mcps: list[McpServerRow],
    checkpoint_text: str | None = None,
    other_bots: list[BotRow] | None = None,
    permitted_vault: list[VaultSecretRow] | None = None,
) -> str:
    """Assemble a cache-friendly system prompt: stable prefix first, volatile memory & vault refs last."""
    soul = (await read_bot_file(db, bot.id, "SOUL.md")).strip()
    bot_rules = (await read_bot_file(db, bot.id, "RULES.md")).strip()
    raw_memory = (await read_bot_file(db, bot.id, "MEMORY.md")).strip()
    memory, _ = prune_expired_lines(raw_memory)
    topic_index = (await build_topic_index(db, bot.id)).strip()

    servers_desc = ", ".join(f"{s.name} ({s.connection_type}/{s.shell})" for s in allowed_servers) or "none"
    enabled_mcps = [m for m in attached_mcps if m.enabled]
    if enabled_mcps:
        mcp_lines = [
            f"  - {m.name} [{m.status}, {m.tools_count} tools]: {m.description or m.endpoint}"
            for m in enabled_mcps
        ]
        mcps_block = (
            "Attached MCP servers (use `mcp_search` to discover tool names & JSON schemas, "
            "`mcp_call` to invoke a tool):\n"
            + "\n".join(mcp_lines)
        )
    else:
        mcps_block = "Attached MCP servers: none"

    # --- STABLE PREFIX (maximizes provider Prompt Cache hits across turns) ---
    stable_parts = [
        f"You are {bot.name}. Role: {bot.role}.\n"
        f"Orchestrator privileges: {'YES (can manage bots, rooms, global rules, MCP servers, and published sites via `admin_action`, and delegate via `delegate_to_bot`)' if bot.is_orchestrator else 'no'}\n"
        f"Working directory (shell/uploads): {bot.workspace_dir}\n"
        f"Allowed hosts: {servers_desc}\n"
        f"{mcps_block}",
    ]
    if profile and profile.global_rules and profile.global_rules.strip():
        g_hint = "; edit via `admin_action(action='update_global_rules', ...)`" if bot.is_orchestrator else ""
        stable_parts.append(
            f"## Global RULES (Settings -> Профиль -> Правила для ботов{g_hint})\n{profile.global_rules.strip()}"
        )
    if bot_rules:
        stable_parts.append(f"## Bot RULES (local to {bot.name}; stored in PostgreSQL)\n{bot_rules}")
    if soul:
        stable_parts.append(f"## SOUL (stored in PostgreSQL)\n{soul}")
    if profile and profile.about and profile.about.strip():
        stable_parts.append(
            f"## USER ({profile.name}; Settings -> Профиль -> О себе; edit via `bot_action(action='update_user_about', ...)`)\n{profile.about.strip()}"
        )

    # --- VOLATILE SUFFIX (changes as memory/vault evolves without invalidating stable prefix cache) ---
    tz_name = (profile.timezone or "Asia/Tokyo") if profile else "Asia/Tokyo"
    try:
        from zoneinfo import ZoneInfo

        now_str = datetime.now(ZoneInfo(tz_name)).strftime("%Y-%m-%d (%A) %H:%M")
    except Exception:
        now_str = datetime.now().strftime("%Y-%m-%d (%A) %H:%M")
    pub_url = (profile.public_url or "").strip().rstrip("/") if profile else ""
    env_line = f"Current local date/time: {now_str} ({tz_name})" + (
        f"\nPublic vpbot URL: {pub_url} (webhooks are reachable at {pub_url}/hooks/<slug>)" if pub_url else ""
    )

    shell_hint = (
        "Shell & Console: use `run_command` (bash/pwsh/SSH) for file inspection, editing, scripts, builds, and server tasks; "
        "use `console_open` / `console_action(action='write'|'send_keys'|'read')` / `console_close` for stateful interactive terminals (including control keys like `ctrl+c`, `esc`, `up`, `down`, `enter`). "
        "Never use shell commands to check the date, sleep, curl websites when `web_search`/`browser_open` applies, or touch vpbot's own database.\n"
        if allowed_servers
        else "Shell & Console: no hosts are attached to this bot.\n"
    )
    orch_hint = (
        "Admin & Orchestration: use `admin_action` (`list_bots`, `create_bot`, `update_bot`, `delete_bot`, `create_room`, "
        "`update_global_rules`, `list_mcps`, `configure_mcp`, `update_mcp_description`, `publish_site`) and `delegate_to_bot`.\n"
        if bot.is_orchestrator
        else ""
    )

    volatile_parts: list[str] = [
        f"{env_line}\n"
        "Self & Memory (stored in PostgreSQL — NOT files on disk): "
        "use `bot_action` (`read_soul`, `write_soul`, `read_rules`, `write_rules`, `update_user_about`, `update_plan`, `set_goal`, `evaluate_goal`) for your persona, rules, user bio, live task checklist (for 3+ step tasks), and goals; "
        "use `memory_action` (`remember`, `search`, `list_topics`, `read_topic`, `write_topic`, `forget`, `delete_topic`) for long-term memory and topic notes.\n"
        f"{shell_hint}"
        "Web & Browser: use `web_search` for quick lookups; use `browser_open(url, screenshot=True)` -> `browser_action(action=...)` -> `browser_close()` for live browsing. "
        "Prefer visual inspection (screenshots are attached automatically on `browser_open`/`navigate`/`new_tab`, and available via `action='screenshot'` or `screenshot=True` on any action) "
        "plus `action='snapshot'` (`@eN` refs) with `click`/`fill`/`select`/`fill_secret`, instead of blindly scripting pages with `eval` JS. "
        f"Tab discipline: hard limit is {MAX_AGENT_TABS} tabs; close unused tabs with `close_tab` or reuse tabs with `navigate` instead of opening unnecessary tabs.\n"
        "User UI & Vault: use `request_user(kind='secret'|'questions'|'form'|'card'|'chart'|'servers'|'folder'|'media', ...)` to request credentials securely or render interactive cards/forms/choices instead of ASCII boxes. "
        "Use `manage_automations` (`list`, `create_cron`, `create_webhook`, `create_script`, `toggle`, `delete`) for scheduled/webhook/script automations.\n"
        f"{orch_hint}".rstrip()
    ]

    # Permitted Vault secret refs (metadata only — NEVER raw values)
    vault_lines: list[str] = []
    for r in permitted_vault or []:
        vault_lines.append(
            f"- `{r.ref}` (kind={r.kind}, domains={json.loads(r.domains_json or '[]')}, fields={json.loads(r.fields_json or '[]')})"
        )
    for ep in ephemeral_secrets.list_for_bot(bot.id):
        vault_lines.append(
            f"- `{ep['ref']}` (one-time session secret, domains={ep['domains']}, fields={ep['fields']})"
        )
    if vault_lines:
        volatile_parts.append(
            "## Permitted Vault Secrets (refs only — fill into browser via `browser_action(action='fill_secret', secret_ref=..., field_name=..., target=...)`)\n"
            + "\n".join(vault_lines)
        )
    else:
        volatile_parts.append(
            "## Permitted Vault Secrets\nNone attached (call `request_user(kind='secret', ...)` if you need credentials from the user)."
        )

    if bot.kind == "group" and bot.members_json:
        try:
            members = json.loads(bot.members_json)
            if isinstance(members, list) and members:
                m_desc = ", ".join(f"{m.get('name')} ({m.get('role', '')})" for m in members)
                volatile_parts.append(
                    f"## Group Room Members\nMembers in this room: {m_desc}.\n"
                    "Coordinate work across the team using `delegate_to_bot` when a specialist member should handle a subtask, and synthesize a clear joint result."
                )
        except Exception:
            pass
    if bot.goal_json:
        try:
            goal = json.loads(bot.goal_json)
            if isinstance(goal, dict) and goal.get("title"):
                crit_lines = [
                    f"- [{'x' if c.get('done') else ' '}] {c.get('text', '')}"
                    for c in (goal.get("criteria") or [])
                ]
                volatile_parts.append(
                    f"## Active Goal\nTitle: {goal.get('title')}\n"
                    + ("\n".join(crit_lines) if crit_lines else "")
                    + "\nWhen you believe criteria are met, call `bot_action(action='evaluate_goal', content=...)`."
                )
        except Exception:
            pass
    if memory:
        volatile_parts.append(f"## MEMORY\n{memory}")
    if topic_index:
        volatile_parts.append(
            "## Memory Topics (call `memory_action(action='read_topic', topic=...)` when you need details)\n" + topic_index
        )
    if checkpoint_text:
        volatile_parts.append(f"## Compacted Conversation Checkpoint\n{checkpoint_text}")
    if bot.is_orchestrator:
        if other_bots:
            b_lines = [
                f"- **{b.name}** (`id={b.id}`, {b.kind}, model=`{b.model or 'default'}`): {b.role}"
                for b in other_bots
            ]
            volatile_parts.append(
                "## Sub-Agents / Other Bots in vpbot\n"
                "These are separate vpbot agent bots (distinct from MCP servers). "
                "When the user mentions one of these bots or asks to hand off / delegate a task to a specialist bot, "
                "call `delegate_to_bot(target_bot=..., task=..., wake_on_reply=True, wait=False)` (or `admin_action(action='list_bots')` to refresh). "
                "By default (`wait=False`) delegation is fire-and-forget so the chat never freezes: pass `wake_on_reply=True` if you should be triggered again when the reply arrives, "
                "or `wake_on_reply=False` if the reply should simply appear in chat without waking you. Only set `wait=True` if you strictly need the result before your next step in this turn:\n"
                + "\n".join(b_lines)
            )
        else:
            volatile_parts.append("## Sub-Agents / Other Bots in vpbot\nNone created yet.")

    return "\n\n".join(stable_parts + volatile_parts)


def _serialize_step_content(raw_content: Any, max_chars: int = 4000) -> str:
    """Flatten tool/AI message content for storage in llm_steps_json (strips huge base64 images)."""
    if isinstance(raw_content, str):
        txt = raw_content
    elif isinstance(raw_content, list):
        parts: list[str] = []
        for item in raw_content:
            if isinstance(item, dict):
                if item.get("type") == "text" and item.get("text"):
                    parts.append(str(item["text"]))
                elif item.get("type") in ("image_url", "image"):
                    parts.append("[image captured]")
                else:
                    parts.append(json.dumps(item, ensure_ascii=False)[:400])
            else:
                parts.append(str(item))
        txt = "\n".join(parts)
    else:
        txt = str(raw_content or "")
    return txt[:max_chars] + ("…" if len(txt) > max_chars else "")


def _append_llm_step(
    msg: Any,
    llm_steps: list[dict[str, Any]],
    scrub_fn: Any = None,
) -> None:
    """Record intermediate AIMessage(tool_calls) and ToolMessage objects for native cross-turn replay."""
    scrub = scrub_fn if callable(scrub_fn) else (lambda s: s)
    if isinstance(msg, AIMessage):
        raw_tcs = getattr(msg, "tool_calls", None) or []
        if not raw_tcs:
            return
        norm_tcs: list[dict[str, Any]] = []
        for tc in raw_tcs:
            tc_id = str(tc.get("id") or "").strip()
            tc_name = str(tc.get("name") or "").strip()
            if not tc_id or not tc_name:
                continue
            args_val = tc.get("args") if isinstance(tc.get("args"), dict) else {}
            try:
                args_clean = json.loads(scrub(json.dumps(args_val, ensure_ascii=False)))
            except Exception:
                args_clean = args_val
            norm_tcs.append({"id": tc_id, "name": tc_name, "args": args_clean})
        if norm_tcs:
            llm_steps.append(
                {
                    "role": "ai",
                    "content": scrub(_serialize_step_content(msg.content, max_chars=2000)),
                    "tool_calls": norm_tcs,
                }
            )
    elif isinstance(msg, ToolMessage):
        tc_id = str(getattr(msg, "tool_call_id", "") or "").strip()
        if not tc_id:
            return
        llm_steps.append(
            {
                "role": "tool",
                "tool_call_id": tc_id,
                "name": str(getattr(msg, "name", "") or "tool"),
                "content": scrub(_serialize_step_content(msg.content, max_chars=4000)),
                "status": str(getattr(msg, "status", "") or "success"),
            }
        )


def _replay_llm_steps(llm_steps_json: str | None) -> list[Any]:
    """Reconstruct valid native AIMessage(tool_calls) + ToolMessage sequences from persisted llm_steps_json."""
    if not llm_steps_json:
        return []
    try:
        steps = json.loads(llm_steps_json)
    except Exception:
        return []
    if not isinstance(steps, list) or not steps:
        return []

    out: list[Any] = []
    i = 0
    n = len(steps)
    while i < n:
        st = steps[i]
        if not isinstance(st, dict) or st.get("role") != "ai":
            i += 1
            continue
        raw_tcs = st.get("tool_calls") or []
        valid_tcs = [
            {
                "id": str(tc["id"]),
                "name": str(tc["name"]),
                "args": tc.get("args") if isinstance(tc.get("args"), dict) else {},
                "type": "tool_call",
            }
            for tc in raw_tcs
            if isinstance(tc, dict) and tc.get("id") and tc.get("name")
        ]
        if not valid_tcs:
            i += 1
            continue

        expected_ids = {tc["id"] for tc in valid_tcs}
        tool_by_id: dict[str, dict[str, Any]] = {}
        j = i + 1
        while j < n and isinstance(steps[j], dict) and steps[j].get("role") == "tool":
            tid = str(steps[j].get("tool_call_id") or "")
            if tid in expected_ids:
                tool_by_id[tid] = steps[j]
            j += 1

        out.append(AIMessage(content=str(st.get("content") or ""), tool_calls=valid_tcs))
        for tc in valid_tcs:
            t_rec = tool_by_id.get(tc["id"])
            if t_rec is not None:
                out.append(
                    ToolMessage(
                        content=str(t_rec.get("content") or ""),
                        name=str(t_rec.get("name") or tc["name"]),
                        tool_call_id=tc["id"],
                    )
                )
            else:
                out.append(
                    ToolMessage(
                        content="[tool execution was cancelled before completion]",
                        name=tc["name"],
                        tool_call_id=tc["id"],
                        status="error",
                    )
                )
        i = j
    return out


async def _prepare_turn_context(
    db: AsyncSession,
    bot: BotRow,
    user_text: str,
    model_id: str,
    room: BotRow | None = None,
    room_system_extra: str = "",
):
    profile = await db.get(UserProfileRow, 1)
    history_bot_id = room.id if room is not None else bot.id
    checkpoint_text, active_rows, est_tokens = await load_active_context_messages(db, history_bot_id)

    threshold = profile.compact_threshold_tokens if profile and profile.compact_threshold_tokens else 400000
    if est_tokens >= threshold:
        await compact_bot_history(db, room or bot, model_override=model_id)
        checkpoint_text, active_rows, _ = await load_active_context_messages(db, history_bot_id)

    allowed_server_ids = set(json.loads(bot.server_ids_json or "[]"))
    attached_mcp_ids = set(json.loads(bot.mcp_ids_json or "[]"))
    allowed_vault_ids = set(json.loads(bot.vault_ids_json or "[]"))

    all_servers = (await db.execute(select(ServerHostRow))).scalars().all()
    allowed_servers = [s for s in all_servers if s.id in allowed_server_ids]

    all_mcps = (await db.execute(select(McpServerRow))).scalars().all()
    attached_mcps = [m for m in all_mcps if m.id in attached_mcp_ids]

    permitted_vault: list[VaultSecretRow] = []
    if allowed_vault_ids:
        all_vault = (await db.execute(select(VaultSecretRow))).scalars().all()
        permitted_vault = [v for v in all_vault if v.id in allowed_vault_ids]

    def _build_human_msg(raw_text: str, allow_vision: bool) -> HumanMessage:
        img_matches = re.findall(r"!\[[^\]]*\]\((/api/bots/([^/]+)/uploads/([^)]+))\)", raw_text)
        if not img_matches:
            return HumanMessage(content=raw_text)
        import base64
        import mimetypes

        vision_capable = allow_vision and is_vision_model(model_id)
        local_notes: list[str] = []
        image_parts: list[dict[str, Any]] = []
        for _url, b_id, fname in img_matches[:4]:
            fpath = bot_workspace_dir(b_id) / "uploads" / Path(fname).name
            if fpath.exists() and fpath.is_file():
                local_notes.append(str(fpath))
                if vision_capable:
                    mime = mimetypes.guess_type(str(fpath))[0] or "image/png"
                    b64 = base64.b64encode(fpath.read_bytes()).decode("ascii")
                    image_parts.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})

        if vision_capable and image_parts:
            note = ("\n[Local image path(s): " + ", ".join(local_notes) + "]") if local_notes else ""
            return HumanMessage(content=[{"type": "text", "text": raw_text + note}, *image_parts])

        if local_notes:
            return HumanMessage(
                content=(
                    f"{raw_text}\n\n[Attached image file(s) saved locally at: {', '.join(local_notes)}. "
                    f"Note: active model '{model_id}' is text-only; you can inspect image metadata/OCR via python if needed.]"
                )
            )
        return HumanMessage(content=raw_text)

    lc_messages: list[Any] = []
    user_label = profile.name if profile else "User"
    bot_indices = [
        i
        for i, r in enumerate(active_rows)
        if r.sender_role == "bot" and (room is None or r.sender_name == bot.name)
    ]
    recent_step_indices = set(bot_indices[-8:])
    for idx, row in enumerate(active_rows):
        is_latest = idx == len(active_rows) - 1
        if row.sender_role == "user":
            raw_u = f"[{user_label}]: {row.content}" if room is not None else row.content
            lc_messages.append(_build_human_msg(raw_u, allow_vision=is_latest))
        elif row.sender_role == "bot":
            if room is not None and row.sender_name != bot.name:
                lc_messages.append(HumanMessage(content=f"[{row.sender_name}]: {row.content}"))
            else:
                if idx in recent_step_indices and row.llm_steps_json:
                    lc_messages.extend(_replay_llm_steps(row.llm_steps_json))
                lc_messages.append(AIMessage(content=row.content))
    if not lc_messages or (room is None and not isinstance(lc_messages[-1], HumanMessage)):
        raw_u = f"[{user_label}]: {user_text}" if room is not None else user_text
        lc_messages.append(_build_human_msg(raw_u, allow_vision=True))

    other_bots: list[BotRow] = []
    if bot.is_orchestrator:
        all_bots_rows = (await db.execute(select(BotRow))).scalars().all()
        other_bots = [b for b in all_bots_rows if b.id != bot.id]

    system_prompt = await _build_system_prompt(
        db,
        bot,
        profile,
        allowed_servers,
        attached_mcps,
        checkpoint_text,
        other_bots=other_bots,
        permitted_vault=permitted_vault,
    )
    if room_system_extra:
        system_prompt = f"{system_prompt}\n{room_system_extra}"
    return profile, allowed_servers, attached_mcps, lc_messages, system_prompt


def _clean_summary(text: str, limit: int = 60) -> str:
    """Strip markdown markers from reply text for a clean single-line sidebar status."""
    s = re.sub(r"!\[[^\]]*\]\([^)]+\)", "[image]", text or "")
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"[*_`#>~]+", "", s)
    s = " ".join(s.split()).strip()
    return s[:limit]


async def _load_vault_scrubber(db: AsyncSession):
    """Build a Vault secret scrubber function for persisted llm_steps_json."""
    secrets_list: list[str] = []
    try:
        for vr in (await db.execute(select(VaultSecretRow))).scalars().all():
            try:
                for val in vault_crypto.decrypt_dict(vr.payload_enc).values():
                    sv = str(val)
                    if len(sv) >= 6:
                        secrets_list.append(sv)
            except Exception:
                pass
    except Exception:
        pass

    def _scrub_step(text: str) -> str:
        out = text
        for sv in secrets_list:
            if sv in out:
                out = out.replace(sv, "[REDACTED]")
        return out

    return _scrub_step


async def run_bot_turn(
    db: AsyncSession,
    bot: BotRow,
    user_text: str,
    model_override: str | None = None,
    reasoning_effort: str | None = None,
) -> dict[str, Any]:
    """Run one full LangGraph agent turn, persist assistant message and usage."""
    model_id = model_override or bot.model
    tool_log: list[dict[str, Any]] = []
    blocks_log: list[dict[str, Any]] = []

    profile, allowed_servers, attached_mcps, lc_messages, system_prompt = await _prepare_turn_context(
        db, bot, user_text, model_id
    )
    recent_ctx = "\n".join(
        f"{'User' if isinstance(m, HumanMessage) else 'Assistant'}: {str(m.content)[:400]}"
        for m in lc_messages[-6:]
    )
    all_tools = await _build_tools(
        db,
        bot,
        profile,
        user_text,
        allowed_servers,
        attached_mcps,
        tool_log,
        blocks_log,
        conversation_context=recent_ctx,
        active_model_id=model_id,
    )

    llm = await build_chat_model(
        db, model_id=model_id, reasoning_effort=reasoning_effort or bot.reasoning_effort or None
    )
    agent = create_agent(
        model=llm,
        tools=all_tools,
        system_prompt=SystemMessage(content=system_prompt),
    )

    t0 = time.perf_counter()
    result = await agent.ainvoke({"messages": lc_messages})
    duration_ms = int((time.perf_counter() - t0) * 1000)
    out_messages = result.get("messages", [])
    new_messages = out_messages[len(lc_messages) :] if len(out_messages) >= len(lc_messages) else out_messages

    reply_text = ""
    total_in = 0
    total_out = 0
    total_cached = 0
    llm_steps: list[dict[str, Any]] = []
    scrub_step = await _load_vault_scrubber(db)
    for msg in new_messages:
        _append_llm_step(msg, llm_steps, scrub_fn=scrub_step)
        if isinstance(msg, AIMessage):
            if isinstance(msg.content, str) and msg.content.strip():
                reply_text = msg.content
            meta = getattr(msg, "usage_metadata", None) or {}
            total_in += int(meta.get("input_tokens", 0) or 0)
            total_out += int(meta.get("output_tokens", 0) or 0)
            details = meta.get("input_token_details") or {}
            total_cached += int(details.get("cache_read", 0) or 0)

    if not reply_text:
        reply_text = "Готово."

    await record_usage(db, bot.id, model_id, total_in, total_out, total_cached)

    reply_row = MessageRow(
        id=f"b-{int(time.time() * 1000)}",
        bot_id=bot.id,
        sender_role="bot",
        sender_name=bot.name,
        sender_badge=model_id,
        content=reply_text,
        tool_calls_json=json.dumps(tool_log, ensure_ascii=False) if tool_log else None,
        llm_steps_json=json.dumps(llm_steps, ensure_ascii=False) if llm_steps else None,
        blocks_json=json.dumps(blocks_log, ensure_ascii=False) if blocks_log else None,
    )
    db.add(reply_row)
    bot.status = "idle"
    bot.summary_status = _clean_summary(reply_text)
    await db.commit()

    return {
        "id": reply_row.id,
        "senderRole": "bot",
        "senderName": reply_row.sender_name,
        "senderBadge": reply_row.sender_badge,
        "timestamp": reply_row.created_at.strftime("%H:%M") if reply_row.created_at else "",
        "content": reply_row.content,
        "durationMs": duration_ms,
        "toolCalls": tool_log or None,
        "blocks": blocks_log or None,
        "usage": {
            "inputTokens": total_in,
            "outputTokens": total_out,
            "cachedTokens": total_cached,
        },
    }


async def stream_bot_turn(
    db: AsyncSession,
    bot: BotRow,
    user_text: str,
    model_override: str | None = None,
    reasoning_effort: str | None = None,
    room: BotRow | None = None,
    room_system_extra: str = "",
):
    """Stream token deltas, reasoning deltas, tool-call updates, and UI blocks as SSE JSON payloads."""
    model_id = model_override or bot.model
    target_chat_id = room.id if room is not None else bot.id
    reply_id = f"b-{int(time.time() * 1000)}"
    tool_log: list[dict[str, Any]] = []
    llm_steps: list[dict[str, Any]] = []
    blocks_log: list[dict[str, Any]] = []
    pending_ui: dict[str, Any] = {"approval": None, "secretRequest": None, "plan": None, "planDirty": False}
    emitted_tools = 0
    emitted_blocks = 0
    emitted_approval = False
    emitted_secret = False

    profile, allowed_servers, attached_mcps, lc_messages, system_prompt = await _prepare_turn_context(
        db, bot, user_text, model_id, room=room, room_system_extra=room_system_extra
    )
    recent_ctx = "\n".join(
        f"{'User' if isinstance(m, HumanMessage) else 'Assistant'}: {str(m.content)[:400]}"
        for m in lc_messages[-6:]
    )
    all_tools = await _build_tools(
        db,
        bot,
        profile,
        user_text,
        allowed_servers,
        attached_mcps,
        tool_log,
        blocks_log,
        pending_ui=pending_ui,
        message_id=reply_id,
        conversation_context=recent_ctx,
        reply_chat_id=target_chat_id,
        active_model_id=model_id,
    )

    reply_row = MessageRow(
        id=reply_id,
        bot_id=target_chat_id,
        sender_role="bot",
        sender_name=bot.name,
        sender_badge=model_id,
        sender_color=bot.avatar_color,
        content="",
    )
    db.add(reply_row)
    await db.commit()

    if room is not None:
        yield {
            "type": "turn_start",
            "messageId": reply_id,
            "senderBotId": bot.id,
            "senderName": bot.name,
            "senderBadge": model_id,
            "senderColor": bot.avatar_color,
            "avatarShape": bot.avatar_shape,
            "timestamp": reply_row.created_at.strftime("%H:%M") if reply_row.created_at else "",
        }

    async def _flush_turn_row(
        final_text: str | None = None,
        mark_idle: bool = False,
        reasoning_val: str | None = None,
        tps_val: float | None = None,
        dur_val: int | None = None,
    ) -> None:
        cleaned = [
            seg
            for seg in segments
            if seg.get("type") not in ("text", "reasoning") or str(seg.get("text", "")).strip()
        ]
        txt_parts = [str(s["text"]).strip() for s in cleaned if s.get("type") == "text"]
        content_val = final_text if final_text is not None else ("\n\n".join(txt_parts).strip() or "")
        async with async_session_factory() as flush_db:
            row = await flush_db.get(MessageRow, reply_id)
            if row:
                row.content = content_val
                if reasoning_val is not None:
                    row.reasoning = reasoning_val
                if tps_val is not None:
                    row.tokens_per_sec = tps_val
                if dur_val is not None:
                    row.duration_ms = dur_val
                row.tool_calls_json = json.dumps(tool_log, ensure_ascii=False) if tool_log else None
                row.llm_steps_json = json.dumps(llm_steps, ensure_ascii=False) if llm_steps else None
                row.segments_json = json.dumps(cleaned, ensure_ascii=False) if cleaned else None
                row.blocks_json = json.dumps(blocks_log, ensure_ascii=False) if blocks_log else None
                if pending_ui.get("approval"):
                    row.approval_json = json.dumps(pending_ui["approval"], ensure_ascii=False)
                if pending_ui.get("secretRequest"):
                    row.secret_request_json = json.dumps(pending_ui["secretRequest"], ensure_ascii=False)
                if pending_ui.get("completedPlan"):
                    row.completed_plan_json = json.dumps(pending_ui["completedPlan"], ensure_ascii=False)
            if mark_idle:
                b_row = await flush_db.get(BotRow, target_chat_id)
                if b_row:
                    if room is None:
                        b_row.status = "idle"
                    if content_val:
                        b_row.summary_status = (
                            f"{bot.name}: {_clean_summary(content_val, 45)}"
                            if room is not None
                            else _clean_summary(content_val)
                        )
            await flush_db.commit()

    llm = await build_chat_model(
        db, model_id=model_id, reasoning_effort=reasoning_effort or bot.reasoning_effort or None
    )
    agent = create_agent(
        model=llm,
        tools=all_tools,
        system_prompt=SystemMessage(content=system_prompt),
    )

    chunks: list[str] = []
    reasoning_chunks: list[str] = []
    segments: list[dict[str, Any]] = []
    usage_by_call: dict[str, tuple[int, int, int]] = {}
    t_stream_start = time.perf_counter()
    first_token_t: float | None = None
    saved = False

    _scrub_step = await _load_vault_scrubber(db)

    try:
        async for mode, event in agent.astream({"messages": lc_messages}, stream_mode=["messages", "updates"]):
            if mode == "updates":
                if isinstance(event, dict):
                    for node_key, upd in event.items():
                        if node_key in ("model", "tools") and isinstance(upd, dict):
                            for step_msg in upd.get("messages") or []:
                                _append_llm_step(step_msg, llm_steps, scrub_fn=_scrub_step)
                continue

            msg = event[0] if isinstance(event, tuple) else event
            meta_ev = event[1] if isinstance(event, tuple) and len(event) > 1 and isinstance(event[1], dict) else {}
            flushed = False
            while emitted_tools < len(tool_log):
                tc_item = tool_log[emitted_tools]
                segments.append({"type": "tool", "toolCall": tc_item})
                yield {"type": "tool_call", "toolCall": tc_item}
                emitted_tools += 1
                flushed = True
            while emitted_blocks < len(blocks_log):
                yield {"type": "block", "block": blocks_log[emitted_blocks]}
                emitted_blocks += 1
                flushed = True
            if pending_ui.get("approval") and not emitted_approval:
                yield {"type": "approval", "approval": pending_ui["approval"]}
                emitted_approval = True
                flushed = True
            if pending_ui.get("secretRequest") and not emitted_secret:
                yield {"type": "secret_request", "secretRequest": pending_ui["secretRequest"]}
                emitted_secret = True
                flushed = True
            if pending_ui.get("planDirty"):
                yield {"type": "plan", "plan": pending_ui.get("plan") or []}
                pending_ui["planDirty"] = False
                flushed = True
            if flushed:
                await _flush_turn_row()

            node_name = meta_ev.get("langgraph_node")
            if node_name and node_name != "model":
                continue

            if isinstance(msg, AIMessage):
                extra = getattr(msg, "additional_kwargs", None) or {}
                r_delta = extra.get("reasoning_content")
                if isinstance(r_delta, str) and r_delta:
                    if first_token_t is None:
                        first_token_t = time.perf_counter()
                    reasoning_chunks.append(r_delta)
                    if segments and segments[-1].get("type") == "reasoning":
                        segments[-1]["text"] += r_delta
                    else:
                        segments.append({"type": "reasoning", "text": r_delta})
                    yield {"type": "reasoning", "delta": r_delta}

                if isinstance(msg.content, str) and msg.content:
                    if first_token_t is None:
                        first_token_t = time.perf_counter()
                    chunks.append(msg.content)
                    if segments and segments[-1].get("type") == "text":
                        segments[-1]["text"] += msg.content
                    else:
                        segments.append({"type": "text", "text": msg.content})
                    yield {"type": "token", "delta": msg.content}

                meta = getattr(msg, "usage_metadata", None) or {}
                resp_meta = getattr(msg, "response_metadata", None) or {}
                tok_usage = resp_meta.get("token_usage") or {}
                if meta or tok_usage:
                    call_id = (
                        getattr(msg, "id", None)
                        or resp_meta.get("id")
                        or f"step-{meta_ev.get('langgraph_step', 0)}"
                    )
                    in_t = int(meta.get("input_tokens") or tok_usage.get("prompt_tokens") or 0)
                    out_t = int(meta.get("output_tokens") or tok_usage.get("completion_tokens") or 0)
                    details = meta.get("input_token_details") or {}
                    p_details = tok_usage.get("prompt_tokens_details") or {}
                    cached_t = int(
                        details.get("cache_read")
                        or p_details.get("cached_tokens")
                        or tok_usage.get("prompt_cache_hit_tokens")
                        or 0
                    )
                    prev_in, prev_out, prev_cached = usage_by_call.get(call_id, (0, 0, 0))
                    usage_by_call[call_id] = (
                        max(prev_in, in_t),
                        max(prev_out, out_t),
                        max(prev_cached, cached_t),
                    )

        while emitted_tools < len(tool_log):
            tc_item = tool_log[emitted_tools]
            segments.append({"type": "tool", "toolCall": tc_item})
            yield {"type": "tool_call", "toolCall": tc_item}
            emitted_tools += 1
        while emitted_blocks < len(blocks_log):
            yield {"type": "block", "block": blocks_log[emitted_blocks]}
            emitted_blocks += 1
        if pending_ui.get("planDirty"):
            yield {"type": "plan", "plan": pending_ui.get("plan") or []}
            pending_ui["planDirty"] = False

        cur_plan = pending_ui.get("plan")
        if isinstance(cur_plan, list) and cur_plan and all(s.get("status") == "done" for s in cur_plan):
            pending_ui["completedPlan"] = cur_plan
            async with async_session_factory() as plan_db:
                b_row = await plan_db.get(BotRow, target_chat_id)
                if b_row:
                    b_row.plan_json = None
                    await plan_db.commit()
            yield {"type": "plan", "plan": []}

        total_in = sum(v[0] for v in usage_by_call.values())
        total_out = sum(v[1] for v in usage_by_call.values())
        total_cached = sum(v[2] for v in usage_by_call.values())

        duration_ms = int((time.perf_counter() - t_stream_start) * 1000)
        gen_seconds = max(0.05, time.perf_counter() - (first_token_t or t_stream_start))
        est_out = total_out if total_out > 0 else max(1, len(chunks) + len(reasoning_chunks))
        tokens_per_sec = round(est_out / gen_seconds, 1)

        cleaned_segments = [
            seg
            for seg in segments
            if seg.get("type") not in ("text", "reasoning") or str(seg.get("text", "")).strip()
        ]
        text_parts = [str(s["text"]).strip() for s in cleaned_segments if s.get("type") == "text"]
        reply_text = "\n\n".join(text_parts).strip() or "Готово."
        reasoning_text = "".join(reasoning_chunks).strip() or None
        await record_usage(db, bot.id, model_id, total_in, total_out, total_cached)
        await _flush_turn_row(
            final_text=reply_text,
            mark_idle=True,
            reasoning_val=reasoning_text,
            tps_val=tokens_per_sec,
            dur_val=duration_ms,
        )
        if room is None:
            bot.status = "idle"
            bot.summary_status = _clean_summary(reply_text)
        saved = True

        async with async_session_factory() as doc_db:
            fresh_memory_files = await list_bot_files(doc_db, target_chat_id)
        yield {
            "type": "done",
            "assistantMessage": {
                "id": reply_id,
                "senderRole": "bot",
                "senderName": bot.name,
                "senderBadge": model_id,
                "senderColor": bot.avatar_color,
                "timestamp": reply_row.created_at.strftime("%H:%M") if reply_row.created_at else "",
                "content": reply_text,
                "reasoning": reasoning_text,
                "tokensPerSec": tokens_per_sec,
                "durationMs": duration_ms,
                "toolCalls": tool_log or None,
                "segments": cleaned_segments or None,
                "blocks": blocks_log or None,
                "approval": pending_ui.get("approval"),
                "secretRequest": pending_ui.get("secretRequest"),
                "completedPlan": pending_ui.get("completedPlan"),
            },
            "summaryStatus": bot.summary_status,
            "memoryFiles": fresh_memory_files,
        }
    finally:
        if not saved:
            async def _finalize_aborted() -> None:
                idx = emitted_tools
                while idx < len(tool_log):
                    segments.append({"type": "tool", "toolCall": tool_log[idx]})
                    idx += 1
                if segments or tool_log or blocks_log or chunks:
                    segments.append({"type": "text", "text": "*(остановлено пользователем)*"})
                    await _flush_turn_row(mark_idle=True)
                else:
                    async with async_session_factory() as clean_db:
                        await clean_db.execute(delete(MessageRow).where(MessageRow.id == reply_id))
                        b_row = await clean_db.get(BotRow, bot.id)
                        if b_row:
                            b_row.status = "idle"
                        await clean_db.commit()

            try:
                await asyncio.shield(_finalize_aborted())
            except Exception:
                pass
