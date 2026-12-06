"""LangChain / LangGraph agent runner with self-configuration, orchestrator, coding, Guard, compaction & MCP tools."""

import asyncio
import json
import platform
import re
import secrets
import time
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from langchain.agents import create_agent
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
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
from app.services.browser_manager import browser_manager
from app.services.compaction import (
    compact_bot_history,
    load_active_context_messages,
)
from app.services.guard import evaluate_command_safety
from app.services.llm import build_chat_model, record_usage
from app.services.mcp_manager import build_langchain_tools_for_mcps, inspect_mcp_server
from app.services.pty_hub import pty_hub
from app.services.vault import ephemeral_secrets, vault_crypto
from app.services.workspace import (
    append_memory_entry,
    bot_workspace_dir,
    build_topic_index,
    delete_bot_file,
    forget_memory_entries,
    list_bot_files,
    prune_expired_lines,
    read_bot_file,
    search_bot_memory,
    write_bot_file,
)


async def _run_local_command(command: str, cwd: str | None = None, timeout: int = 30) -> tuple[int, str]:
    """Execute a one-shot shell command on the local host."""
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


async def _build_system_prompt(
    db: AsyncSession,
    bot: BotRow,
    profile: UserProfileRow | None,
    allowed_servers: list[ServerHostRow],
    attached_mcps: list[McpServerRow],
    checkpoint_text: str | None = None,
    other_bots: list[BotRow] | None = None,
) -> str:
    """Assemble a cache-friendly system prompt: stable prefix first, volatile memory & topic index last."""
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
            "`mcp_call` to invoke a tool, and `mcp_update_description` to write/improve server descriptions):\n"
            + "\n".join(mcp_lines)
        )
    else:
        mcps_block = "Attached MCP servers: none"

    # --- STABLE PREFIX (maximizes provider Prompt Cache hits across turns) ---
    stable_parts = [
        f"You are {bot.name}. Role: {bot.role}.\n"
        f"Orchestrator privileges: {'YES (can list/create/update/delete bots, create group rooms, and delegate tasks via delegate_to_bot)' if bot.is_orchestrator else 'no'}\n"
        f"Workspace directory: {bot.workspace_dir}\n"
        f"Allowed hosts: {servers_desc}\n"
        f"{mcps_block}",
    ]
    if profile and profile.global_rules and profile.global_rules.strip():
        stable_parts.append(
            f"## Global RULES.md (Settings -> Профиль -> Правила для ботов; edit via `update_global_rules`)\n{profile.global_rules.strip()}"
        )
    if bot_rules:
        stable_parts.append(f"## Bot RULES.md (local to {bot.name})\n{bot_rules}")
    if soul:
        stable_parts.append(f"## SOUL.md\n{soul}")
    if profile and profile.about and profile.about.strip():
        stable_parts.append(
            f"## USER.md ({profile.name}; Settings -> Профиль -> О себе; edit via `update_user_about`)\n{profile.about.strip()}"
        )

    # --- VOLATILE SUFFIX (changes as memory evolves without invalidating stable prefix cache) ---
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
    volatile_parts: list[str] = [
        f"{env_line}\n"
        "Memory & Profile workflow: "
        "use `update_user_about` (append/forget/replace) to edit `USER.md` in Settings -> Профиль (shared across all bots; NEVER write a local USER.md file); "
        "use `update_global_rules` (append/remove/replace) to edit Global `RULES.md` in Settings -> Профиль (applies to ALL bots); "
        "use `memory_remember` / `memory_search` / `memory_forget` for this bot's `MEMORY.md` and topic files; "
        "use `read_my_file` / `write_my_file` / `delete_my_file` ONLY for this bot's local workspace files (`SOUL.md`, per-bot `RULES.md`, topic notes). "
        "Never use `run_command` to inspect or edit vpbot's own database or profile settings.\n"
        "For quick web lookups use `web_search`. For interactive browsing use `browser_*` tools (`browser_open`, `browser_snapshot`, `browser_screenshot`, `browser_click`, `browser_fill`, `browser_select`, `browser_scroll`, `browser_wait`, `browser_eval`) — never call `run_command` to check the date, sleep, or curl websites.\n"
        "When presenting a flight/ticket, link, structured result card, chart, server telemetry, file tree, form, or asking the user to choose from options, ALWAYS call `show_action_card` or `show_ui_block` to render a real interactive UI card instead of drawing ASCII boxes.\n"
        "For complex multi-step tasks (3+ distinct steps), call `update_plan` to keep a live progress checklist visible to the user."
    ]
    if bot.kind == "group" and bot.members_json:
        try:
            members = json.loads(bot.members_json)
            if isinstance(members, list) and members:
                m_desc = ", ".join(f"{m.get('name')} ({m.get('role', '')})" for m in members)
                volatile_parts.append(
                    f"## Group Room Members\nMembers in this room: {m_desc}.\n"
                    "Coordinate work across the team using delegate_to_bot when a specialist member should handle a subtask, and synthesize a clear joint result."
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
                    + "\nWhen you believe criteria are met, call evaluate_goal_with_judge."
                )
        except Exception:
            pass
    if memory:
        volatile_parts.append(f"## MEMORY.md\n{memory}")
    if topic_index:
        volatile_parts.append(
            "## Topic Files (call read_my_file when you need details)\n" + topic_index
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
                "call `delegate_to_bot(target_bot=..., task=..., wake_on_reply=True, wait=False)` (or `list_bots` to refresh the list). "
                "By default (`wait=False`) delegation is fire-and-forget so the chat never freezes: pass `wake_on_reply=True` if you should be triggered again when the reply arrives, "
                "or `wake_on_reply=False` if the reply should simply appear in chat without waking you. Only set `wait=True` if you strictly need the result before your next step in this turn:\n"
                + "\n".join(b_lines)
            )
        else:
            volatile_parts.append("## Sub-Agents / Other Bots in vpbot\nNone created yet.")

    return "\n\n".join(stable_parts + volatile_parts)


def _resolve_code_path(bot: BotRow, raw_path: str) -> Path:
    base = Path(bot.workspace_dir) if bot.workspace_dir else bot_workspace_dir(bot.id)
    base.mkdir(parents=True, exist_ok=True)
    p = Path(raw_path).expanduser()
    return p if p.is_absolute() else (base / p)


def _append_audit_log(bot: BotRow, message_id: str, entry: dict[str, Any]) -> None:
    """Append-only durable JSONL audit trail for every tool call (survives crashes / kill -9)."""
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


async def _build_tools(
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
) -> list[Any]:
    guard_mode = profile.guard_mode if profile and profile.guard_mode else "auto"
    if pending_ui is None:
        pending_ui = {"approval": None, "secretRequest": None}

    # Collect sensitive strings (Vault secret values) to redact before sending tool output to LLM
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
        _append_audit_log(bot, message_id, entry)

    @tool
    async def list_my_files() -> str:
        """List markdown memory, rules, and topic documents stored for this bot."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            files = await list_bot_files(tool_db, bot.id)
        out = "\n".join(f"- {f['name']} ({len(f['content'])} bytes)" for f in files) or "No documents"
        _log("workspace.list_files", "system", bot.id, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def read_my_file(filename: str) -> str:
        """Read a markdown document (SOUL.md, RULES.md, MEMORY.md, or topic note) from this bot's storage."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            content = await read_bot_file(tool_db, bot.id, filename)
        out = content or f"Document {filename} is empty or does not exist."
        _log("workspace.read_file", "system", filename, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def write_my_file(filename: str, content: str) -> str:
        """Write or update a markdown document (SOUL.md, RULES.md, MEMORY.md, or a topic note). Prefer memory_remember for appending individual facts to MEMORY.md or topic notes."""
        t0 = time.perf_counter()
        clean_content = _scrub(content)
        try:
            async with async_session_factory() as tool_db:
                info = await write_bot_file(tool_db, bot.id, filename, clean_content, max_kb=bot.memory_limit_kb or 64)
            out = f"Saved {info['name']} ({len(clean_content)} chars)"
            _log("workspace.write_file", "system", filename, out, int((time.perf_counter() - t0) * 1000))
            return out
        except Exception as exc:
            err = f"Write failed: {exc}"
            _log("workspace.write_file", "system", filename, err, int((time.perf_counter() - t0) * 1000), "error")
            return err

    @tool
    async def delete_my_file(filename: str) -> str:
        """Delete an obsolete topic note from this bot's storage (SOUL.md, RULES.md, and MEMORY.md are protected and cannot be deleted)."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            ok = await delete_bot_file(tool_db, bot.id, filename)
        out = f"Deleted topic '{filename}'." if ok else f"Could not delete '{filename}' (not found or protected core document)."
        _log("workspace.delete_file", "system", filename, out, int((time.perf_counter() - t0) * 1000), "done" if ok else "error")
        return out

    @tool
    async def memory_remember(fact: str, topic: str = "", aliases: str = "", until: str = "") -> str:
        """Safely append a dated, deduplicated fact to MEMORY.md (if topic is empty) or a topic note `<topic>.md` (with optional comma-separated aliases for YAML frontmatter and optional `until='YYYY-MM-DD'` auto-expiry). Never overwrites existing memory."""
        t0 = time.perf_counter()
        alias_list = [a.strip() for a in aliases.split(",") if a.strip()] if aliases else []
        async with async_session_factory() as tool_db:
            res = await append_memory_entry(
                tool_db,
                bot.id,
                fact=_scrub(fact),
                topic=topic,
                aliases=alias_list,
                until=until,
                max_kb=bot.memory_limit_kb or 64,
            )
        dur = int((time.perf_counter() - t0) * 1000)
        if not res.get("ok"):
            err = str(res.get("error", "Failed to save memory."))
            _log("memory.remember", "system", fact[:120], err, dur, "error")
            return err
        if res.get("duplicate"):
            out = f"Already remembered in {res['filename']}."
        else:
            out = f"Saved to {res['filename']}: {res.get('line', '')}"
        _log("memory.remember", "system", f"{res['filename']}: {fact[:100]}", out, dur)
        return out

    @tool
    async def memory_forget(query: str, filename: str = "") -> str:
        """Remove memory lines matching `query` from MEMORY.md and topic notes (or a single specified document). Never touches SOUL.md or RULES.md."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            res = await forget_memory_entries(tool_db, bot.id, query=query, filename=filename)
        dur = int((time.perf_counter() - t0) * 1000)
        if res.get("error"):
            _log("memory.forget", "system", query, res["error"], dur, "error")
            return res["error"]
        out = f"Forgot {res['removed']} line(s)" + (f" from {', '.join(res['files'])}" if res["files"] else "") + "."
        _log("memory.forget", "system", query, out, dur)
        return out

    @tool
    async def memory_search(query: str) -> str:
        """Search across MEMORY.md and all topic notes (matching titles, YAML aliases, and content) for a keyword or phrase."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            hits = await search_bot_memory(tool_db, bot.id, query=query)
        dur = int((time.perf_counter() - t0) * 1000)
        if not hits:
            out = f"No memory matches for '{query}'."
        else:
            out = "\n".join(f"- [{h['file']}] {h['snippet']}" for h in hits)
        _log("memory.search", "system", query, out[:400], dur)
        return out

    @tool
    def list_directory(path: str = ".") -> str:
        """List files and subdirectories in the bot's workspace or an absolute directory path."""
        t0 = time.perf_counter()
        target = _resolve_code_path(bot, path)
        if not target.exists():
            out = f"Directory not found: {target}"
            _log("code.list_dir", "system", str(target), out, 0, "error")
            return out
        items = sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))[:100]
        out = "\n".join(f"{'[DIR]' if p.is_dir() else '[FILE]'} {p.name}" for p in items) or "(empty)"
        _log("code.list_dir", "system", str(target), out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def read_code_file(path: str) -> str:
        """Read any text/code file (relative to workspace or absolute path)."""
        t0 = time.perf_counter()
        target = _resolve_code_path(bot, path)
        if not target.exists():
            out = f"File not found: {target}"
            _log("code.read", "system", str(target), out, 0, "error")
            return out
        text = _scrub(target.read_text(encoding="utf-8", errors="replace")[:16000])
        _log("code.read", "system", str(target), f"Read {len(text)} chars", int((time.perf_counter() - t0) * 1000))
        return text

    @tool
    def write_code_file(path: str, content: str) -> str:
        """Create or overwrite a code/config/HTML file (relative to workspace or absolute path)."""
        t0 = time.perf_counter()
        target = _resolve_code_path(bot, path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        out = f"Wrote {len(content)} chars to {target}"
        _log("code.write", "system", str(target), out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def run_command(command: str, host_name: str = "local") -> str:
        """Execute a one-shot shell command on an allowed host (guarded by Auto/Strict Guard policy)."""
        t0 = time.perf_counter()
        verdict = await evaluate_command_safety(
            db,
            command=command,
            user_intent=user_text,
            mode=guard_mode,
            fallback_model=bot.model,
            conversation_context=conversation_context,
            host_name=host_name,
            workspace_dir=bot.workspace_dir or "",
        )
        if verdict["action"] == "block":
            err = f"BLOCKED by Guard ({verdict['risk']}): {verdict['reason']}"
            _log("guard.block", "ssh", command, err, int((time.perf_counter() - t0) * 1000), "error")
            return err
        if verdict["action"] == "approve":
            pending_ui["approval"] = {
                "id": f"apr-{int(time.time() * 1000)}",
                "title": f"Выполнить команду на {host_name}",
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
            _log("guard.approve", "ssh", command, msg, int((time.perf_counter() - t0) * 1000), "done")
            return msg

        target = next(
            (
                s
                for s in allowed_servers
                if (s.is_local and host_name in ("local", "vpbot-host", s.name))
                or host_name.lower() in s.name.lower()
                or host_name == s.host
            ),
            None,
        )
        if not target:
            err = f"Host '{host_name}' is not in this bot's allowed server list."
            _log("host.run", "ssh", f"{host_name}: {command}", err, 0, "error")
            return err

        if target.is_local:
            code, output = await _run_local_command(command, cwd=bot.workspace_dir)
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
    async def list_mcp_servers() -> str:
        """List all configured MCP servers in vpbot and whether they are attached to this bot."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            rows = (await tool_db.execute(select(McpServerRow))).scalars().all()
            fresh_bot = await tool_db.get(BotRow, bot.id)
            cur_ids = set(json.loads((fresh_bot.mcp_ids_json if fresh_bot else bot.mcp_ids_json) or "[]"))
        out = "\n".join(
            f"- {r.name} | {r.transport} | {r.endpoint} | status={r.status} | tools={r.tools_count} | attached={r.id in cur_ids}"
            for r in rows
        ) or "No MCP servers configured yet."
        _log("mcp.list", "mcp", "", out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def configure_mcp_server(
        name: str,
        endpoint: str,
        transport: str = "http",
        description: str = "",
        auth_type: str = "none",
        attach_to_me: bool = True,
    ) -> str:
        """Add or update an MCP server ('http' | 'sse' | 'stdio', auth_type: 'none' | 'oauth' | 'headers' | 'env'), probe its tools, and optionally attach it to this bot."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            existing = (
                await tool_db.execute(select(McpServerRow).where(McpServerRow.name == name.strip()))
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
                    name=name.strip(),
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
                f"OAuth 2.1 flow started! Present this clickable markdown link to the user so they can sign in with one click: "
                f"[Авторизовать {srv_name}]({oauth_url}) "
                f"(or they can click 'Авторизовать' on the MCP page). "
                f"Do NOT ask for a manual API token via vault.request unless OAuth fails."
            )
            _log("mcp.configure", "mcp", f"{name} -> {endpoint}", out, dur, "done")
            return out

        out = (
            f"MCP '{srv_name}' saved: status={srv_status}, tools={srv_tools}"
            + (f" ({', '.join(tool_names)})" if tool_names else "")
            + (f" | oauth_error={oauth_err}" if oauth_err else "")
            + (f" | error={info['error']}" if info["error"] else "")
        )
        _log("mcp.configure", "mcp", f"{name} -> {endpoint}", out, dur, "done" if srv_status == "connected" else "error")
        return out

    @tool
    async def mcp_update_description(server: str, description: str) -> str:
        """Update the human-readable description of an existing MCP server (helps both user and bots understand when to use it)."""
        t0 = time.perf_counter()
        key = server.strip().lower()
        clean_desc = description.strip()
        if not key or not clean_desc:
            return "Both server name and non-empty description are required."
        async with async_session_factory() as tool_db:
            rows = (await tool_db.execute(select(McpServerRow))).scalars().all()
            target = next(
                (r for r in rows if r.name.lower() == key or r.id == server.strip()),
                None,
            )
            if not target:
                avail = ", ".join(r.name for r in rows) or "none"
                return f"MCP server '{server}' not found. Available: {avail}"
            target.description = clean_desc
            await tool_db.commit()
            srv_name = target.name
        dur = int((time.perf_counter() - t0) * 1000)
        out = f"Updated description of MCP '{srv_name}': {clean_desc}"
        _log("mcp.update_description", "mcp", f"{srv_name}: {clean_desc[:120]}", out, dur)
        return out

    @tool
    async def create_script_trigger(
        name: str,
        script_filename: str,
        script_code: str,
        interval_seconds: int,
        prompt: str,
    ) -> str:
        """Create a script-based automation trigger (stdout 'DO NOT TRIGGER' or 'TRIGGER: <data>')."""
        t0 = time.perf_counter()
        safe_name = "".join(c for c in script_filename if c.isalnum() or c in (".", "_", "-")) or "check.py"
        script_path = settings.triggers_dir / safe_name
        script_path.write_text(script_code, encoding="utf-8")
        async with async_session_factory() as tool_db:
            trg = TriggerRuleRow(
                id=f"trg-{int(time.time() * 1000)}",
                name=name.strip(),
                type="event",
                schedule=f"every {max(1, interval_seconds // 60)}m · {safe_name}",
                script_path=str(script_path),
                interval_seconds=max(30, interval_seconds),
                bot_id=bot.id,
                prompt=prompt.strip(),
                enabled=True,
                last_run="Ещё не запускался",
                last_status="ok",
            )
            tool_db.add(trg)
            await tool_db.commit()
            trg_name, trg_sched = trg.name, trg.schedule
        out = f"Created script trigger '{trg_name}' ({trg_sched}) at {script_path}"
        _log("trigger.create_script", "system", safe_name, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def publish_site(
        name: str,
        domain: str,
        port: int = 8080,
        app_type: str = "web",
        server_name: str = "vpbot-host",
    ) -> str:
        """Register and publish a web site, API, or file server in vpbot's Published Apps."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            app = PublishedAppRow(
                id=f"app-{int(time.time() * 1000)}",
                name=name.strip(),
                domain=domain.strip(),
                port=port,
                server_name=server_name.strip(),
                app_type=app_type,
                ssl=True,
                status="running",
                created_by=bot.name,
                updated_at="Сейчас",
            )
            tool_db.add(app)
            await tool_db.commit()
            app_name, app_domain, app_srv, app_port = app.name, app.domain, app.server_name, app.port
        out = f"Published '{app_name}' at https://{app_domain} ({app_srv}:{app_port})"
        _log("apps.publish", "system", f"{name} -> {domain}", out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def browser_open(url: str) -> str:
        """Open or navigate this bot's built-in Chromium browser to a URL and return page title + text summary."""
        t0 = time.perf_counter()
        try:
            state = await browser_manager.open(bot.id, url=url, engine=bot.browser_engine, control="agent")
            text = await browser_manager.extract_text(bot.id, max_chars=4000)
            out = f"Opened {state['url']} ({state['title']}). Tabs: {len(state['tabs'])}.\n{text}"
            _log("browser.open", "browser", url, f"{state['title']} ({len(state['tabs'])} tabs)", int((time.perf_counter() - t0) * 1000))
            return out
        except Exception as exc:
            err = f"Browser open error: {type(exc).__name__}: {exc}"
            _log("browser.open", "browser", url, err, int((time.perf_counter() - t0) * 1000), "error")
            return err

    @tool
    async def browser_new_tab(url: str) -> str:
        """Open a new tab in this bot's Chromium browser (supports multi-tab workflows)."""
        t0 = time.perf_counter()
        try:
            state = await browser_manager.new_tab(bot.id, url=url)
            text = await browser_manager.extract_text(bot.id, max_chars=3000)
            out = f"New tab {state['activeTabId']}: {state['url']} ({state['title']}). Total tabs: {len(state['tabs'])}.\n{text}"
            _log("browser.new_tab", "browser", url, f"tab={state['activeTabId']} ({len(state['tabs'])} total)", int((time.perf_counter() - t0) * 1000))
            return out
        except Exception as exc:
            err = f"Browser new_tab error: {type(exc).__name__}: {exc}"
            _log("browser.new_tab", "browser", url, err, int((time.perf_counter() - t0) * 1000), "error")
            return err

    @tool
    async def browser_select_tab(tab_id: str) -> str:
        """Switch active tab in this bot's browser by tab_id (e.g. 'tab-1', 'tab-2')."""
        t0 = time.perf_counter()
        try:
            state = await browser_manager.select_tab(bot.id, tab_id)
            out = f"Switched to {state['activeTabId']}: {state['url']} ({state['title']})"
            _log("browser.select_tab", "browser", tab_id, out, int((time.perf_counter() - t0) * 1000))
            return out
        except Exception as exc:
            err = f"Browser select_tab error: {type(exc).__name__}: {exc}"
            _log("browser.select_tab", "browser", tab_id, err, int((time.perf_counter() - t0) * 1000), "error")
            return err

    @tool
    async def browser_extract() -> str:
        """Extract visible text and links from the active browser tab."""
        t0 = time.perf_counter()
        text = await browser_manager.extract_text(bot.id, max_chars=6000)
        _log("browser.extract", "browser", "active_tab", text[:400], int((time.perf_counter() - t0) * 1000))
        return text

    @tool
    async def browser_snapshot() -> str:
        """Take an interactive DOM snapshot assigning @e1, @e2... refs to visible buttons, inputs, selects, and links. Always call this before clicking or filling forms."""
        t0 = time.perf_counter()
        out = await browser_manager.snapshot_refs(bot.id)
        _log("browser.snapshot", "browser", "active_tab", out[:400], int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def browser_click(target: str) -> str:
        """Click an element by @eN ref (from browser_snapshot), CSS selector, or visible text."""
        t0 = time.perf_counter()
        out = await browser_manager.click_target(bot.id, target)
        status = "error" if out.startswith("Click failed") else "done"
        _log("browser.click", "browser", target, out, int((time.perf_counter() - t0) * 1000), status)
        return out

    @tool
    async def browser_fill(target: str, value: str, press_enter: bool = False) -> str:
        """Fill an input/textarea (or select dropdown) by @eN ref or CSS selector."""
        t0 = time.perf_counter()
        out = await browser_manager.fill_target(bot.id, target, value, press_enter=press_enter)
        status = "error" if out.startswith(("Fill failed", "Select failed")) else "done"
        _log("browser.fill", "browser", f"{target} = {value}", out, int((time.perf_counter() - t0) * 1000), status)
        return out

    @tool
    async def browser_select(target: str, value: str) -> str:
        """Select an option in a <select> dropdown by @eN ref or CSS selector (matches by option value or label substring)."""
        t0 = time.perf_counter()
        out = await browser_manager.select_option(bot.id, target, value)
        status = "error" if out.startswith(("Select failed", "No option")) else "done"
        _log("browser.select", "browser", f"{target} = {value}", out, int((time.perf_counter() - t0) * 1000), status)
        return out

    @tool
    async def browser_press(key: str) -> str:
        """Press a keyboard key in the active browser tab (e.g. 'Enter', 'Tab', 'Escape', 'ArrowDown')."""
        t0 = time.perf_counter()
        out = await browser_manager.press_key(bot.id, key)
        _log("browser.press", "browser", key, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def browser_scroll(delta_y: int = 600) -> str:
        """Scroll the active browser tab vertically (positive = down, negative = up)."""
        t0 = time.perf_counter()
        out = await browser_manager.scroll_page(bot.id, delta_y)
        _log("browser.scroll", "browser", str(delta_y), out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def browser_wait(seconds: float = 2.0) -> str:
        """Wait for dynamic page content to finish loading (1 to 10 seconds) without using shell commands."""
        t0 = time.perf_counter()
        sec = max(0.5, min(10.0, float(seconds)))
        await asyncio.sleep(sec)
        text = await browser_manager.extract_text(bot.id, max_chars=2000)
        _log("browser.wait", "browser", f"{sec}s", f"waited {sec}s", int((time.perf_counter() - t0) * 1000))
        return f"Waited {sec}s.\n{text}"

    @tool
    async def browser_eval(expression: str) -> str:
        """Evaluate a JavaScript expression inside the active browser tab (for reading DOM/values or interacting with complex widgets without shelling out)."""
        t0 = time.perf_counter()
        out = await browser_manager.eval_js(bot.id, expression)
        status = "error" if out.startswith("Eval error") else "done"
        _log("browser.eval", "browser", expression[:120], out[:400], int((time.perf_counter() - t0) * 1000), status)
        return out

    @tool
    async def list_triggers() -> str:
        """List all configured automations (cron, webhook, script triggers) across vpbot."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            rows = (await tool_db.execute(select(TriggerRuleRow))).scalars().all()
        lines = [
            f"- {r.id} | {r.name} | type={r.type} | schedule={r.schedule} | bot={r.bot_id} | enabled={r.enabled} | last={r.last_run}"
            for r in rows
        ]
        out = "\n".join(lines) if lines else "No automations configured yet."
        _log("trigger.list", "system", "", out[:400], int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def create_cron_trigger(name: str, cron_expr: str, prompt: str, target_bot_id: str = "") -> str:
        """Create a recurring Cron automation (5-field cron expression like '0 9 * * *' or '*/15 * * * *')."""
        t0 = time.perf_counter()
        tid = f"trg-{int(time.time() * 1000)}"
        async with async_session_factory() as tool_db:
            trg = TriggerRuleRow(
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
            tool_db.add(trg)
            await tool_db.commit()
        out = f"Created cron trigger '{name.strip()}' (id={tid}, schedule='{cron_expr.strip()}')"
        _log("trigger.create_cron", "system", f"{name} ({cron_expr})", out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def create_webhook_trigger(name: str, slug: str, prompt: str, target_bot_id: str = "") -> str:
        """Create a Webhook automation triggered by POST /hooks/<slug> from external services."""
        t0 = time.perf_counter()
        tid = f"trg-{int(time.time() * 1000)}"
        clean_slug = slug.strip().lstrip("/")
        if not clean_slug.startswith("hooks/"):
            endpoint = f"POST /hooks/{clean_slug}"
        else:
            endpoint = f"POST /{clean_slug}"
        wh_secret = secrets.token_urlsafe(24)
        async with async_session_factory() as tool_db:
            prof = await tool_db.get(UserProfileRow, 1)
            pub_url = (prof.public_url or "").strip().rstrip("/") if prof else ""
            trg = TriggerRuleRow(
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
            tool_db.add(trg)
            await tool_db.commit()
        slug_only = clean_slug[6:].lstrip("/") if clean_slug.startswith("hooks/") else clean_slug
        full_url = f"{pub_url}/hooks/{slug_only}?token={wh_secret}" if pub_url else f"{endpoint}?token={wh_secret}"
        out = f"Created webhook trigger '{name.strip()}' (id={tid}, endpoint='{endpoint}', url='{full_url}', header='X-Webhook-Secret: {wh_secret}')"
        _log("trigger.create_webhook", "system", endpoint, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def toggle_trigger(trigger_id: str) -> str:
        """Enable or disable an automation by its trigger ID."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            trg = await tool_db.get(TriggerRuleRow, trigger_id.strip())
            if not trg:
                return f"Trigger '{trigger_id}' not found."
            trg.enabled = not trg.enabled
            await tool_db.commit()
            state = "enabled" if trg.enabled else "disabled"
        out = f"Trigger '{trigger_id}' is now {state}."
        _log("trigger.toggle", "system", trigger_id, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def delete_trigger(trigger_id: str) -> str:
        """Delete an automation by its trigger ID."""
        t0 = time.perf_counter()
        async with async_session_factory() as tool_db:
            res = await tool_db.execute(delete(TriggerRuleRow).where(TriggerRuleRow.id == trigger_id.strip()))
            await tool_db.commit()
            if res.rowcount == 0:
                return f"Trigger '{trigger_id}' not found."
        out = f"Deleted trigger '{trigger_id}'."
        _log("trigger.delete", "system", trigger_id, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def console_open(server_name: str = "local") -> str:
        """Open a persistent stateful interactive bash PTY session on an allowed host (shared live with the user's Console tab)."""
        t0 = time.perf_counter()
        target = next(
            (s for s in allowed_servers if (server_name in ("local", "localhost") and s.is_local) or s.name.lower() == server_name.lower() or s.id == server_name),
            allowed_servers[0] if allowed_servers else None,
        )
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
    async def console_write(command: str, server_name: str = "local", wait_seconds: float = 1.2) -> str:
        """Type a command into the persistent shared interactive bash/SSH PTY (stateful: cd, export, env vars persist!) and return the new terminal output."""
        t0 = time.perf_counter()
        verdict = await evaluate_command_safety(
            db,
            command=command,
            user_intent=user_text,
            mode=guard_mode,
            fallback_model=bot.model,
            conversation_context=conversation_context,
            host_name=server_name,
            workspace_dir=bot.workspace_dir or "",
        )
        if verdict["action"] == "block":
            err = f"BLOCKED by Guard ({verdict['risk']}): {verdict['reason']}"
            _log("guard.block", "ssh", command, err, int((time.perf_counter() - t0) * 1000), "error")
            return err
        if verdict["action"] == "approve":
            pending_ui["approval"] = {
                "id": f"apr-{int(time.time() * 1000)}",
                "title": f"Выполнить в консоли ({server_name})",
                "command": command,
                "host": server_name,
                "risk": verdict["risk"] if verdict["risk"] in ("medium", "high") else "medium",
                "reason": verdict["reason"],
                "status": "pending",
            }
            msg = f"APPROVAL CARD SHOWN TO USER (Guard {verdict['risk']}): {verdict['reason']}. Wait for user approval on `{command}`."
            _log("guard.approve", "ssh", command, msg, int((time.perf_counter() - t0) * 1000), "done")
            return msg

        target = next(
            (s for s in allowed_servers if (server_name in ("local", "localhost") and s.is_local) or s.name.lower() == server_name.lower() or s.id == server_name),
            allowed_servers[0] if allowed_servers else None,
        )
        if not target:
            return "No allowed hosts."
        try:
            out = _scrub(await pty_hub.send_command(bot.id, target, command, cwd=bot.workspace_dir, wait_seconds=wait_seconds))
            _log("console.write", "ssh", f"{target.name}: {command}", out[:500], int((time.perf_counter() - t0) * 1000))
            return out
        except Exception as exc:
            err = f"PTY write error: {exc}"
            _log("console.write", "ssh", command, err, int((time.perf_counter() - t0) * 1000), "error")
            return err

    @tool
    def console_close(server_name: str = "local") -> str:
        """Close the shared interactive bash PTY session on a host."""
        t0 = time.perf_counter()
        target = next(
            (s for s in allowed_servers if (server_name in ("local", "localhost") and s.is_local) or s.name.lower() == server_name.lower() or s.id == server_name),
            allowed_servers[0] if allowed_servers else None,
        )
        if not target:
            return "No allowed hosts."
        closed = pty_hub.close_session(bot.id, target.id)
        out = f"Closed interactive PTY on {target.name}." if closed else f"No active PTY on {target.name}."
        _log("console.close", "ssh", target.name, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def console_read_recent(server_name: str = "local", max_lines: int = 40) -> str:
        """Read recent output and user-typed commands from the shared interactive Console PTY for an allowed host."""
        t0 = time.perf_counter()
        target = None
        for s in allowed_servers:
            if server_name in ("local", "localhost") and s.is_local:
                target = s
                break
            if s.name.lower() == server_name.lower() or s.id == server_name:
                target = s
                break
        if not target and allowed_servers:
            target = allowed_servers[0]
        if not target:
            return "No allowed hosts."
        pty_out = pty_hub.read_recent(bot.id, target.id, max_lines=max(5, min(120, max_lines)))
        fallback_out = get_console_recent(target.id, max_lines=max(5, min(120, max_lines)))
        out = _scrub(pty_out if not pty_out.startswith("(no active") else fallback_out)
        _log("console.read", "ssh", target.name, out[:400], int((time.perf_counter() - t0) * 1000))
        return f"Recent interactive console ({target.name}):\n{out}"

    @tool
    async def list_vault_secrets() -> str:
        """List Vault secret references (refs, domains, field names) permitted for this bot, including active one-time session secrets. Raw secret values are never exposed."""
        t0 = time.perf_counter()
        allowed_vault_ids = set(json.loads(bot.vault_ids_json or "[]"))
        async with async_session_factory() as tool_db:
            rows = (await tool_db.execute(select(VaultSecretRow))).scalars().all()
        permitted = [r for r in rows if r.id in allowed_vault_ids]
        lines = [
            f"- {r.ref} (kind={r.kind}, domains={json.loads(r.domains_json or '[]')}, fields={json.loads(r.fields_json or '[]')})"
            for r in permitted
        ]
        for ep in ephemeral_secrets.list_for_bot(bot.id):
            lines.append(
                f"- {ep['ref']} (one-time session secret, domains={ep['domains']}, fields={ep['fields']})"
            )
        out = "\n".join(lines) if lines else "No Vault secrets are attached to this bot."
        _log("vault.list", "system", "", out[:400], int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def vault_fill_browser(secret_ref: str, field_name: str, target: str) -> str:
        """Securely decrypt a permitted Vault or one-time session secret field server-side and fill it directly into a browser input (@eN or CSS selector) without exposing the secret in chat."""
        t0 = time.perf_counter()
        ref_key = secret_ref.strip()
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
                _log("vault.fill_browser", "browser", f"{secret_ref}.{field_name} -> {target}", err, 0, "error")
                return err
            payload = vault_crypto.decrypt_dict(row.payload_enc)
            allowed_domains = json.loads(row.domains_json or "[]")

        # Enforce domain allowlist if configured (prevents filling credentials on unintended domains)
        restricted = [d.strip().lower() for d in allowed_domains if d and d.strip().lower() not in ("any", "*")]
        if restricted:
            br_state = await browser_manager.get_state(bot.id)
            cur_host = (urlparse(str(br_state.get("url") or "")).hostname or "").lower()
            if not cur_host or not any(cur_host == d or cur_host.endswith(f".{d}") for d in restricted):
                err = f"Domain mismatch: '{secret_ref}' is restricted to {restricted}, current browser host is '{cur_host or 'none'}'."
                _log("vault.fill_browser", "browser", f"{secret_ref}.{field_name} -> {target}", err, 0, "error")
                return err

        try:
            val = payload.get(field_name)
            if val is None:
                return f"Field '{field_name}' not found in '{secret_ref}'. Available: {list(payload.keys())}"
            res = await browser_manager.fill_target(bot.id, target, str(val), press_enter=False)
            safe_out = f"Filled '{target}' securely from {secret_ref}.{field_name}."
            _log("vault.fill_browser", "browser", f"{secret_ref}.{field_name} -> {target}", safe_out, int((time.perf_counter() - t0) * 1000))
            return safe_out if not res.startswith("Fill failed") else res
        except Exception as exc:
            err = f"Vault fill failed: {type(exc).__name__}: {exc}"
            _log("vault.fill_browser", "browser", f"{secret_ref}.{field_name}", err, int((time.perf_counter() - t0) * 1000), "error")
            return err

    @tool
    def request_secret(
        ref: str,
        title: str,
        description: str,
        fields_csv: str = "password",
        domain: str = "",
    ) -> str:
        """Ask the user to securely enter credentials/API keys via an inline Vault form (raw secrets are encrypted directly into Vault and never enter LLM context)."""
        t0 = time.perf_counter()
        clean_ref = ref.strip() if ref.strip().startswith("vault.") else f"vault.{ref.strip()}"
        field_keys = [f.strip() for f in fields_csv.split(",") if f.strip()] or ["password"]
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
            "title": title.strip(),
            "description": description.strip(),
            "targetDomain": domain.strip() or clean_ref,
            "domain": domain.strip() or None,
            "fields": fields,
            "status": "pending",
        }
        out = f"Shown secure Vault input prompt for '{clean_ref}' ({field_keys}). Wait for user submission."
        _log("vault.request", "system", clean_ref, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def show_action_card(
        title: str,
        subtitle: str,
        action_label: str,
        url: str = "",
        icon: str = "sparkles",
    ) -> str:
        """Render a clean interactive Action Card in the chat (icon: 'plane' | 'globe' | 'file' | 'sparkles' | 'server'). Use for flights, links, reports, and key results."""
        t0 = time.perf_counter()
        valid_icons = {"globe", "plane", "file", "sparkles", "server"}
        blk = {
            "type": "action_card",
            "id": f"blk-{int(time.time() * 1000)}-{len(blocks_log)}",
            "icon": icon if icon in valid_icons else "sparkles",
            "title": title.strip(),
            "subtitle": subtitle.strip(),
            "actionLabel": action_label.strip() or "Открыть",
            "url": url.strip() or None,
        }
        blocks_log.append(blk)
        out = f"Rendered action_card: {blk['title']}"
        _log("ui.action_card", "system", title, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def show_ui_block(block_json: str) -> str:
        """Render any interactive UI card in chat by JSON. Supported types:
        - questions: {"type":"questions","items":[{"id":"q1","question":"...","options":["A","B"],"multi":false,"allowCustom":true}]}
        - chart: {"type":"chart","title":"...","subtitle":"...","unit":"USD","points":[{"label":"18 Dec","value":447}]}
        - form: {"type":"form","title":"...","submitLabel":"Отправить","fields":[{"key":"k","label":"L","placeholder":"...","type":"text"}]}
        - folder: {"type":"folder","rootPath":"/path","nodes":[{"name":"file.py","type":"file","size":"2 KB"}]}
        - servers: {"type":"servers","nodes":[{"name":"vps","host":"1.2.3.4","cpu":20,"ramUsed":"2/16 GB","diskUsed":"40/200 GB","diskPct":20,"status":"ok"}]}
        - media: {"type":"media","items":[{"kind":"image","url":"https://...","title":"..."}]}
        - action_card: {"type":"action_card","icon":"plane","title":"...","subtitle":"...","actionLabel":"Открыть","url":"https://..."}
        """
        t0 = time.perf_counter()
        try:
            data = json.loads(block_json)
        except Exception as exc:
            return f"Invalid JSON for show_ui_block: {exc}"
        if not isinstance(data, dict) or data.get("type") not in {
            "questions", "chart", "folder", "action_card", "servers", "media", "form"
        }:
            return "Invalid block type. Must be one of: questions, chart, folder, action_card, servers, media, form."
        data.setdefault("id", f"blk-{int(time.time() * 1000)}-{len(blocks_log)}")
        blocks_log.append(data)
        out = f"Rendered UI block type={data['type']}"
        _log("ui.block", "system", data["type"], out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def update_plan(steps_json: str) -> str:
        """Update the live task plan checklist shown in the chat UI. Pass a JSON array of objects: [{"title": "...", "status": "pending"|"in_progress"|"done"}]. Pass "[]" to clear."""
        t0 = time.perf_counter()
        try:
            raw = json.loads(steps_json)
            if not isinstance(raw, list):
                return "Invalid steps_json: expected a JSON array."
            normalized: list[dict[str, Any]] = []
            for idx, item in enumerate(raw[:12]):
                if not isinstance(item, dict):
                    continue
                title = str(item.get("title") or "").strip()
                if not title:
                    continue
                st = str(item.get("status") or "pending").strip().lower()
                if st not in ("pending", "in_progress", "done"):
                    st = "pending"
                step_obj: dict[str, Any] = {
                    "id": str(item.get("id") or f"p-{idx + 1}"),
                    "title": title[:160],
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
        if pending_ui is not None:
            pending_ui["plan"] = normalized
            pending_ui["planDirty"] = True
        done_n = sum(1 for s in normalized if s["status"] == "done")
        out = f"Plan updated ({done_n}/{len(normalized)} done)." if normalized else "Plan cleared."
        _log("plan.update", "system", f"{len(normalized)} steps", out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def set_bot_goal(title: str, criteria_csv: str) -> str:
        """Set or update this bot/group's active Goal with comma-separated acceptance criteria."""
        t0 = time.perf_counter()
        criteria = [
            {"id": f"c-{i+1}", "text": c.strip(), "done": False}
            for i, c in enumerate(criteria_csv.split(","))
            if c.strip()
        ]
        goal_obj = {
            "title": title.strip(),
            "status": "active",
            "progress": 0,
            "judgeModel": bot.model,
            "criteria": criteria,
        }
        async with async_session_factory() as tool_db:
            row = await tool_db.get(BotRow, bot.id)
            if row:
                row.goal_json = json.dumps(goal_obj, ensure_ascii=False)
                await tool_db.commit()
        bot.goal_json = json.dumps(goal_obj, ensure_ascii=False)
        out = f"Goal set: '{title.strip()}' ({len(criteria)} criteria)"
        _log("goal.set", "system", title, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def evaluate_goal_with_judge(summary_of_work: str) -> str:
        """Run the Judge model to verify each acceptance criterion of this bot's active Goal and update progress."""
        t0 = time.perf_counter()
        if not bot.goal_json:
            return "No active goal set for this bot."
        goal_obj = json.loads(bot.goal_json)
        criteria = goal_obj.get("criteria") or []
        judge_prompt = (
            "You are a strict Task Judge. Verify which goal acceptance criteria are genuinely satisfied "
            "based on the reported evidence. Return ONLY JSON: "
            '{"results": [{"id": "c-1", "done": true, "note": "..."}], "verdict": "..."}.\n'
            f"Goal: {goal_obj.get('title')}\n"
            f"Criteria: {json.dumps(criteria, ensure_ascii=False)}\n"
            f"Evidence:\n{summary_of_work[:4000]}"
        )
        async with async_session_factory() as tool_db:
            judge_llm = await build_chat_model(tool_db, model_id=goal_obj.get("judgeModel") or bot.model)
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
        _log("goal.judge", "system", goal_obj.get("title", ""), out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def browser_close() -> str:
        """Close this bot's browser instance to free RAM."""
        t0 = time.perf_counter()
        await browser_manager.close(bot.id)
        _log("browser.close", "browser", "", "Browser closed", int((time.perf_counter() - t0) * 1000))
        return "Browser closed."

    @tool
    async def browser_screenshot(full_page: bool = False) -> Any:
        """Capture a screenshot of the active browser tab and return the image directly so you can visually inspect it (also saved to uploads so you can embed ![screenshot](url) in chat)."""
        t0 = time.perf_counter()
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
        m_low = (bot.model or "").lower()
        text_only_models = ("deepseek-chat", "deepseek-reasoner", "deepseek-v3", "deepseek-r1")
        if res.get("base64") and not any(m_low == t or m_low.startswith(t + "-") for t in text_only_models):
            return [
                {"type": "text", "text": text_note},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{res.get('mimeType', 'image/jpeg')};base64,{res['base64']}"},
                },
            ]
        return text_note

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

    @tool
    async def update_user_about(fact: str, action: str = "append") -> str:
        """Update USER.md ('Settings -> Профиль -> О себе'): action='append' (add a learned fact), 'forget' (remove matching lines), or 'replace' (rewrite bio). Respects allowAgentsToEditAbout. Always use this tool for USER.md — never write a local USER.md file."""
        t0 = time.perf_counter()
        raw_clean = _scrub(fact).strip()
        clean = " ".join(raw_clean.split()).strip()[:300]
        if not raw_clean:
            return "Empty fact."
        async with async_session_factory() as tool_db:
            prof = await tool_db.get(UserProfileRow, 1)
            if not prof:
                return "User profile not found."
            if not prof.allow_agents_to_edit_about:
                out = "Permission denied: user disabled 'allowAgentsToEditAbout' in Settings."
                _log("profile.update_about", "system", "", out, 0, "error")
                return out

            current = (prof.about or "").rstrip()
            lines = current.splitlines() if current else []
            act = action.strip().lower()
            if act == "replace":
                if len(raw_clean) > 24000:
                    return "Cannot replace: 'About me' exceeds 24,000 char cap."
                prof.about = raw_clean
                await tool_db.commit()
                out = f"Replaced USER.md ('About me', {len(raw_clean)} chars)."
            elif act == "forget":
                needle = clean.lower()
                kept = [ln for ln in lines if needle not in ln.lower()]
                removed_count = len(lines) - len(kept)
                prof.about = "\n".join(kept)
                await tool_db.commit()
                out = f"Removed {removed_count} matching line(s) from 'About me'."
            else:
                if any(clean.lower() in ln.lower() for ln in lines):
                    return "Fact is already recorded in 'About me'."
                today = datetime.now().strftime("%Y-%m-%d")
                bot_label = bot.name.replace("·", "-").strip()[:60]
                new_line = f"- {today} · learned by {bot_label} · {clean}"
                next_about = f"{current}\n{new_line}" if current else new_line
                if len(next_about) > 24000:
                    return "Cannot append: 'About me' reached 24,000 char cap."
                prof.about = next_about
                await tool_db.commit()
                out = f"Appended to 'About me': {new_line}"
        _log("profile.update_about", "system", f"{action}: {clean[:120]}", out, int((time.perf_counter() - t0) * 1000))
        return out

    tools_list: list[Any] = [
        list_my_files,
        read_my_file,
        write_my_file,
        delete_my_file,
        memory_remember,
        memory_forget,
        memory_search,
        list_directory,
        read_code_file,
        write_code_file,
        run_command,
        list_mcp_servers,
        configure_mcp_server,
        mcp_update_description,
        list_triggers,
        create_cron_trigger,
        create_webhook_trigger,
        create_script_trigger,
        toggle_trigger,
        delete_trigger,
        console_open,
        console_write,
        console_read_recent,
        console_close,
        list_vault_secrets,
        vault_fill_browser,
        request_secret,
        show_action_card,
        show_ui_block,
        update_plan,
        set_bot_goal,
        evaluate_goal_with_judge,
        publish_site,
        browser_open,
        browser_new_tab,
        browser_select_tab,
        browser_extract,
        browser_snapshot,
        browser_click,
        browser_fill,
        browser_select,
        browser_press,
        browser_scroll,
        browser_wait,
        browser_eval,
        browser_screenshot,
        browser_close,
        web_search,
        update_user_about,
    ]

    # --- Bot-to-bot delegation (fire-and-forget by default so the chat never freezes) ---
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

            Args:
                target_bot: Name or ID of the target single-agent bot (e.g. 'Планер').
                task: Clear description of the task to perform.
                wake_on_reply: When wait=False (default), whether to wake/trigger this bot again once the target replies (True) or just post the reply to chat silently (False).
                wait: False (default) = fire-and-forget so the chat does not hang; True = block and wait for the reply inside this turn.
            """
            from app.services.runs import run_delegated_task

            t0 = time.perf_counter()
            key = target_bot.strip().lower()
            clean_task = task.strip()
            if not key or not clean_task:
                return "Both target_bot and task are required."
            async with async_session_factory() as tool_db:
                all_b = (await tool_db.execute(select(BotRow))).scalars().all()
                target = next(
                    (b for b in all_b if b.id.lower() == key or b.name.lower() == key),
                    None,
                )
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
            _log(
                "orchestrator.delegate_to_bot",
                "system",
                f"{target_name} ({mode_tag}): {clean_task[:120]}",
                out[:800],
                dur,
            )
            return out[:8000]

        tools_list.append(delegate_to_bot)

    # --- Orchestrator-only tools (full CRUD over bots, permissions, and group rooms) ---
    if bot.is_orchestrator:

        @tool
        async def list_bots() -> str:
            """List all bots and group rooms with their IDs, models, workspaces, hosts, MCPs, and Vault permissions."""
            t0 = time.perf_counter()
            async with async_session_factory() as tool_db:
                rows = (await tool_db.execute(select(BotRow))).scalars().all()
            lines = [
                f"- {b.id} | {b.name} ({b.kind}) | model={b.model} | orch={b.is_orchestrator} | ws={b.workspace_dir} | servers={b.server_ids_json} | mcps={b.mcp_ids_json} | vault={b.vault_ids_json}"
                for b in rows
            ]
            out = "\n".join(lines) if lines else "No bots found."
            _log("orchestrator.list_bots", "system", "", out[:400], int((time.perf_counter() - t0) * 1000))
            return out

        _AVATAR_SHAPES = (
            "ghost", "shield", "magnifier", "brain", "rocket", "cat",
            "star", "cloud", "witch-hat", "bunny", "lightbulb", "mug",
        )
        _AVATAR_COLORS = ("#60A5FA", "#34D399", "#A78BFA", "#F472B6", "#FBBF24", "#FB7185", "#94A3B8")

        @tool
        async def create_bot(
            name: str,
            role: str,
            model: str = "",
            soul_md: str = "",
            rules_md: str = "",
            workspace_dir: str = "",
            allow_local_host: bool = True,
            server_names: str = "",
            mcp_names: str = "",
            vault_refs: str = "",
            is_orchestrator: bool = False,
            avatar_shape: str = "",
            avatar_color: str = "",
        ) -> str:
            """Create a new specialized bot with full control over role, model, SOUL.md, RULES.md, workspace, hosts, MCPs, Vault secrets, orchestrator privileges, and avatar.
            avatar_shape choices: ghost, shield, magnifier, brain, rocket, cat, star, cloud, witch-hat, bunny, lightbulb, mug.
            avatar_color: hex color like #60A5FA, #34D399, #A78BFA, #F472B6, #FBBF24, #FB7185, #94A3B8."""
            import random
            t0 = time.perf_counter()
            bid = f"bot-{int(time.time() * 1000)}"
            ws = Path(workspace_dir).expanduser() if workspace_dir.strip() else bot_workspace_dir(bid)
            ws.mkdir(parents=True, exist_ok=True)

            chosen_shape = avatar_shape.strip().lower()
            if chosen_shape not in _AVATAR_SHAPES:
                chosen_shape = random.choice(_AVATAR_SHAPES)
            chosen_color = avatar_color.strip()
            if not re.match(r"^#[0-9a-fA-F]{6}$", chosen_color):
                chosen_color = random.choice(_AVATAR_COLORS)

            mcp_ids: list[str] = []
            server_ids: list[str] = ["srv-local"] if allow_local_host else []
            vault_ids: list[str] = []
            async with async_session_factory() as tool_db:
                if server_names.strip():
                    wanted_s = {n.strip().lower() for n in server_names.split(",") if n.strip()}
                    all_s = (await tool_db.execute(select(ServerHostRow))).scalars().all()
                    for s in all_s:
                        if s.name.lower() in wanted_s or s.id.lower() in wanted_s:
                            if s.id not in server_ids:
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
                    is_orchestrator=bool(is_orchestrator),
                    avatar_text=initials,
                    avatar_shape=chosen_shape,
                    avatar_color=chosen_color,
                    role=role.strip(),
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
                await write_bot_file(tool_db, bid, "SOUL.md", soul_md or f"# {name}\n\nRole: {role}\n", commit=False)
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
            out = f"Created bot '{created_name}' (id={bid}, model={created_model}, workspace={ws}, servers={len(server_ids)}, mcps={len(mcp_ids)}, vault={len(vault_ids)})"
            _log("orchestrator.create_bot", "system", name, out, int((time.perf_counter() - t0) * 1000))
            return out

        @tool
        async def update_bot(
            bot_name_or_id: str,
            new_name: str = "",
            role: str = "",
            model: str = "",
            workspace_dir: str = "",
            server_names: str = "",
            mcp_names: str = "",
            vault_refs: str = "",
            soul_md: str = "",
            rules_md: str = "",
            is_orchestrator: str = "",
            avatar_shape: str = "",
            avatar_color: str = "",
        ) -> str:
            """Update an existing bot's settings, avatar (avatar_shape: ghost/shield/magnifier/brain/rocket/cat/star/cloud/witch-hat/bunny/lightbulb/mug, avatar_color: #RRGGBB), workspace, SOUL.md, RULES.md, hosts, MCP servers, or Vault permissions (pass non-empty strings for fields to change; use 'NONE' to clear a permission list)."""
            t0 = time.perf_counter()
            async with async_session_factory() as tool_db:
                all_bots = (await tool_db.execute(select(BotRow))).scalars().all()
                q = bot_name_or_id.strip().lower()
                target = next((b for b in all_bots if b.id.lower() == q or b.name.lower() == q), None)
                if not target:
                    return f"Bot '{bot_name_or_id}' not found."
                if new_name.strip():
                    target.name = new_name.strip()
                if role.strip():
                    target.role = role.strip()
                if model.strip():
                    target.model = model.strip()
                if workspace_dir.strip():
                    ws = Path(workspace_dir).expanduser()
                    ws.mkdir(parents=True, exist_ok=True)
                    target.workspace_dir = str(ws)
                if is_orchestrator.strip().lower() in ("true", "false"):
                    target.is_orchestrator = is_orchestrator.strip().lower() == "true"
                if avatar_shape.strip().lower() in _AVATAR_SHAPES:
                    target.avatar_shape = avatar_shape.strip().lower()
                if re.match(r"^#[0-9a-fA-F]{6}$", avatar_color.strip()):
                    target.avatar_color = avatar_color.strip()
                if server_names.strip():
                    if server_names.strip().upper() == "NONE":
                        target.server_ids_json = "[]"
                    else:
                        wanted = {n.strip().lower() for n in server_names.split(",") if n.strip()}
                        all_s = (await tool_db.execute(select(ServerHostRow))).scalars().all()
                        s_ids = [s.id for s in all_s if s.name.lower() in wanted or s.id.lower() in wanted]
                        target.server_ids_json = json.dumps(s_ids)
                if mcp_names.strip():
                    if mcp_names.strip().upper() == "NONE":
                        target.mcp_ids_json = "[]"
                    else:
                        wanted = {n.strip().lower() for n in mcp_names.split(",") if n.strip()}
                        all_m = (await tool_db.execute(select(McpServerRow))).scalars().all()
                        m_ids = [m.id for m in all_m if m.name.lower() in wanted or m.id.lower() in wanted]
                        target.mcp_ids_json = json.dumps(m_ids)
                if vault_refs.strip():
                    if vault_refs.strip().upper() == "NONE":
                        target.vault_ids_json = "[]"
                    else:
                        wanted = {n.strip().lower() for n in vault_refs.split(",") if n.strip()}
                        all_v = (await tool_db.execute(select(VaultSecretRow))).scalars().all()
                        v_ids = [v.id for v in all_v if v.ref.lower() in wanted or v.id.lower() in wanted]
                        target.vault_ids_json = json.dumps(v_ids)
                if soul_md.strip():
                    await write_bot_file(tool_db, target.id, "SOUL.md", soul_md, commit=False)
                if rules_md.strip():
                    await write_bot_file(tool_db, target.id, "RULES.md", rules_md, commit=False)
                await tool_db.commit()
                t_name, t_id = target.name, target.id
            out = f"Updated bot '{t_name}' (id={t_id})."
            _log("orchestrator.update_bot", "system", bot_name_or_id, out, int((time.perf_counter() - t0) * 1000))
            return out

        @tool
        async def delete_bot(bot_name_or_id: str) -> str:
            """Delete a bot or group room by name or ID (cannot delete self)."""
            t0 = time.perf_counter()
            async with async_session_factory() as tool_db:
                all_bots = (await tool_db.execute(select(BotRow))).scalars().all()
                q = bot_name_or_id.strip().lower()
                target = next((b for b in all_bots if b.id.lower() == q or b.name.lower() == q), None)
                if not target:
                    return f"Bot '{bot_name_or_id}' not found."
                if target.id == bot.id:
                    return "Cannot delete self."
                t_name = target.name
                await tool_db.delete(target)
                await tool_db.commit()
            out = f"Deleted bot '{t_name}'."
            _log("orchestrator.delete_bot", "system", bot_name_or_id, out, int((time.perf_counter() - t0) * 1000))
            return out

        @tool
        async def create_group_room(
            name: str,
            role: str,
            member_names: str,
            workspace_dir: str = "",
        ) -> str:
            """Create a multi-agent group room with comma-separated member names and an assigned workspace folder."""
            t0 = time.perf_counter()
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
                    role=role.strip(),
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
                await write_bot_file(tool_db, gid, "SOUL.md", f"# {name}\n\nGroup room mission: {role}\n", commit=False)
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
            out = f"Created group room '{grp_name}' (id={gid}, members={[m['name'] for m in members]}, workspace={ws})"
            _log("orchestrator.create_group", "system", name, out, int((time.perf_counter() - t0) * 1000))
            return out

        @tool
        async def update_global_rules(rule_text: str, action: str = "append") -> str:
            """Safely append a rule to global RULES.md (action='append', never wipes existing rules) or remove matching lines (action='remove'). Orchestrator only."""
            t0 = time.perf_counter()
            clean = rule_text.strip()
            if not clean:
                return "Empty rule."
            async with async_session_factory() as tool_db:
                prof = await tool_db.get(UserProfileRow, 1)
                if not prof:
                    return "User profile not found."
                current = (prof.global_rules or "").rstrip()
                lines = current.splitlines() if current else []
                act = action.strip().lower()
                if act == "remove":
                    needle = clean.lower()
                    kept = [ln for ln in lines if needle not in ln.lower()]
                    removed = len(lines) - len(kept)
                    prof.global_rules = "\n".join(kept)
                    out = f"Removed {removed} matching line(s) from global RULES.md."
                elif act == "replace":
                    prof.global_rules = clean
                    out = f"Replaced global RULES.md ({len(clean)} chars)."
                else:
                    if any(clean.lower() in ln.lower() for ln in lines):
                        return "Rule already present in global RULES.md."
                    line = clean if clean.startswith("-") else f"- {clean}"
                    prof.global_rules = f"{current}\n{line}" if current else line
                    out = f"Appended rule to global RULES.md: {line}"
                await tool_db.commit()
            _log("orchestrator.update_global_rules", "system", f"{action}: {clean[:120]}", out, int((time.perf_counter() - t0) * 1000))
            return out

        tools_list.extend([list_bots, create_bot, update_bot, delete_bot, create_group_room, update_global_rules])

    mcp_tools = await build_langchain_tools_for_mcps(attached_mcps, tool_log)
    return tools_list + mcp_tools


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

        # Collect immediately following ToolMessages belonging to this assistant tool_calls batch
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
                # Guarantee every tool_call_id has a matching ToolMessage (e.g. if turn was aborted mid-tool)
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

    # Automatic Codex/Gemini-style compaction when active context exceeds threshold
    threshold = profile.compact_threshold_tokens if profile and profile.compact_threshold_tokens else 400000
    if est_tokens >= threshold:
        await compact_bot_history(db, room or bot, model_override=model_id)
        checkpoint_text, active_rows, _ = await load_active_context_messages(db, history_bot_id)

    allowed_server_ids = set(json.loads(bot.server_ids_json or "[]"))
    attached_mcp_ids = set(json.loads(bot.mcp_ids_json or "[]"))

    all_servers = (await db.execute(select(ServerHostRow))).scalars().all()
    allowed_servers = [s for s in all_servers if s.id in allowed_server_ids]

    all_mcps = (await db.execute(select(McpServerRow))).scalars().all()
    attached_mcps = [m for m in all_mcps if m.id in attached_mcp_ids]

    def _build_human_msg(raw_text: str, allow_vision: bool) -> HumanMessage:
        img_matches = re.findall(r"!\[[^\]]*\]\((/api/bots/([^/]+)/uploads/([^)]+))\)", raw_text)
        if not img_matches:
            return HumanMessage(content=raw_text)
        import base64
        import mimetypes

        m_low = model_id.lower()
        text_only_models = ("deepseek-chat", "deepseek-reasoner", "deepseek-v3", "deepseek-r1")
        vision_capable = allow_vision and not any(m_low == t or m_low.startswith(t + "-") for t in text_only_models)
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
    # Replay native AIMessage(tool_calls) + ToolMessage for the last 8 assistant turns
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
        db, bot, profile, allowed_servers, attached_mcps, checkpoint_text, other_bots=other_bots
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
        db, bot, profile, user_text, allowed_servers, attached_mcps, tool_log, blocks_log,
        conversation_context=recent_ctx,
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
        db, bot, profile, user_text, allowed_servers, attached_mcps, tool_log, blocks_log,
        pending_ui=pending_ui, message_id=reply_id, conversation_context=recent_ctx,
        reply_chat_id=target_chat_id,
    )

    # Eagerly insert the assistant MessageRow at turn start so every tool call can be durably persisted immediately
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
            seg for seg in segments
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

            # Ignore internal nested LLM calls (e.g. Guard JSON checks inside tool nodes)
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

        # If all plan steps are complete at end of turn, archive into completedPlan and clear active plan strip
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
            seg for seg in segments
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
        # Update the already-created MessageRow cleanly on Stop/abort (or remove it if truly empty)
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
