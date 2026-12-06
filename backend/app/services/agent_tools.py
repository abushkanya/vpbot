"""Compact action-based LangChain tools for vpbot agents.

Toolset design:
- `bot_action`: SOUL, RULES, user bio, live plan, and goals (all backed by PostgreSQL).
- `memory_action`: unified long-term memory and topic notes in PostgreSQL.
- `run_command`, `console_open`, `console_action`, `console_close`: shell/SSH/PTY ops (added only when bot has allowed hosts).
- `browser_open`, `browser_action`, `browser_close`: Chromium/Firefox automation with screenshots, tab limits (warn at 5+, hard cap 10), and `fill_secret`.
- `web_search`: configured search provider lookup.
- `request_user`: unified secret prompts and rich interactive UI cards/forms/questions.
- `manage_automations`: CRUD for cron, webhook, and script automations.
- Conditional: `delegate_to_bot` (orchestrator/group), `admin_action` (orchestrator-only), `mcp_search` + `mcp_call` (when enabled MCPs attached).
"""

import asyncio
import json
import platform
import random
import re
import secrets
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

from langchain_core.messages import HumanMessage
from langchain_core.tools import tool
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import async_session_factory
from app.models import (
    BotRow,
    McpServerRow,
    MessageRow,
    PublishedAppRow,
    ServerHostRow,
    TriggerRuleRow,
    UserProfileRow,
    VaultSecretRow,
)
from app.routers.console import get_console_recent
from app.services.browser_manager import MAX_AGENT_TABS, WARN_AGENT_TABS, browser_manager
from app.services.guard import evaluate_command_safety
from app.services.llm import build_chat_model
from app.services.mcp_manager import build_langchain_tools_for_mcps, inspect_mcp_server
from app.services.pty_hub import is_safe_control_keys, pty_hub
from app.services.vault import ephemeral_secrets, vault_crypto
from app.services.workspace import (
    append_memory_entry,
    bot_workspace_dir,
    delete_bot_file,
    forget_memory_entries,
    list_bot_files,
    parse_topic_header,
    read_bot_file,
    sanitize_filename,
    search_bot_memory,
    write_bot_file,
)

_TEXT_ONLY_MODELS = (
    "deepseek-chat",
    "deepseek-reasoner",
    "deepseek-v3",
    "deepseek-r1",
    "deepseek-flash",
    "o1-mini",
    "o3-mini",
)

_AVATAR_SHAPES = (
    "ghost",
    "shield",
    "magnifier",
    "brain",
    "rocket",
    "cat",
    "star",
    "cloud",
    "witch-hat",
    "bunny",
    "lightbulb",
    "mug",
)
_AVATAR_COLORS = ("#60A5FA", "#34D399", "#A78BFA", "#F472B6", "#FBBF24", "#FB7185", "#94A3B8")


def is_vision_model(model_id: str) -> bool:
    """Return True if the active model accepts multimodal image_url content blocks."""
    m_low = (model_id or "").strip().lower()
    if not m_low:
        return False
    base = m_low.split("/")[-1]
    return not any(base == t or base.startswith(t + "-") for t in _TEXT_ONLY_MODELS)


async def run_local_command(command: str, cwd: str | None = None, timeout: int = 30) -> tuple[int, str]:
    """Execute a one-shot shell command on the local host (pwsh on Windows, bash/sh on POSIX)."""
    work_dir = cwd if cwd and Path(cwd).exists() else None
    if platform.system().lower().startswith("win"):
        proc = await asyncio.create_subprocess_exec(
            "pwsh",
            "-NoProfile",
            "-Command",
            command,
            cwd=work_dir,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
    else:
        proc = await asyncio.create_subprocess_shell(
            command,
            cwd=work_dir,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        proc.kill()
        return 124, f"Command timed out after {timeout}s"
    text = (stdout or b"").decode("utf-8", errors="replace").strip()
    return proc.returncode or 0, text[:6000]


def append_audit_log(bot: BotRow, message_id: str, entry: dict[str, Any]) -> None:
    """Append-only durable JSONL audit trail for every tool call."""
    try:
        audit_dir = settings.data_dir / "audit"
        audit_dir.mkdir(parents=True, exist_ok=True)
        audit_file = audit_dir / "tool_calls.jsonl"
        record = {
            "ts": datetime.now().isoformat(timespec="seconds"),
            "botId": bot.id,
            "botName": bot.name,
            "messageId": message_id,
            **entry,
        }
        with audit_file.open("a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
            f.flush()
    except Exception:
        pass


def _format_tabs(state: dict[str, Any]) -> str:
    tabs = state.get("tabs") or []
    active = state.get("activeTabId")
    if not tabs:
        return "(none)"
    return ", ".join(
        f"{t.get('id')}{'*' if t.get('id') == active else ''} ({str(t.get('title') or t.get('url') or '')[:28]})"
        for t in tabs
    )


async def build_bot_tools(
    db: AsyncSession,
    bot: BotRow,
    profile: UserProfileRow | None,
    user_text: str,
    allowed_servers: list[ServerHostRow],
    attached_mcps: list[McpServerRow],
    tool_log: list[dict[str, Any]],
    blocks_log: list[dict[str, Any]],
    pending_ui: dict[str, Any] | None = None,
    message_id: str = "",
    conversation_context: str = "",
    reply_chat_id: str | None = None,
    active_model_id: str = "",
) -> list[Any]:
    guard_mode = profile.guard_mode if profile and profile.guard_mode else "auto"
    effective_model = active_model_id or bot.model or ""
    if pending_ui is None:
        pending_ui = {"approval": None, "secretRequest": None}

    # Collect Vault secret values for redacting tool outputs before they reach LLM context
    _secret_values: list[str] = []
    try:
        v_rows = (await db.execute(select(VaultSecretRow))).scalars().all()
        for vr in v_rows:
            try:
                for val in vault_crypto.decrypt_dict(vr.payload_enc).values():
                    sv = str(val)
                    if len(sv) >= 6:
                        _secret_values.append(sv)
            except Exception:
                pass
    except Exception:
        pass

    def _scrub(text: str) -> str:
        out = text
        for sv in _secret_values:
            if sv in out:
                out = out.replace(sv, "[REDACTED]")
        return out

    def _log(tool_name: str, category: str, inp: str, out: str, dur_ms: int, status: str = "done") -> None:
        clean_out = _scrub(out)
        entry = {
            "id": f"tc-{int(time.time() * 1000)}-{len(tool_log)}",
            "tool": tool_name,
            "category": category,
            "input": _scrub(inp)[:400],
            "output": clean_out[:800],
            "durationMs": dur_ms,
            "status": status,
        }
        tool_log.append(entry)
        append_audit_log(bot, message_id, entry)

    def _resolve_server(name_or_host: str, *, fallback_first: bool = False) -> ServerHostRow | None:
        q = (name_or_host or "local").strip()
        q_low = q.lower()
        target = next(
            (
                s
                for s in allowed_servers
                if (s.is_local and q_low in ("local", "localhost", "vpbot-host", s.name.lower()))
                or s.name.lower() == q_low
                or s.id == q
                or s.host == q
                or q_low in s.name.lower()
            ),
            None,
        )
        if not target and fallback_first and allowed_servers:
            return allowed_servers[0]
        return target

    async def _guard_command(command: str, host_name: str, title_prefix: str) -> str | None:
        t0 = time.perf_counter()
        verdict = await evaluate_command_safety(
            db,
            command=command,
            user_intent=user_text,
            mode=guard_mode,
            fallback_model=effective_model or bot.model,
            conversation_context=conversation_context,
            host_name=host_name,
            workspace_dir=bot.workspace_dir or "",
        )
        dur = int((time.perf_counter() - t0) * 1000)
        if verdict["action"] == "block":
            err = f"BLOCKED by Guard ({verdict['risk']}): {verdict['reason']}"
            _log("guard.block", "ssh", command, err, dur, "error")
            return err
        if verdict["action"] == "approve":
            pending_ui["approval"] = {
                "id": f"apr-{int(time.time() * 1000)}",
                "title": f"{title_prefix} ({host_name})",
                "command": command,
                "host": host_name,
                "risk": verdict["risk"] if verdict["risk"] in ("medium", "high") else "medium",
                "reason": verdict["reason"],
                "status": "pending",
            }
            msg = (
                f"APPROVAL CARD SHOWN TO USER (Guard {verdict['risk']}): {verdict['reason']}. "
                f"Wait for the user to click Approve or Reject on the inline approval card for `{command}`."
            )
            _log("guard.approve", "ssh", command, msg, dur, "done")
            return msg
        return None

    async def _attach_browser_screenshot(text_out: str, *, full_page: bool = False) -> Any:
        res = await browser_manager.take_screenshot(bot.id, full_page=full_page)
        if not res.get("ok"):
            return f"{text_out}\n[Screenshot unavailable: {res.get('error', 'unknown')}]"
        note = (
            f"{text_out}\n"
            f"[Screenshot of \"{res['title']}\" ({'full page' if full_page else 'viewport 1280x800'}): "
            f"saved at {res['path']} — embed ![screenshot]({res['url']}) in chat if helpful]"
        )
        if res.get("base64") and is_vision_model(effective_model):
            return [
                {"type": "text", "text": note},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{res.get('mimeType', 'image/jpeg')};base64,{res['base64']}"},
                },
            ]
        return note

    # =========================================================================
    # 1. bot_action — self persona, bot rules, user bio, live plan, and goals
    # =========================================================================
    @tool
    async def bot_action(
        action: Literal[
            "read_soul",
            "write_soul",
            "read_rules",
            "write_rules",
            "update_user_about",
            "update_plan",
            "set_goal",
            "evaluate_goal",
        ],
        content: str = "",
        mode: str = "append",
        steps_json: str = "",
        title: str = "",
        criteria_csv: str = "",
    ) -> str:
        """Manage this bot's own SOUL, RULES, shared USER profile bio, live task plan checklist, and active Goal.

        Actions:
        - read_soul / write_soul(content): read or update this bot's SOUL (stored in PostgreSQL).
        - read_rules / write_rules(content): read or update this bot's per-bot RULES (stored in PostgreSQL).
        - update_user_about(content, mode='append'|'forget'|'replace'): update shared USER.md bio in Settings -> Профиль.
        - update_plan(steps_json): update live task checklist shown in UI. JSON array: [{"title":"...","status":"pending"|"in_progress"|"done"}] or "[]" to clear.
        - set_goal(title, criteria_csv): set active Goal with comma-separated acceptance criteria.
        - evaluate_goal(content): run Judge model against active Goal criteria using `content` as evidence summary.
        """
        t0 = time.perf_counter()

        if action == "read_soul":
            async with async_session_factory() as tool_db:
                text = await read_bot_file(tool_db, bot.id, "SOUL.md")
            out = text or "SOUL.md is empty."
            _log("bot.read_soul", "system", "", out[:400], int((time.perf_counter() - t0) * 1000))
            return out

        if action == "write_soul":
            clean = _scrub(content)
            try:
                async with async_session_factory() as tool_db:
                    info = await write_bot_file(tool_db, bot.id, "SOUL.md", clean, max_kb=bot.memory_limit_kb or 64)
                out = f"Saved {info['name']} ({len(clean)} chars)."
                _log("bot.write_soul", "system", f"{len(clean)} chars", out, int((time.perf_counter() - t0) * 1000))
                return out
            except Exception as exc:
                err = f"Write failed: {exc}"
                _log("bot.write_soul", "system", "", err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        if action == "read_rules":
            async with async_session_factory() as tool_db:
                text = await read_bot_file(tool_db, bot.id, "RULES.md")
            out = text or "RULES.md is empty."
            _log("bot.read_rules", "system", "", out[:400], int((time.perf_counter() - t0) * 1000))
            return out

        if action == "write_rules":
            clean = _scrub(content)
            try:
                async with async_session_factory() as tool_db:
                    info = await write_bot_file(tool_db, bot.id, "RULES.md", clean, max_kb=bot.memory_limit_kb or 64)
                out = f"Saved {info['name']} ({len(clean)} chars)."
                _log("bot.write_rules", "system", f"{len(clean)} chars", out, int((time.perf_counter() - t0) * 1000))
                return out
            except Exception as exc:
                err = f"Write failed: {exc}"
                _log("bot.write_rules", "system", "", err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        if action == "update_user_about":
            raw_clean = _scrub(content).strip()
            clean_one = " ".join(raw_clean.split()).strip()[:300]
            if not raw_clean:
                return "Empty content."
            async with async_session_factory() as tool_db:
                prof = await tool_db.get(UserProfileRow, 1)
                if not prof:
                    return "User profile not found."
                if not prof.allow_agents_to_edit_about:
                    out = "Permission denied: user disabled 'allowAgentsToEditAbout' in Settings."
                    _log("bot.update_user_about", "system", "", out, 0, "error")
                    return out
                current = (prof.about or "").rstrip()
                lines = current.splitlines() if current else []
                act_mode = (mode or "append").strip().lower()
                if act_mode == "replace":
                    if len(raw_clean) > 24000:
                        return "Cannot replace: 'About me' exceeds 24,000 char cap."
                    prof.about = raw_clean
                    await tool_db.commit()
                    out = f"Replaced USER profile bio ({len(raw_clean)} chars)."
                elif act_mode == "forget":
                    needle = clean_one.lower()
                    kept = [ln for ln in lines if needle not in ln.lower()]
                    removed_count = len(lines) - len(kept)
                    prof.about = "\n".join(kept)
                    await tool_db.commit()
                    out = f"Removed {removed_count} matching line(s) from USER profile bio."
                else:
                    if any(clean_one.lower() in ln.lower() for ln in lines):
                        return "Fact is already recorded in USER profile bio."
                    today = datetime.now().strftime("%Y-%m-%d")
                    bot_label = bot.name.replace("·", "-").strip()[:60]
                    new_line = f"- {today} · learned by {bot_label} · {clean_one}"
                    next_about = f"{current}\n{new_line}" if current else new_line
                    if len(next_about) > 24000:
                        return "Cannot append: 'About me' reached 24,000 char cap."
                    prof.about = next_about
                    await tool_db.commit()
                    out = f"Appended to USER profile bio: {new_line}"
            _log("bot.update_user_about", "system", f"{mode}: {clean_one[:120]}", out, int((time.perf_counter() - t0) * 1000))
            return out

        if action == "update_plan":
            raw_json = steps_json.strip() or content.strip()
            try:
                raw = json.loads(raw_json)
                if not isinstance(raw, list):
                    return "Invalid steps_json: expected a JSON array."
                normalized: list[dict[str, Any]] = []
                for idx, item in enumerate(raw[:12]):
                    if not isinstance(item, dict):
                        continue
                    step_title = str(item.get("title") or "").strip()
                    if not step_title:
                        continue
                    st = str(item.get("status") or "pending").strip().lower()
                    if st not in ("pending", "in_progress", "done"):
                        st = "pending"
                    step_obj: dict[str, Any] = {
                        "id": str(item.get("id") or f"p-{idx + 1}"),
                        "title": step_title[:160],
                        "status": st,
                    }
                    if item.get("assignee"):
                        step_obj["assignee"] = str(item["assignee"])[:60]
                    normalized.append(step_obj)
            except Exception as exc:
                return f"Invalid steps_json: {exc}"

            plan_chat_id = reply_chat_id or bot.id
            async with async_session_factory() as tool_db:
                b_row = await tool_db.get(BotRow, plan_chat_id)
                if b_row:
                    b_row.plan_json = json.dumps(normalized, ensure_ascii=False) if normalized else None
                    await tool_db.commit()
            pending_ui["plan"] = normalized
            pending_ui["planDirty"] = True
            done_n = sum(1 for s in normalized if s["status"] == "done")
            out = f"Plan updated ({done_n}/{len(normalized)} done)." if normalized else "Plan cleared."
            _log("bot.update_plan", "system", f"{len(normalized)} steps", out, int((time.perf_counter() - t0) * 1000))
            return out

        if action == "set_goal":
            g_title = (title or content).strip()
            if not g_title:
                return "Goal title is required."
            criteria = [
                {"id": f"c-{i + 1}", "text": c.strip(), "done": False}
                for i, c in enumerate((criteria_csv or "").split(","))
                if c.strip()
            ]
            goal_obj = {
                "title": g_title,
                "status": "active",
                "progress": 0,
                "judgeModel": effective_model or bot.model,
                "criteria": criteria,
            }
            async with async_session_factory() as tool_db:
                row = await tool_db.get(BotRow, bot.id)
                if row:
                    row.goal_json = json.dumps(goal_obj, ensure_ascii=False)
                    await tool_db.commit()
            bot.goal_json = json.dumps(goal_obj, ensure_ascii=False)
            out = f"Goal set: '{g_title}' ({len(criteria)} criteria)."
            _log("bot.set_goal", "system", g_title, out, int((time.perf_counter() - t0) * 1000))
            return out

        if action == "evaluate_goal":
            if not bot.goal_json:
                return "No active goal set for this bot."
            goal_obj = json.loads(bot.goal_json)
            criteria = goal_obj.get("criteria") or []
            evidence = (content or "").strip()
            judge_prompt = (
                "You are a strict Task Judge. Verify which goal acceptance criteria are genuinely satisfied "
                "based on the reported evidence. Return ONLY JSON: "
                '{"results": [{"id": "c-1", "done": true, "note": "..."}], "verdict": "..."}.\n'
                f"Goal: {goal_obj.get('title')}\n"
                f"Criteria: {json.dumps(criteria, ensure_ascii=False)}\n"
                f"Evidence:\n{evidence[:4000]}"
            )
            async with async_session_factory() as tool_db:
                judge_llm = await build_chat_model(tool_db, model_id=goal_obj.get("judgeModel") or effective_model or bot.model)
                resp = await judge_llm.ainvoke([HumanMessage(content=judge_prompt)])
                raw = resp.content if isinstance(resp.content, str) else str(resp.content)
                start, end = raw.find("{"), raw.rfind("}")
                verdict = raw
                if start != -1 and end > start:
                    try:
                        parsed = json.loads(raw[start : end + 1])
                        res_map = {r["id"]: bool(r.get("done")) for r in parsed.get("results", []) if "id" in r}
                        for c in criteria:
                            if c["id"] in res_map:
                                c["done"] = res_map[c["id"]]
                        done_cnt = sum(1 for c in criteria if c.get("done"))
                        goal_obj["progress"] = int((done_cnt / max(1, len(criteria))) * 100)
                        goal_obj["status"] = "done" if done_cnt == len(criteria) and criteria else "active"
                        verdict = parsed.get("verdict") or f"Judge verified {done_cnt}/{len(criteria)} criteria."
                        row = await tool_db.get(BotRow, bot.id)
                        if row:
                            row.goal_json = json.dumps(goal_obj, ensure_ascii=False)
                            await tool_db.commit()
                        bot.goal_json = json.dumps(goal_obj, ensure_ascii=False)
                    except Exception:
                        pass
            out = f"Judge evaluation: {verdict} (progress={goal_obj.get('progress', 0)}%)"
            _log("bot.evaluate_goal", "system", goal_obj.get("title", ""), out, int((time.perf_counter() - t0) * 1000))
            return out

        return f"Unknown bot_action '{action}'."

    # =========================================================================
    # 2. memory_action — unified long-term memory & topic notes (PostgreSQL)
    # =========================================================================
    @tool
    async def memory_action(
        action: Literal[
            "remember",
            "search",
            "list_topics",
            "read_topic",
            "write_topic",
            "forget",
            "delete_topic",
        ],
        fact: str = "",
        topic: str = "",
        query: str = "",
        content: str = "",
        aliases: str = "",
        until: str = "",
    ) -> str:
        """Read, search, remember, update, or forget long-term memory and topic notes (stored in PostgreSQL).

        Actions:
        - remember(fact, topic='', aliases='', until=''): append a dated, deduplicated bullet to MEMORY.md (if topic empty) or `<topic>.md` (optional comma-separated aliases and `until='YYYY-MM-DD'` expiry).
        - search(query): search across MEMORY.md and all topic notes (titles, aliases, and body).
        - list_topics(): list MEMORY.md and all topic notes with sizes and headers.
        - read_topic(topic='MEMORY.md'): read full content of a topic note or MEMORY.md.
        - write_topic(topic, content): create or replace a topic note (or MEMORY.md); supports YAML frontmatter (`title`, `description`, `aliases`).
        - forget(query, topic=''): remove lines matching `query` from MEMORY.md and topic notes (or a single topic).
        - delete_topic(topic): delete an obsolete topic note (SOUL.md, RULES.md, MEMORY.md are protected).
        """
        t0 = time.perf_counter()

        if action == "remember":
            alias_list = [a.strip() for a in aliases.split(",") if a.strip()] if aliases else []
            async with async_session_factory() as tool_db:
                res = await append_memory_entry(
                    tool_db,
                    bot.id,
                    fact=_scrub(fact or content),
                    topic=topic,
                    aliases=alias_list,
                    until=until,
                    max_kb=bot.memory_limit_kb or 64,
                )
            dur = int((time.perf_counter() - t0) * 1000)
            if not res.get("ok"):
                err = str(res.get("error", "Failed to save memory."))
                _log("memory.remember", "system", (fact or content)[:120], err, dur, "error")
                return err
            out = (
                f"Already remembered in {res['filename']}."
                if res.get("duplicate")
                else f"Saved to {res['filename']}: {res.get('line', '')}"
            )
            _log("memory.remember", "system", f"{res['filename']}: {(fact or content)[:100]}", out, dur)
            return out

        if action == "search":
            q = (query or fact or topic).strip()
            async with async_session_factory() as tool_db:
                hits = await search_bot_memory(tool_db, bot.id, query=q)
            dur = int((time.perf_counter() - t0) * 1000)
            out = (
                "\n".join(f"- [{h['file']}] {h['snippet']}" for h in hits)
                if hits
                else f"No memory matches for '{q}'."
            )
            _log("memory.search", "system", q, out[:400], dur)
            return out

        if action == "list_topics":
            async with async_session_factory() as tool_db:
                docs = await list_bot_files(tool_db, bot.id)
            mem_docs = [d for d in docs if d["name"].upper() not in ("SOUL.MD", "RULES.MD")]
            lines: list[str] = []
            for d in mem_docs:
                hdr = parse_topic_header(d["content"])
                meta = f" — {hdr['title']}" if hdr["title"] else ""
                also = f" (aliases: {', '.join(hdr['aliases'])})" if hdr["aliases"] else ""
                lines.append(f"- {d['name']} ({len(d['content'])} bytes){meta}{also}")
            out = "\n".join(lines) or "No memory notes yet."
            _log("memory.list_topics", "system", "", out[:400], int((time.perf_counter() - t0) * 1000))
            return out

        if action == "read_topic":
            target_name = sanitize_filename(topic or "MEMORY.md")
            if target_name.upper() in ("SOUL.MD", "RULES.MD"):
                return f"Use bot_action(action='read_{target_name.split('.')[0].lower()}') to read {target_name}."
            async with async_session_factory() as tool_db:
                text = await read_bot_file(tool_db, bot.id, target_name)
            out = text or f"Topic '{target_name}' is empty or does not exist."
            _log("memory.read_topic", "system", target_name, out[:400], int((time.perf_counter() - t0) * 1000))
            return out

        if action == "write_topic":
            if not topic.strip():
                return "Specify `topic` name (e.g. 'servers' or 'MEMORY.md')."
            target_name = sanitize_filename(topic)
            if target_name.upper() in ("SOUL.MD", "RULES.MD"):
                return f"Use bot_action(action='write_{target_name.split('.')[0].lower()}') to edit {target_name}."
            clean = _scrub(content)
            try:
                async with async_session_factory() as tool_db:
                    info = await write_bot_file(tool_db, bot.id, target_name, clean, max_kb=bot.memory_limit_kb or 64)
                out = f"Saved {info['name']} ({len(clean)} chars)."
                _log("memory.write_topic", "system", target_name, out, int((time.perf_counter() - t0) * 1000))
                return out
            except Exception as exc:
                err = f"Write failed: {exc}"
                _log("memory.write_topic", "system", target_name, err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        if action == "forget":
            q = (query or fact).strip()
            async with async_session_factory() as tool_db:
                res = await forget_memory_entries(tool_db, bot.id, query=q, filename=topic)
            dur = int((time.perf_counter() - t0) * 1000)
            if res.get("error"):
                _log("memory.forget", "system", q, res["error"], dur, "error")
                return res["error"]
            out = (
                f"Forgot {res['removed']} line(s)"
                + (f" from {', '.join(res['files'])}" if res["files"] else "")
                + "."
            )
            _log("memory.forget", "system", q, out, dur)
            return out

        if action == "delete_topic":
            if not topic.strip():
                return "Specify `topic` name to delete."
            async with async_session_factory() as tool_db:
                ok = await delete_bot_file(tool_db, bot.id, topic)
            out = (
                f"Deleted topic '{topic}'."
                if ok
                else f"Could not delete '{topic}' (not found or protected core document)."
            )
            _log("memory.delete_topic", "system", topic, out, int((time.perf_counter() - t0) * 1000), "done" if ok else "error")
            return out

        return f"Unknown memory_action '{action}'."

    # =========================================================================
    # 3. Browser tools — open, action (incl. screenshots, tabs, fill_secret), close
    # =========================================================================
    @tool
    async def browser_open(url: str, screenshot: bool = True) -> Any:
        """Open or navigate this bot's built-in Chromium/Firefox browser to a URL.
        By default attaches a visual screenshot (when supported by the model) plus page title, tabs, and text summary.
        """
        t0 = time.perf_counter()
        try:
            state = await browser_manager.open(bot.id, url=url, engine=bot.browser_engine, control="agent")
            text = await browser_manager.extract_text(bot.id, max_chars=4000)
            tabs_n = len(state.get("tabs") or [])
            out = (
                f"Opened {state['url']} ({state['title']}). "
                f"Tabs ({tabs_n}/{MAX_AGENT_TABS}): {_format_tabs(state)}.\n{text}"
            )
            _log("browser.open", "browser", url, f"{state['title']} ({tabs_n} tabs)", int((time.perf_counter() - t0) * 1000))
            if screenshot:
                return await _attach_browser_screenshot(out)
            return out
        except Exception as exc:
            err = f"Browser open error: {type(exc).__name__}: {exc}"
            _log("browser.open", "browser", url, err, int((time.perf_counter() - t0) * 1000), "error")
            return err

    @tool
    async def browser_action(
        action: Literal[
            "navigate",
            "new_tab",
            "select_tab",
            "close_tab",
            "snapshot",
            "click",
            "fill",
            "select",
            "press",
            "scroll",
            "wait",
            "extract",
            "eval",
            "screenshot",
            "fill_secret",
        ],
        url: str = "",
        tab_id: str = "",
        target: str = "",
        value: str = "",
        press_enter: bool = False,
        key: str = "",
        delta_y: int = 600,
        seconds: float = 2.0,
        expression: str = "",
        secret_ref: str = "",
        field_name: str = "",
        full_page: bool = False,
        screenshot: bool | None = None,
    ) -> Any:
        """Perform an action in this bot's browser.

        Actions:
        - navigate(url, screenshot=True): navigate current tab to URL (auto-attaches screenshot unless screenshot=False).
        - new_tab(url, screenshot=True): open a new tab (hard cap 10 tabs; warning at 5+ tabs — close unused tabs!).
        - select_tab(tab_id): switch active tab (e.g. 'tab-1').
        - close_tab(tab_id=''): close specified tab (or active tab if omitted).
        - snapshot(): return interactive accessibility tree with @e1, @e2... refs for clicking/filling.
        - click(target): click @eN ref, CSS selector, or visible text.
        - fill(target, value, press_enter=False): fill input/textarea (or select dropdown).
        - select(target, value): select dropdown option by value or label.
        - press(key): press keyboard key ('Enter', 'Tab', 'Escape', 'ArrowDown', etc.).
        - scroll(delta_y=600): scroll vertically (+ down, - up).
        - wait(seconds=2.0): wait 0.5..10s for dynamic content.
        - extract(): extract visible text and links from active tab.
        - eval(expression): evaluate JS expression (use only when visual/snapshot controls aren't sufficient).
        - screenshot(full_page=False): capture and visually inspect the active tab screenshot.
        - fill_secret(secret_ref, field_name, target): securely decrypt a permitted Vault/session secret server-side and fill it into a browser field without exposing the value.

        Tip: pass screenshot=True on click/fill/select/press/scroll/wait/select_tab/fill_secret to visually see the page right after the action.
        """
        t0 = time.perf_counter()

        if action == "navigate":
            if not url.strip():
                return "URL is required for action='navigate'."
            try:
                state = await browser_manager.navigate(bot.id, url.strip())
                text = await browser_manager.extract_text(bot.id, max_chars=3500)
                tabs_n = len(state.get("tabs") or [])
                out = (
                    f"Navigated to {state['url']} ({state['title']}). "
                    f"Tabs ({tabs_n}/{MAX_AGENT_TABS}): {_format_tabs(state)}.\n{text}"
                )
                _log("browser.navigate", "browser", url, f"{state['title']}", int((time.perf_counter() - t0) * 1000))
                if screenshot is not False:
                    return await _attach_browser_screenshot(out)
                return out
            except Exception as exc:
                err = f"Browser navigate error: {type(exc).__name__}: {exc}"
                _log("browser.navigate", "browser", url, err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        if action == "new_tab":
            target_url = url.strip() or "https://example.com"
            try:
                state = await browser_manager.new_tab(bot.id, url=target_url, max_tabs=MAX_AGENT_TABS)
                text = await browser_manager.extract_text(bot.id, max_chars=3000)
                tabs_n = len(state.get("tabs") or [])
                out = (
                    f"New tab {state['activeTabId']}: {state['url']} ({state['title']}). "
                    f"Tabs ({tabs_n}/{MAX_AGENT_TABS}): {_format_tabs(state)}.\n{text}"
                )
                if tabs_n >= WARN_AGENT_TABS:
                    out += (
                        f"\n⚠️ ВНИМАНИЕ ({tabs_n}/{MAX_AGENT_TABS} вкладок открыто): "
                        "Не трать вкладки впустую, если они не требуются — закрывай ненужные через "
                        "browser_action(action='close_tab', tab_id=...) или переиспользуй текущую вкладку через action='navigate'."
                    )
                _log("browser.new_tab", "browser", target_url, f"tab={state['activeTabId']} ({tabs_n}/{MAX_AGENT_TABS})", int((time.perf_counter() - t0) * 1000))
                if screenshot is not False:
                    return await _attach_browser_screenshot(out)
                return out
            except Exception as exc:
                err = f"Browser new_tab error: {exc}"
                _log("browser.new_tab", "browser", target_url, err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        if action == "select_tab":
            if not tab_id.strip():
                return "tab_id is required for action='select_tab'."
            try:
                state = await browser_manager.select_tab(bot.id, tab_id.strip())
                out = f"Switched to {state['activeTabId']}: {state['url']} ({state['title']}). Tabs: {_format_tabs(state)}"
                _log("browser.select_tab", "browser", tab_id, out, int((time.perf_counter() - t0) * 1000))
                if screenshot is True:
                    return await _attach_browser_screenshot(out)
                return out
            except Exception as exc:
                err = f"Browser select_tab error: {type(exc).__name__}: {exc}"
                _log("browser.select_tab", "browser", tab_id, err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        if action == "close_tab":
            try:
                tid = tab_id.strip()
                if not tid:
                    cur = await browser_manager.get_state(bot.id)
                    tid = str(cur.get("activeTabId") or "")
                if not tid:
                    return "No active browser tab to close."
                state = await browser_manager.close_tab(bot.id, tid)
                tabs_n = len(state.get("tabs") or [])
                out = (
                    f"Closed tab '{tid}'. Remaining tabs ({tabs_n}/{MAX_AGENT_TABS}): {_format_tabs(state)}"
                    if state.get("active")
                    else f"Closed last tab '{tid}'. Browser closed."
                )
                _log("browser.close_tab", "browser", tid, out, int((time.perf_counter() - t0) * 1000))
                return out
            except Exception as exc:
                err = f"Browser close_tab error: {type(exc).__name__}: {exc}"
                _log("browser.close_tab", "browser", tab_id, err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        if action == "snapshot":
            out = await browser_manager.snapshot_refs(bot.id)
            _log("browser.snapshot", "browser", "active_tab", out[:400], int((time.perf_counter() - t0) * 1000))
            if screenshot is True:
                return await _attach_browser_screenshot(out)
            return out

        if action == "click":
            if not target.strip():
                return "target is required for action='click'."
            out = await browser_manager.click_target(bot.id, target)
            status = "error" if out.startswith("Click failed") else "done"
            _log("browser.click", "browser", target, out, int((time.perf_counter() - t0) * 1000), status)
            if screenshot is True and status == "done":
                return await _attach_browser_screenshot(out)
            return out

        if action == "fill":
            if not target.strip():
                return "target is required for action='fill'."
            out = await browser_manager.fill_target(bot.id, target, value, press_enter=press_enter)
            status = "error" if out.startswith(("Fill failed", "Select failed")) else "done"
            _log("browser.fill", "browser", f"{target} = {value}", out, int((time.perf_counter() - t0) * 1000), status)
            if screenshot is True and status == "done":
                return await _attach_browser_screenshot(out)
            return out

        if action == "select":
            if not target.strip():
                return "target is required for action='select'."
            out = await browser_manager.select_option(bot.id, target, value)
            status = "error" if out.startswith(("Select failed", "No option")) else "done"
            _log("browser.select", "browser", f"{target} = {value}", out, int((time.perf_counter() - t0) * 1000), status)
            if screenshot is True and status == "done":
                return await _attach_browser_screenshot(out)
            return out

        if action == "press":
            k = key.strip() or value.strip()
            if not k:
                return "key is required for action='press'."
            out = await browser_manager.press_key(bot.id, k)
            _log("browser.press", "browser", k, out, int((time.perf_counter() - t0) * 1000))
            if screenshot is True:
                return await _attach_browser_screenshot(out)
            return out

        if action == "scroll":
            out = await browser_manager.scroll_page(bot.id, delta_y)
            _log("browser.scroll", "browser", str(delta_y), out, int((time.perf_counter() - t0) * 1000))
            if screenshot is True:
                return await _attach_browser_screenshot(out)
            return out

        if action == "wait":
            sec = max(0.5, min(10.0, float(seconds)))
            await asyncio.sleep(sec)
            text = await browser_manager.extract_text(bot.id, max_chars=2000)
            out = f"Waited {sec}s.\n{text}"
            _log("browser.wait", "browser", f"{sec}s", f"waited {sec}s", int((time.perf_counter() - t0) * 1000))
            if screenshot is True:
                return await _attach_browser_screenshot(out)
            return out

        if action == "extract":
            text = await browser_manager.extract_text(bot.id, max_chars=6000)
            _log("browser.extract", "browser", "active_tab", text[:400], int((time.perf_counter() - t0) * 1000))
            return text

        if action == "eval":
            expr = expression.strip()
            if not expr:
                return "expression is required for action='eval'."
            out = await browser_manager.eval_js(bot.id, expr)
            status = "error" if out.startswith("Eval error") else "done"
            _log("browser.eval", "browser", expr[:120], out[:400], int((time.perf_counter() - t0) * 1000), status)
            return out

        if action == "screenshot":
            res = await browser_manager.take_screenshot(bot.id, full_page=full_page)
            dur = int((time.perf_counter() - t0) * 1000)
            if not res.get("ok"):
                err = f"Screenshot failed: {res.get('error', 'unknown')}"
                _log("browser.screenshot", "browser", str(full_page), err, dur, "error")
                return err
            text_note = (
                f"Screenshot of \"{res['title']}\" at {res['pageUrl']} "
                f"({'full page' if full_page else 'viewport 1280x800'}). "
                f"Saved at {res['path']} — to show it to the user in chat, include ![screenshot]({res['url']})."
            )
            _log("browser.screenshot", "browser", res["pageUrl"][:120], res["url"], dur)
            if res.get("base64") and is_vision_model(effective_model):
                return [
                    {"type": "text", "text": text_note},
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{res.get('mimeType', 'image/jpeg')};base64,{res['base64']}"},
                    },
                ]
            return text_note

        if action == "fill_secret":
            ref_key = secret_ref.strip()
            if not ref_key or not field_name.strip() or not target.strip():
                return "secret_ref, field_name, and target are required for action='fill_secret'."
            payload: dict[str, Any] | None = None
            allowed_domains: list[str] = []

            ep = ephemeral_secrets.get_entry(bot.id, ref_key)
            if ep is not None:
                payload = ep["payload"]
                allowed_domains = ep["domains"]
            else:
                allowed_vault_ids = set(json.loads(bot.vault_ids_json or "[]"))
                async with async_session_factory() as tool_db:
                    row = (
                        await tool_db.execute(select(VaultSecretRow).where(VaultSecretRow.ref == ref_key))
                    ).scalar_one_or_none()
                if not row or row.id not in allowed_vault_ids:
                    err = f"Access denied: Vault secret '{secret_ref}' is not permitted for this bot."
                    _log("browser.fill_secret", "browser", f"{secret_ref}.{field_name} -> {target}", err, 0, "error")
                    return err
                payload = vault_crypto.decrypt_dict(row.payload_enc)
                allowed_domains = json.loads(row.domains_json or "[]")

            restricted = [d.strip().lower() for d in allowed_domains if d and d.strip().lower() not in ("any", "*")]
            if restricted:
                br_state = await browser_manager.get_state(bot.id)
                cur_host = (urlparse(str(br_state.get("url") or "")).hostname or "").lower()
                if not cur_host or not any(cur_host == d or cur_host.endswith(f".{d}") for d in restricted):
                    err = f"Domain mismatch: '{secret_ref}' is restricted to {restricted}, current browser host is '{cur_host or 'none'}'."
                    _log("browser.fill_secret", "browser", f"{secret_ref}.{field_name} -> {target}", err, 0, "error")
                    return err

            try:
                val = payload.get(field_name)
                if val is None:
                    return f"Field '{field_name}' not found in '{secret_ref}'. Available: {list(payload.keys())}"
                res = await browser_manager.fill_target(bot.id, target, str(val), press_enter=press_enter)
                safe_out = f"Filled '{target}' securely from {secret_ref}.{field_name}."
                _log(
                    "browser.fill_secret",
                    "browser",
                    f"{secret_ref}.{field_name} -> {target}",
                    safe_out,
                    int((time.perf_counter() - t0) * 1000),
                    "error" if res.startswith("Fill failed") else "done",
                )
                if res.startswith("Fill failed"):
                    return res
                if screenshot is True:
                    return await _attach_browser_screenshot(safe_out)
                return safe_out
            except Exception as exc:
                err = f"Vault fill failed: {type(exc).__name__}: {exc}"
                _log("browser.fill_secret", "browser", f"{secret_ref}.{field_name}", err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        return f"Unknown browser_action '{action}'."

    @tool
    async def browser_close() -> str:
        """Close this bot's browser instance to free RAM."""
        t0 = time.perf_counter()
        await browser_manager.close(bot.id)
        _log("browser.close", "browser", "", "Browser closed", int((time.perf_counter() - t0) * 1000))
        return "Browser closed."

    # =========================================================================
    # 4. web_search
    # =========================================================================
    @tool
    async def web_search(query: str, max_results: int = 6) -> str:
        """Search the web using the configured search provider (DuckDuckGo / Tavily / Brave / Serper / SearXNG) and return top titles, URLs, and snippets."""
        from app.services.web_search import run_web_search

        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            prof = await tool_db.get(UserProfileRow, 1)
            provider = (prof.search_provider or "duckduckgo") if prof else "duckduckgo"
            base_url = (prof.search_base_url or "") if prof else ""
            api_key = ""
            if prof and prof.search_api_key_enc:
                try:
                    api_key = vault_crypto.decrypt_text(prof.search_api_key_enc)
                except Exception:
                    api_key = ""
        out = await run_web_search(
            provider=provider,
            query=query,
            api_key=api_key,
            base_url=base_url,
            max_results=max_results,
        )
        dur = int((time.perf_counter() - t0) * 1000)
        status = "error" if out.startswith("Web search") and "failed:" in out else "done"
        _log("web.search", "browser", f"[{provider}] {query}", out[:500], dur, status)
        return out

    # =========================================================================
    # 5. request_user — secret requests + rich interactive UI blocks/cards
    # =========================================================================
    @tool
    def request_user(
        kind: Literal["secret", "questions", "form", "card", "chart", "servers", "folder", "media"],
        title: str = "",
        description: str = "",
        ref: str = "",
        fields_csv: str = "password",
        domain: str = "",
        subtitle: str = "",
        action_label: str = "Открыть",
        url: str = "",
        icon: str = "sparkles",
        payload_json: str = "",
    ) -> str:
        """Ask the user for credentials/input or render an interactive UI card/block in chat.

        Kinds:
        - secret(ref, title, description, fields_csv='password', domain=''): inline encrypted Vault prompt (raw values never enter LLM context).
        - card(title, subtitle, action_label='Открыть', url='', icon='sparkles'|'plane'|'globe'|'file'|'server'): clean Action Card for links, tickets, reports.
        - questions(payload_json): {"items":[{"id":"q1","question":"...","options":["A","B"],"multi":false,"allowCustom":true}]}
        - form(payload_json): {"title":"...","submitLabel":"Отправить","fields":[{"key":"k","label":"L","placeholder":"...","type":"text"}]}
        - chart(payload_json): {"title":"...","subtitle":"...","unit":"USD","points":[{"label":"18 Dec","value":447}]}
        - servers(payload_json): {"nodes":[{"name":"vps","host":"1.2.3.4","cpu":20,"ramUsed":"2/16 GB","diskUsed":"40/200 GB","diskPct":20,"status":"ok"}]}
        - folder(payload_json): {"rootPath":"/path","nodes":[{"name":"file.py","type":"file","size":"2 KB"}]}
        - media(payload_json): {"items":[{"kind":"image","url":"https://...","title":"..."}]}
        """
        t0 = time.perf_counter()

        if kind == "secret":
            raw_ref = (ref or title or "secret").strip()
            clean_ref = raw_ref if raw_ref.startswith("vault.") else f"vault.{raw_ref}"
            field_keys = [f.strip() for f in (fields_csv or "password").split(",") if f.strip()] or ["password"]
            fields = [
                {
                    "key": k,
                    "label": k.replace("_", " ").title(),
                    "isPassword": any(w in k.lower() for w in ("pass", "key", "token", "secret")),
                }
                for k in field_keys
            ]
            pending_ui["secretRequest"] = {
                "id": f"sec-{int(time.time() * 1000)}",
                "ref": clean_ref,
                "title": (title or clean_ref).strip(),
                "description": description.strip(),
                "targetDomain": domain.strip() or clean_ref,
                "domain": domain.strip() or None,
                "fields": fields,
                "status": "pending",
            }
            out = f"Shown secure Vault input prompt for '{clean_ref}' ({field_keys}). Wait for user submission."
            _log("user.request_secret", "system", clean_ref, out, int((time.perf_counter() - t0) * 1000))
            return out

        if kind == "card":
            if payload_json.strip():
                try:
                    blk = json.loads(payload_json)
                    if not isinstance(blk, dict):
                        return "Invalid payload_json for card: expected JSON object."
                    blk["type"] = "action_card"
                    blk.setdefault("id", f"blk-{int(time.time() * 1000)}-{len(blocks_log)}")
                except Exception as exc:
                    return f"Invalid payload_json: {exc}"
            else:
                valid_icons = {"globe", "plane", "file", "sparkles", "server"}
                blk = {
                    "type": "action_card",
                    "id": f"blk-{int(time.time() * 1000)}-{len(blocks_log)}",
                    "icon": icon if icon in valid_icons else "sparkles",
                    "title": title.strip() or "Результат",
                    "subtitle": (subtitle or description).strip(),
                    "actionLabel": action_label.strip() or "Открыть",
                    "url": url.strip() or None,
                }
            blocks_log.append(blk)
            out = f"Rendered action_card: {blk.get('title', '')}"
            _log("user.card", "system", str(blk.get("title", "")), out, int((time.perf_counter() - t0) * 1000))
            return out

        if kind in ("questions", "form", "chart", "servers", "folder", "media"):
            if not payload_json.strip():
                return f"payload_json is required for kind='{kind}'."
            try:
                data = json.loads(payload_json)
            except Exception as exc:
                return f"Invalid payload_json for kind='{kind}': {exc}"
            if not isinstance(data, dict):
                return f"Invalid payload_json for kind='{kind}': expected JSON object."
            data["type"] = kind
            data.setdefault("id", f"blk-{int(time.time() * 1000)}-{len(blocks_log)}")
            blocks_log.append(data)
            out = f"Rendered UI block type={kind}"
            _log(f"user.{kind}", "system", kind, out, int((time.perf_counter() - t0) * 1000))
            return out

        return f"Unknown request_user kind '{kind}'."

    # =========================================================================
    # 6. manage_automations — cron, webhook, and script automations
    # =========================================================================
    @tool
    async def manage_automations(
        action: Literal["list", "create_cron", "create_webhook", "create_script", "toggle", "delete"],
        name: str = "",
        cron_expr: str = "",
        slug: str = "",
        script_filename: str = "",
        script_code: str = "",
        interval_seconds: int = 300,
        prompt: str = "",
        target_bot_id: str = "",
        automation_id: str = "",
    ) -> str:
        """Manage vpbot automations (cron schedules, incoming webhooks, and polling script checks).

        Actions:
        - list(): list all configured automations.
        - create_cron(name, cron_expr, prompt, target_bot_id=''): 5-field cron like '0 9 * * *'.
        - create_webhook(name, slug, prompt, target_bot_id=''): POST /hooks/<slug> webhook with generated secret token.
        - create_script(name, script_filename, script_code, interval_seconds, prompt, target_bot_id=''): polling script (stdout 'DO NOT TRIGGER' or 'TRIGGER: <data>').
        - toggle(automation_id): enable or disable an automation.
        - delete(automation_id): delete an automation.
        """
        t0 = time.perf_counter()

        if action == "list":
            async with async_session_factory() as tool_db:
                rows = (await tool_db.execute(select(TriggerRuleRow))).scalars().all()
            lines = [
                f"- {r.id} | {r.name} | type={r.type} | schedule={r.schedule} | bot={r.bot_id} | enabled={r.enabled} | last={r.last_run}"
                for r in rows
            ]
            out = "\n".join(lines) if lines else "No automations configured yet."
            _log("automations.list", "system", "", out[:400], int((time.perf_counter() - t0) * 1000))
            return out

        if action == "create_cron":
            if not name.strip() or not cron_expr.strip() or not prompt.strip():
                return "name, cron_expr, and prompt are required for create_cron."
            tid = f"trg-{int(time.time() * 1000)}"
            async with async_session_factory() as tool_db:
                tool_db.add(
                    TriggerRuleRow(
                        id=tid,
                        name=name.strip(),
                        type="cron",
                        schedule=cron_expr.strip(),
                        bot_id=target_bot_id.strip() or bot.id,
                        prompt=prompt.strip(),
                        enabled=True,
                        last_run="Никогда",
                        last_status="ok",
                    )
                )
                await tool_db.commit()
            out = f"Created cron automation '{name.strip()}' (id={tid}, schedule='{cron_expr.strip()}')"
            _log("automations.create_cron", "system", f"{name} ({cron_expr})", out, int((time.perf_counter() - t0) * 1000))
            return out

        if action == "create_webhook":
            if not name.strip() or not slug.strip() or not prompt.strip():
                return "name, slug, and prompt are required for create_webhook."
            tid = f"trg-{int(time.time() * 1000)}"
            clean_slug = slug.strip().lstrip("/")
            endpoint = f"POST /{clean_slug}" if clean_slug.startswith("hooks/") else f"POST /hooks/{clean_slug}"
            wh_secret = secrets.token_urlsafe(24)
            async with async_session_factory() as tool_db:
                prof = await tool_db.get(UserProfileRow, 1)
                pub_url = (prof.public_url or "").strip().rstrip("/") if prof else ""
                tool_db.add(
                    TriggerRuleRow(
                        id=tid,
                        name=name.strip(),
                        type="webhook",
                        schedule=endpoint,
                        bot_id=target_bot_id.strip() or bot.id,
                        prompt=prompt.strip(),
                        enabled=True,
                        webhook_secret=wh_secret,
                        last_run="Никогда",
                        last_status="ok",
                    )
                )
                await tool_db.commit()
            slug_only = clean_slug[6:].lstrip("/") if clean_slug.startswith("hooks/") else clean_slug
            full_url = f"{pub_url}/hooks/{slug_only}?token={wh_secret}" if pub_url else f"{endpoint}?token={wh_secret}"
            out = f"Created webhook automation '{name.strip()}' (id={tid}, endpoint='{endpoint}', url='{full_url}', header='X-Webhook-Secret: {wh_secret}')"
            _log("automations.create_webhook", "system", endpoint, out, int((time.perf_counter() - t0) * 1000))
            return out

        if action == "create_script":
            if not name.strip() or not script_code.strip() or not prompt.strip():
                return "name, script_code, and prompt are required for create_script."
            safe_name = "".join(c for c in (script_filename or "check.py") if c.isalnum() or c in (".", "_", "-")) or "check.py"
            script_path = settings.triggers_dir / safe_name
            script_path.write_text(script_code, encoding="utf-8")
            tid = f"trg-{int(time.time() * 1000)}"
            sched = f"every {max(1, interval_seconds // 60)}m · {safe_name}"
            async with async_session_factory() as tool_db:
                tool_db.add(
                    TriggerRuleRow(
                        id=tid,
                        name=name.strip(),
                        type="event",
                        schedule=sched,
                        script_path=str(script_path),
                        interval_seconds=max(30, interval_seconds),
                        bot_id=target_bot_id.strip() or bot.id,
                        prompt=prompt.strip(),
                        enabled=True,
                        last_run="Ещё не запускался",
                        last_status="ok",
                    )
                )
                await tool_db.commit()
            out = f"Created script automation '{name.strip()}' (id={tid}, {sched}) at {script_path}"
            _log("automations.create_script", "system", safe_name, out, int((time.perf_counter() - t0) * 1000))
            return out

        if action == "toggle":
            aid = automation_id.strip()
            if not aid:
                return "automation_id is required for toggle."
            async with async_session_factory() as tool_db:
                trg = await tool_db.get(TriggerRuleRow, aid)
                if not trg:
                    return f"Automation '{aid}' not found."
                trg.enabled = not trg.enabled
                await tool_db.commit()
                state = "enabled" if trg.enabled else "disabled"
            out = f"Automation '{aid}' is now {state}."
            _log("automations.toggle", "system", aid, out, int((time.perf_counter() - t0) * 1000))
            return out

        if action == "delete":
            aid = automation_id.strip()
            if not aid:
                return "automation_id is required for delete."
            async with async_session_factory() as tool_db:
                res = await tool_db.execute(delete(TriggerRuleRow).where(TriggerRuleRow.id == aid))
                await tool_db.commit()
                if res.rowcount == 0:
                    return f"Automation '{aid}' not found."
            out = f"Deleted automation '{aid}'."
            _log("automations.delete", "system", aid, out, int((time.perf_counter() - t0) * 1000))
            return out

        return f"Unknown manage_automations action '{action}'."

    tools_list: list[Any] = [
        bot_action,
        memory_action,
        browser_open,
        browser_action,
        browser_close,
        web_search,
        request_user,
        manage_automations,
    ]

    # =========================================================================
    # 7. Shell & Console tools (ONLY when bot has allowed hosts)
    # =========================================================================
    if allowed_servers:

        @tool
        async def run_command(command: str, host_name: str = "local") -> str:
            """Execute a one-shot shell command (bash on Linux / pwsh on Windows / SSH on remote hosts) on an allowed host. Guarded by Auto/Strict Guard policy."""
            t0 = time.perf_counter()
            blocked = await _guard_command(command, host_name, "Выполнить команду на")
            if blocked is not None:
                return blocked

            target = _resolve_server(host_name, fallback_first=False)
            if not target:
                err = f"Host '{host_name}' is not in this bot's allowed server list."
                _log("host.run", "ssh", f"{host_name}: {command}", err, 0, "error")
                return err

            if target.is_local:
                code, output = await run_local_command(command, cwd=bot.workspace_dir)
                dur = int((time.perf_counter() - t0) * 1000)
                res = _scrub(f"[exit {code}]\n{output}" if output else f"[exit {code}]")
                _log("host.run", "ssh", f"{target.name}: {command}", res, dur, "done" if code == 0 else "error")
                return res

            from app.services.ssh_manager import run_ssh_command

            code, output = await run_ssh_command(target, command)
            dur = int((time.perf_counter() - t0) * 1000)
            res = _scrub(f"[exit {code}]\n{output}" if output else f"[exit {code}]")
            _log("ssh.run", "ssh", f"{target.name}: {command}", res, dur, "done" if code == 0 else "error")
            return res

        @tool
        async def console_open(server_name: str = "local") -> str:
            """Open a persistent stateful interactive bash/SSH PTY session on an allowed host (shared live with the user's Console tab)."""
            t0 = time.perf_counter()
            target = _resolve_server(server_name, fallback_first=True)
            if not target:
                return "No allowed hosts."
            try:
                sess = await pty_hub.open_session(bot.id, target, cwd=bot.workspace_dir, control="agent")
                out = f"Opened shared interactive PTY session '{sess.session_id}' on {target.name} (cwd={bot.workspace_dir}). The user can watch or take over in the Console tab."
                _log("console.open", "ssh", target.name, out, int((time.perf_counter() - t0) * 1000))
                return out
            except Exception as exc:
                err = f"Failed to open PTY: {exc}"
                _log("console.open", "ssh", target.name, err, int((time.perf_counter() - t0) * 1000), "error")
                return err

        @tool
        async def console_action(
            action: Literal["write", "send_keys", "read"],
            server_name: str = "local",
            command: str = "",
            keys: str = "",
            wait_seconds: float = 1.2,
            max_lines: int = 40,
        ) -> str:
            """Interact with a shared persistent PTY console session.

            Actions:
            - write(command, server_name='local', wait_seconds=1.2): type a command + Enter (stateful: cd, env vars persist; Guard-checked).
            - send_keys(keys, server_name='local', wait_seconds=0.8): send raw keystrokes/control keys without auto-newline (e.g. 'ctrl+c', 'ctrl+d', 'ctrl+z', 'esc', 'tab', 'enter', 'up', 'down', 'left', 'right', 'q', 'y enter').
            - read(server_name='local', max_lines=40): read recent output lines from the console.
            """
            t0 = time.perf_counter()
            target = _resolve_server(server_name, fallback_first=True)
            if not target:
                return "No allowed hosts."

            if action == "write":
                if not command.strip():
                    return "command is required for action='write'."
                blocked = await _guard_command(command, server_name, "Выполнить в консоли")
                if blocked is not None:
                    return blocked
                try:
                    out = _scrub(await pty_hub.send_command(bot.id, target, command, cwd=bot.workspace_dir, wait_seconds=wait_seconds))
                    _log("console.write", "ssh", f"{target.name}: {command}", out[:500], int((time.perf_counter() - t0) * 1000))
                    return out
                except Exception as exc:
                    err = f"PTY write error: {exc}"
                    _log("console.write", "ssh", command, err, int((time.perf_counter() - t0) * 1000), "error")
                    return err

            if action == "send_keys":
                key_input = keys if keys else command
                if not key_input:
                    return "keys is required for action='send_keys' (e.g. 'ctrl+c', 'esc', 'q', 'down enter')."
                if not is_safe_control_keys(key_input):
                    blocked = await _guard_command(key_input, server_name, "Отправить клавиши в консоль")
                    if blocked is not None:
                        return blocked
                try:
                    out = _scrub(await pty_hub.send_keys(bot.id, target, key_input, wait_seconds=wait_seconds))
                    _log("console.send_keys", "ssh", f"{target.name}: {key_input}", out[:500], int((time.perf_counter() - t0) * 1000))
                    return out
                except Exception as exc:
                    err = f"PTY send_keys error: {exc}"
                    _log("console.send_keys", "ssh", key_input, err, int((time.perf_counter() - t0) * 1000), "error")
                    return err

            if action == "read":
                cap = max(5, min(120, int(max_lines)))
                pty_out = pty_hub.read_recent(bot.id, target.id, max_lines=cap)
                fallback_out = get_console_recent(target.id, max_lines=cap)
                out = _scrub(pty_out if not pty_out.startswith("(no active") else fallback_out)
                _log("console.read", "ssh", target.name, out[:400], int((time.perf_counter() - t0) * 1000))
                return f"Recent interactive console ({target.name}):\n{out}"

            return f"Unknown console_action '{action}'."

        @tool
        def console_close(server_name: str = "local") -> str:
            """Close the shared interactive bash/SSH PTY session on a host."""
            t0 = time.perf_counter()
            target = _resolve_server(server_name, fallback_first=True)
            if not target:
                return "No allowed hosts."
            closed = pty_hub.close_session(bot.id, target.id)
            out = f"Closed interactive PTY on {target.name}." if closed else f"No active PTY on {target.name}."
            _log("console.close", "ssh", target.name, out, int((time.perf_counter() - t0) * 1000))
            return out

        tools_list.extend([run_command, console_open, console_action, console_close])

    # =========================================================================
    # 8. Delegation (orchestrator or group rooms)
    # =========================================================================
    if bot.kind == "group" or bot.is_orchestrator:
        effective_reply_chat_id = reply_chat_id or bot.id

        @tool
        async def delegate_to_bot(
            target_bot: str,
            task: str,
            wake_on_reply: bool = True,
            wait: bool = False,
        ) -> str:
            """Delegate a task to another bot (by exact ID or name).
            wait=False (default) is fire-and-forget so chat never freezes; wake_on_reply=True wakes this bot when the target finishes.
            """
            from app.services.runs import run_delegated_task

            t0 = time.perf_counter()
            key = target_bot.strip().lower()
            clean_task = task.strip()
            if not key or not clean_task:
                return "Both target_bot and task are required."
            async with async_session_factory() as tool_db:
                all_b = (await tool_db.execute(select(BotRow))).scalars().all()
                target = next((b for b in all_b if b.id.lower() == key or b.name.lower() == key), None)
                if not target:
                    target = next(
                        (
                            b
                            for b in all_b
                            if b.id != bot.id and (key in b.name.lower() or b.name.lower() in key)
                        ),
                        None,
                    )
                if not target:
                    avail = ", ".join(f"{b.name} ({b.id})" for b in all_b if b.id != bot.id) or "none"
                    out = f"Bot '{target_bot}' not found. Available bots: {avail}"
                    _log("orchestrator.delegate_to_bot", "system", target_bot, out, 0, "error")
                    return out
                if target.id == bot.id:
                    return "Cannot delegate to yourself."
                if target.kind == "group":
                    return f"'{target.name}' is a group room; delegate to a single agent bot instead."
                target_id, target_name = target.id, target.name

            out = await run_delegated_task(
                from_bot_id=bot.id,
                from_bot_name=bot.name,
                reply_chat_id=effective_reply_chat_id,
                target_id=target_id,
                task=clean_task,
                wait=wait,
                wake_on_reply=wake_on_reply,
            )
            dur = int((time.perf_counter() - t0) * 1000)
            mode_tag = "wait" if wait else ("async+wake" if wake_on_reply else "async")
            _log("orchestrator.delegate_to_bot", "system", f"{target_name} ({mode_tag}): {clean_task[:120]}", out[:800], dur)
            return out[:8000]

        tools_list.append(delegate_to_bot)

    # =========================================================================
    # 9. Orchestrator-only admin_action (bots, rooms, global rules, MCPs, apps)
    # =========================================================================
    if bot.is_orchestrator:

        @tool
        async def admin_action(
            action: Literal[
                "list_bots",
                "create_bot",
                "update_bot",
                "delete_bot",
                "create_room",
                "update_global_rules",
                "list_mcps",
                "configure_mcp",
                "update_mcp_description",
                "publish_site",
            ],
            target: str = "",
            name: str = "",
            new_name: str = "",
            role: str = "",
            model: str = "",
            workspace_dir: str = "",
            allow_local_host: bool = True,
            server_names: str = "",
            mcp_names: str = "",
            vault_refs: str = "",
            soul_md: str = "",
            rules_md: str = "",
            is_orchestrator: str = "",
            avatar_shape: str = "",
            avatar_color: str = "",
            member_names: str = "",
            rule_text: str = "",
            mode: str = "append",
            endpoint: str = "",
            transport: str = "http",
            description: str = "",
            auth_type: str = "none",
            attach_to_me: bool = True,
            domain: str = "",
            port: int = 8080,
            app_type: str = "web",
            server_name: str = "vpbot-host",
        ) -> str:
            """Orchestrator administration over vpbot bots, group rooms, global rules, MCP servers, and published sites.

            Actions:
            - list_bots(): list all bots and rooms with IDs, models, and permissions.
            - create_bot(name, role, model='', workspace_dir='', allow_local_host=True, server_names='', mcp_names='', vault_refs='', soul_md='', rules_md='', is_orchestrator='false', avatar_shape='', avatar_color='')
            - update_bot(target, new_name='', role='', model='', workspace_dir='', server_names='', mcp_names='', vault_refs='', soul_md='', rules_md='', is_orchestrator='', avatar_shape='', avatar_color=''): pass 'NONE' to clear a permission list.
            - delete_bot(target): delete bot/room by name or ID (cannot delete self).
            - create_room(name, role, member_names, workspace_dir=''): create multi-agent room with comma-separated member names.
            - update_global_rules(rule_text, mode='append'|'remove'|'replace'): edit global RULES in Settings -> Профиль.
            - list_mcps(): list all configured MCP servers and attachment status.
            - configure_mcp(name, endpoint, transport='http'|'sse'|'stdio', description='', auth_type='none'|'oauth'|'headers'|'env', attach_to_me=True)
            - update_mcp_description(target, description): improve description of an MCP server.
            - publish_site(name, domain, port=8080, app_type='web', server_name='vpbot-host'): register site/API in Published Apps.
            """
            t0 = time.perf_counter()

            if action == "list_bots":
                async with async_session_factory() as tool_db:
                    rows = (await tool_db.execute(select(BotRow))).scalars().all()
                lines = [
                    f"- {b.id} | {b.name} ({b.kind}) | model={b.model} | orch={b.is_orchestrator} | ws={b.workspace_dir} | servers={b.server_ids_json} | mcps={b.mcp_ids_json} | vault={b.vault_ids_json}"
                    for b in rows
                ]
                out = "\n".join(lines) if lines else "No bots found."
                _log("admin.list_bots", "system", "", out[:400], int((time.perf_counter() - t0) * 1000))
                return out

            if action == "create_bot":
                if not name.strip():
                    return "name is required for create_bot."
                bid = f"bot-{int(time.time() * 1000)}"
                ws = Path(workspace_dir).expanduser() if workspace_dir.strip() else bot_workspace_dir(bid)
                ws.mkdir(parents=True, exist_ok=True)
                chosen_shape = avatar_shape.strip().lower()
                if chosen_shape not in _AVATAR_SHAPES:
                    chosen_shape = random.choice(_AVATAR_SHAPES)
                chosen_color = avatar_color.strip()
                if not re.match(r"^#[0-9a-fA-F]{6}$", chosen_color):
                    chosen_color = random.choice(_AVATAR_COLORS)
                make_orch = is_orchestrator.strip().lower() == "true"

                mcp_ids: list[str] = []
                server_ids: list[str] = ["srv-local"] if allow_local_host else []
                vault_ids: list[str] = []
                async with async_session_factory() as tool_db:
                    if server_names.strip():
                        wanted_s = {n.strip().lower() for n in server_names.split(",") if n.strip()}
                        all_s = (await tool_db.execute(select(ServerHostRow))).scalars().all()
                        for s in all_s:
                            if (s.name.lower() in wanted_s or s.id.lower() in wanted_s) and s.id not in server_ids:
                                server_ids.append(s.id)
                    if mcp_names.strip():
                        wanted_m = {n.strip().lower() for n in mcp_names.split(",") if n.strip()}
                        all_m = (await tool_db.execute(select(McpServerRow))).scalars().all()
                        mcp_ids = [m.id for m in all_m if m.name.lower() in wanted_m or m.id.lower() in wanted_m]
                    if vault_refs.strip():
                        wanted_v = {n.strip().lower() for n in vault_refs.split(",") if n.strip()}
                        all_v = (await tool_db.execute(select(VaultSecretRow))).scalars().all()
                        vault_ids = [v.id for v in all_v if v.ref.lower() in wanted_v or v.id.lower() in wanted_v]

                    initials = "".join(w[0].upper() for w in name.strip().split()[:2]) or "B"
                    new_bot = BotRow(
                        id=bid,
                        name=name.strip(),
                        kind="single",
                        is_orchestrator=make_orch,
                        avatar_text=initials,
                        avatar_shape=chosen_shape,
                        avatar_color=chosen_color,
                        role=role.strip() or "Specialist Agent",
                        summary_status="Создан оркестратором",
                        model=model.strip() or bot.model,
                        provider_id=bot.provider_id,
                        status="idle",
                        workspace_dir=str(ws),
                        server_ids_json=json.dumps(server_ids),
                        mcp_ids_json=json.dumps(mcp_ids),
                        vault_ids_json=json.dumps(vault_ids),
                    )
                    tool_db.add(new_bot)
                    await tool_db.flush()
                    await write_bot_file(tool_db, bid, "SOUL.md", soul_md or f"# {name.strip()}\n\nRole: {role.strip()}\n", commit=False)
                    await write_bot_file(tool_db, bid, "RULES.md", rules_md or "# Bot Rules\n\n- Follow global RULES.md.\n", commit=False)
                    await write_bot_file(tool_db, bid, "MEMORY.md", "# Long-Term Memory\n\n", commit=False)
                    tool_db.add(
                        MessageRow(
                            id=f"init-{int(time.time() * 1000)}",
                            bot_id=bid,
                            sender_role="system",
                            sender_name=bot.name,
                            content=f"Бот «{new_bot.name}» создан оркестратором ({new_bot.model}).",
                        )
                    )
                    await tool_db.commit()
                    created_name, created_model = new_bot.name, new_bot.model
                out = f"Created bot '{created_name}' (id={bid}, model={created_model}, servers={len(server_ids)}, mcps={len(mcp_ids)}, vault={len(vault_ids)})"
                _log("admin.create_bot", "system", name, out, int((time.perf_counter() - t0) * 1000))
                return out

            if action == "update_bot":
                key = (target or name).strip().lower()
                if not key:
                    return "target (bot name or ID) is required for update_bot."
                async with async_session_factory() as tool_db:
                    all_bots = (await tool_db.execute(select(BotRow))).scalars().all()
                    t_bot = next((b for b in all_bots if b.id.lower() == key or b.name.lower() == key), None)
                    if not t_bot:
                        return f"Bot '{target or name}' not found."
                    if new_name.strip():
                        t_bot.name = new_name.strip()
                    if role.strip():
                        t_bot.role = role.strip()
                    if model.strip():
                        t_bot.model = model.strip()
                    if workspace_dir.strip():
                        ws = Path(workspace_dir).expanduser()
                        ws.mkdir(parents=True, exist_ok=True)
                        t_bot.workspace_dir = str(ws)
                    if is_orchestrator.strip().lower() in ("true", "false"):
                        t_bot.is_orchestrator = is_orchestrator.strip().lower() == "true"
                    if avatar_shape.strip().lower() in _AVATAR_SHAPES:
                        t_bot.avatar_shape = avatar_shape.strip().lower()
                    if re.match(r"^#[0-9a-fA-F]{6}$", avatar_color.strip()):
                        t_bot.avatar_color = avatar_color.strip()
                    if server_names.strip():
                        if server_names.strip().upper() == "NONE":
                            t_bot.server_ids_json = "[]"
                        else:
                            wanted = {n.strip().lower() for n in server_names.split(",") if n.strip()}
                            all_s = (await tool_db.execute(select(ServerHostRow))).scalars().all()
                            t_bot.server_ids_json = json.dumps([s.id for s in all_s if s.name.lower() in wanted or s.id.lower() in wanted])
                    if mcp_names.strip():
                        if mcp_names.strip().upper() == "NONE":
                            t_bot.mcp_ids_json = "[]"
                        else:
                            wanted = {n.strip().lower() for n in mcp_names.split(",") if n.strip()}
                            all_m = (await tool_db.execute(select(McpServerRow))).scalars().all()
                            t_bot.mcp_ids_json = json.dumps([m.id for m in all_m if m.name.lower() in wanted or m.id.lower() in wanted])
                    if vault_refs.strip():
                        if vault_refs.strip().upper() == "NONE":
                            t_bot.vault_ids_json = "[]"
                        else:
                            wanted = {n.strip().lower() for n in vault_refs.split(",") if n.strip()}
                            all_v = (await tool_db.execute(select(VaultSecretRow))).scalars().all()
                            t_bot.vault_ids_json = json.dumps([v.id for v in all_v if v.ref.lower() in wanted or v.id.lower() in wanted])
                    if soul_md.strip():
                        await write_bot_file(tool_db, t_bot.id, "SOUL.md", soul_md, commit=False)
                    if rules_md.strip():
                        await write_bot_file(tool_db, t_bot.id, "RULES.md", rules_md, commit=False)
                    await tool_db.commit()
                    t_name, t_id = t_bot.name, t_bot.id
                out = f"Updated bot '{t_name}' (id={t_id})."
                _log("admin.update_bot", "system", target or name, out, int((time.perf_counter() - t0) * 1000))
                return out

            if action == "delete_bot":
                key = (target or name).strip().lower()
                if not key:
                    return "target (bot name or ID) is required for delete_bot."
                async with async_session_factory() as tool_db:
                    all_bots = (await tool_db.execute(select(BotRow))).scalars().all()
                    t_bot = next((b for b in all_bots if b.id.lower() == key or b.name.lower() == key), None)
                    if not t_bot:
                        return f"Bot '{target or name}' not found."
                    if t_bot.id == bot.id:
                        return "Cannot delete self."
                    t_name = t_bot.name
                    await tool_db.delete(t_bot)
                    await tool_db.commit()
                out = f"Deleted bot '{t_name}'."
                _log("admin.delete_bot", "system", target or name, out, int((time.perf_counter() - t0) * 1000))
                return out

            if action == "create_room":
                if not name.strip():
                    return "name is required for create_room."
                gid = f"grp-{int(time.time() * 1000)}"
                ws = Path(workspace_dir).expanduser() if workspace_dir.strip() else bot_workspace_dir(gid)
                ws.mkdir(parents=True, exist_ok=True)
                colors = ["#60A5FA", "#34D399", "#F472B6", "#FBBF24", "#A78BFA"]
                shapes = ["brain", "rocket", "shield", "cat", "star"]
                async with async_session_factory() as tool_db:
                    all_single = (await tool_db.execute(select(BotRow).where(BotRow.kind == "single"))).scalars().all()
                    by_name = {b.name.strip().lower(): b for b in all_single}
                    by_id = {b.id: b for b in all_single}
                    members = []
                    for idx, raw_m in enumerate([x.strip() for x in member_names.split(",") if x.strip()]):
                        matched = by_id.get(raw_m) or by_name.get(raw_m.lower())
                        if matched:
                            members.append(
                                {
                                    "id": matched.id,
                                    "name": matched.name,
                                    "role": matched.role,
                                    "model": matched.model,
                                    "color": "text-zinc-800",
                                    "avatarShape": matched.avatar_shape,
                                    "avatarColor": matched.avatar_color,
                                }
                            )
                        else:
                            members.append(
                                {
                                    "name": raw_m,
                                    "role": role.strip(),
                                    "model": bot.model,
                                    "color": "text-zinc-800",
                                    "avatarShape": shapes[idx % len(shapes)],
                                    "avatarColor": colors[idx % len(colors)],
                                }
                            )
                    first_id = next((m.get("id") for m in members if m.get("id")), None)
                    grp = BotRow(
                        id=gid,
                        name=name.strip(),
                        kind="group",
                        avatar_text="GR",
                        role=role.strip() or "Мультиагентная комната",
                        summary_status=f"Комната · {len(members)} участн.",
                        model=bot.model,
                        provider_id=bot.provider_id,
                        status="idle",
                        workspace_dir=str(ws),
                        members_json=json.dumps(members, ensure_ascii=False),
                        room_bulletin=f"Миссия комнаты: {role.strip()}",
                        room_responder_json=json.dumps(
                            {"kind": "member", "botId": first_id} if first_id else {"kind": "everyone"},
                            ensure_ascii=False,
                        ),
                        server_ids_json=json.dumps(["srv-local"]),
                        mcp_ids_json="[]",
                        vault_ids_json="[]",
                    )
                    tool_db.add(grp)
                    await tool_db.flush()
                    await write_bot_file(tool_db, gid, "SOUL.md", f"# {name.strip()}\n\nGroup room mission: {role.strip()}\n", commit=False)
                    await write_bot_file(tool_db, gid, "RULES.md", "# Room Rules\n\n- Collaborate concisely.\n", commit=False)
                    await write_bot_file(tool_db, gid, "MEMORY.md", "# Shared Room Memory\n\n", commit=False)
                    tool_db.add(
                        MessageRow(
                            id=f"init-{int(time.time() * 1000)}",
                            bot_id=gid,
                            sender_role="system",
                            sender_name=bot.name,
                            content=f"Комната «{grp.name}» создана. Рабочая папка: `{ws}`.",
                        )
                    )
                    await tool_db.commit()
                    grp_name = grp.name
                out = f"Created group room '{grp_name}' (id={gid}, members={[m['name'] for m in members]})"
                _log("admin.create_room", "system", name, out, int((time.perf_counter() - t0) * 1000))
                return out

            if action == "update_global_rules":
                clean = rule_text.strip()
                if not clean:
                    return "rule_text is required for update_global_rules."
                async with async_session_factory() as tool_db:
                    prof = await tool_db.get(UserProfileRow, 1)
                    if not prof:
                        return "User profile not found."
                    current = (prof.global_rules or "").rstrip()
                    lines = current.splitlines() if current else []
                    act_mode = (mode or "append").strip().lower()
                    if act_mode == "remove":
                        needle = clean.lower()
                        kept = [ln for ln in lines if needle not in ln.lower()]
                        prof.global_rules = "\n".join(kept)
                        out = f"Removed {len(lines) - len(kept)} matching line(s) from global RULES."
                    elif act_mode == "replace":
                        prof.global_rules = clean
                        out = f"Replaced global RULES ({len(clean)} chars)."
                    else:
                        if any(clean.lower() in ln.lower() for ln in lines):
                            return "Rule already present in global RULES."
                        line = clean if clean.startswith("-") else f"- {clean}"
                        prof.global_rules = f"{current}\n{line}" if current else line
                        out = f"Appended rule to global RULES: {line}"
                    await tool_db.commit()
                _log("admin.update_global_rules", "system", f"{mode}: {clean[:120]}", out, int((time.perf_counter() - t0) * 1000))
                return out

            if action == "list_mcps":
                async with async_session_factory() as tool_db:
                    rows = (await tool_db.execute(select(McpServerRow))).scalars().all()
                    fresh_bot = await tool_db.get(BotRow, bot.id)
                    cur_ids = set(json.loads((fresh_bot.mcp_ids_json if fresh_bot else bot.mcp_ids_json) or "[]"))
                out = "\n".join(
                    f"- {r.name} | {r.transport} | {r.endpoint} | status={r.status} | tools={r.tools_count} | attached={r.id in cur_ids}"
                    for r in rows
                ) or "No MCP servers configured yet."
                _log("admin.list_mcps", "mcp", "", out, int((time.perf_counter() - t0) * 1000))
                return out

            if action == "configure_mcp":
                srv_title = (name or target).strip()
                if not srv_title or not endpoint.strip():
                    return "name and endpoint are required for configure_mcp."
                async with async_session_factory() as tool_db:
                    existing = (
                        await tool_db.execute(select(McpServerRow).where(McpServerRow.name == srv_title))
                    ).scalar_one_or_none()
                    if existing:
                        row = existing
                        row.endpoint = endpoint.strip()
                        row.transport = transport
                        if description:
                            row.description = description
                        if auth_type and auth_type != "none":
                            row.auth_type = auth_type
                    else:
                        row = McpServerRow(
                            id=f"mcp-{int(time.time() * 1000)}",
                            name=srv_title,
                            description=description or f"Configured by {bot.name}",
                            category="Продуктивность",
                            transport=transport,
                            auth_type=auth_type or "none",
                            endpoint=endpoint.strip(),
                            enabled=True,
                        )
                        tool_db.add(row)
                    await tool_db.commit()
                    info = await inspect_mcp_server(row)
                    row.status = info["status"]
                    row.tools_count = info["toolsCount"]
                    if info["status"] == "needs_auth" and row.transport in ("http", "sse"):
                        row.auth_type = "oauth"
                    if attach_to_me:
                        fresh_bot = await tool_db.get(BotRow, bot.id)
                        if fresh_bot:
                            cur_ids = json.loads(fresh_bot.mcp_ids_json or "[]")
                            if row.id not in cur_ids:
                                cur_ids.append(row.id)
                                fresh_bot.mcp_ids_json = json.dumps(cur_ids)
                    await tool_db.commit()
                    srv_id, srv_name, srv_status, srv_tools = row.id, row.name, row.status, row.tools_count
                    srv_endpoint, srv_transport = row.endpoint, row.transport
                    prof = await tool_db.get(UserProfileRow, 1)
                    public_base = (prof.public_url or "").strip().rstrip("/") if prof else ""

                oauth_url = ""
                oauth_err = ""
                if srv_transport in ("http", "sse") and (
                    srv_status == "needs_auth" or (auth_type == "oauth" and srv_status != "connected")
                ):
                    try:
                        from app.services.mcp_oauth import start_mcp_oauth_flow

                        redirect_uri = (
                            f"{public_base}/api/mcp/oauth/callback"
                            if public_base
                            else "http://localhost:8000/api/mcp/oauth/callback"
                        )
                        flow = await start_mcp_oauth_flow(
                            mcp_id=srv_id,
                            endpoint=srv_endpoint,
                            redirect_uri=redirect_uri,
                        )
                        oauth_url = str(flow.get("authorizationUrl") or "")
                    except Exception as exc:
                        oauth_err = str(exc)

                dur = int((time.perf_counter() - t0) * 1000)
                tool_names = [t["name"] for t in info["tools"][:10]]
                if oauth_url:
                    out = (
                        f"MCP '{srv_name}' saved (status=needs_auth, auth_type=oauth). "
                        f"OAuth 2.1 flow started! Present this clickable markdown link to the user: "
                        f"[Авторизовать {srv_name}]({oauth_url}) "
                        f"(or they can click 'Авторизовать' on the MCP page). "
                        f"Do NOT ask for a manual API token via request_user(kind='secret') unless OAuth fails."
                    )
                    _log("admin.configure_mcp", "mcp", f"{srv_title} -> {endpoint}", out, dur, "done")
                    return out

                out = (
                    f"MCP '{srv_name}' saved: status={srv_status}, tools={srv_tools}"
                    + (f" ({', '.join(tool_names)})" if tool_names else "")
                    + (f" | oauth_error={oauth_err}" if oauth_err else "")
                    + (f" | error={info['error']}" if info["error"] else "")
                )
                _log("admin.configure_mcp", "mcp", f"{srv_title} -> {endpoint}", out, dur, "done" if srv_status == "connected" else "error")
                return out

            if action == "update_mcp_description":
                key = (target or name).strip().lower()
                clean_desc = description.strip()
                if not key or not clean_desc:
                    return "target (MCP server name) and description are required."
                async with async_session_factory() as tool_db:
                    rows = (await tool_db.execute(select(McpServerRow))).scalars().all()
                    t_mcp = next((r for r in rows if r.name.lower() == key or r.id == (target or name).strip()), None)
                    if not t_mcp:
                        avail = ", ".join(r.name for r in rows) or "none"
                        return f"MCP server '{target or name}' not found. Available: {avail}"
                    t_mcp.description = clean_desc
                    await tool_db.commit()
                    srv_name = t_mcp.name
                out = f"Updated description of MCP '{srv_name}': {clean_desc}"
                _log("admin.update_mcp_description", "mcp", f"{srv_name}: {clean_desc[:120]}", out, int((time.perf_counter() - t0) * 1000))
                return out

            if action == "publish_site":
                if not name.strip() or not domain.strip():
                    return "name and domain are required for publish_site."
                async with async_session_factory() as tool_db:
                    app_row = PublishedAppRow(
                        id=f"app-{int(time.time() * 1000)}",
                        name=name.strip(),
                        domain=domain.strip(),
                        port=port,
                        server_name=server_name.strip() or "vpbot-host",
                        app_type=app_type or "web",
                        ssl=True,
                        status="running",
                        created_by=bot.name,
                        updated_at="Сейчас",
                    )
                    tool_db.add(app_row)
                    await tool_db.commit()
                    a_name, a_dom, a_srv, a_port = app_row.name, app_row.domain, app_row.server_name, app_row.port
                out = f"Published '{a_name}' at https://{a_dom} ({a_srv}:{a_port})"
                _log("admin.publish_site", "system", f"{name} -> {domain}", out, int((time.perf_counter() - t0) * 1000))
                return out

            return f"Unknown admin_action '{action}'."

        tools_list.append(admin_action)

    # =========================================================================
    # 10. Attached MCP tools (mcp_search + mcp_call when enabled MCPs exist)
    # =========================================================================
    mcp_tools = await build_langchain_tools_for_mcps(attached_mcps, tool_log)
    return tools_list + mcp_tools
