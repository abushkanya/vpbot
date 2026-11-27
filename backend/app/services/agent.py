"""LangChain / LangGraph agent runner with self-configuration, orchestrator, coding, Guard, compaction & MCP tools."""

import asyncio
import json
import platform
import time
from pathlib import Path
from typing import Any

from langchain.agents import create_agent
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_core.tools import tool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import (
    BotRow,
    McpServerRow,
    MessageRow,
    PublishedAppRow,
    ServerHostRow,
    TriggerRuleRow,
    UserProfileRow,
)
from app.services.compaction import (
    compact_bot_history,
    load_active_context_messages,
)
from app.services.guard import evaluate_command_safety
from app.services.llm import build_chat_model, record_usage
from app.services.mcp_manager import build_langchain_tools_for_mcps, inspect_mcp_server
from app.services.workspace import (
    bot_workspace_dir,
    build_topic_index,
    list_bot_files,
    read_bot_file,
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


def _build_system_prompt(
    bot: BotRow,
    profile: UserProfileRow | None,
    allowed_servers: list[ServerHostRow],
    attached_mcps: list[McpServerRow],
    checkpoint_text: str | None = None,
) -> str:
    """Assemble a cache-friendly system prompt: stable prefix first, volatile memory & topic index last."""
    soul = read_bot_file(bot.id, "SOUL.md").strip()
    bot_rules = read_bot_file(bot.id, "RULES.md").strip()
    memory = read_bot_file(bot.id, "MEMORY.md").strip()
    topic_index = build_topic_index(bot.id).strip()

    servers_desc = ", ".join(f"{s.name} ({s.connection_type}/{s.shell})" for s in allowed_servers) or "none"
    mcps_desc = ", ".join(f"{m.name} ({m.transport}, {m.status})" for m in attached_mcps) or "none"

    # --- STABLE PREFIX (maximizes provider Prompt Cache hits across turns) ---
    stable_parts = [
        f"You are {bot.name}. Role: {bot.role}.\n"
        f"Orchestrator privileges: {'YES (can create bots, group rooms, and delegate)' if bot.is_orchestrator else 'no'}\n"
        f"Workspace directory: {bot.workspace_dir}\n"
        f"Allowed hosts: {servers_desc}\n"
        f"Attached MCP servers: {mcps_desc}",
    ]
    if profile and profile.global_rules and profile.global_rules.strip():
        stable_parts.append(f"## Global RULES.md\n{profile.global_rules.strip()}")
    if bot_rules:
        stable_parts.append(f"## Bot RULES.md\n{bot_rules}")
    if soul:
        stable_parts.append(f"## SOUL.md\n{soul}")
    if profile and profile.about and profile.about.strip():
        stable_parts.append(f"## USER.md ({profile.name})\n{profile.about.strip()}")

    # --- VOLATILE SUFFIX (changes as memory evolves without invalidating stable prefix cache) ---
    volatile_parts: list[str] = []
    if memory:
        volatile_parts.append(f"## MEMORY.md\n{memory}")
    if topic_index:
        volatile_parts.append(
            "## Topic Files (call read_my_file when you need details)\n" + topic_index
        )
    if checkpoint_text:
        volatile_parts.append(f"## Compacted Conversation Checkpoint\n{checkpoint_text}")

    return "\n\n".join(stable_parts + volatile_parts)


def _resolve_code_path(bot: BotRow, raw_path: str) -> Path:
    base = Path(bot.workspace_dir) if bot.workspace_dir else bot_workspace_dir(bot.id)
    base.mkdir(parents=True, exist_ok=True)
    p = Path(raw_path).expanduser()
    return p if p.is_absolute() else (base / p)


async def _build_tools(
    db: AsyncSession,
    bot: BotRow,
    profile: UserProfileRow | None,
    user_text: str,
    allowed_servers: list[ServerHostRow],
    attached_mcps: list[McpServerRow],
    tool_log: list[dict[str, Any]],
) -> list[Any]:
    guard_mode = profile.guard_mode if profile and profile.guard_mode else "auto"

    def _log(tool_name: str, category: str, inp: str, out: str, dur_ms: int, status: str = "done") -> None:
        tool_log.append(
            {
                "id": f"tc-{int(time.time() * 1000)}-{len(tool_log)}",
                "tool": tool_name,
                "category": category,
                "input": inp[:400],
                "output": out[:800],
                "durationMs": dur_ms,
                "status": status,
            }
        )

    @tool
    def list_my_files() -> str:
        """List markdown memory, rules, and topic files in this bot's workspace."""
        t0 = time.perf_counter()
        files = list_bot_files(bot.id)
        out = "\n".join(f"- {f['name']} ({len(f['content'])} bytes)" for f in files) or "No files"
        _log("workspace.list_files", "system", bot.id, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def read_my_file(filename: str) -> str:
        """Read a markdown file (SOUL.md, RULES.md, MEMORY.md, or topic file) from this bot's workspace."""
        t0 = time.perf_counter()
        content = read_bot_file(bot.id, filename)
        out = content or f"File {filename} is empty or does not exist."
        _log("workspace.read_file", "system", filename, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def write_my_file(filename: str, content: str) -> str:
        """Write or update a markdown file (e.g. MEMORY.md, RULES.md, or topic notes) in this bot's workspace."""
        t0 = time.perf_counter()
        info = write_bot_file(bot.id, filename, content)
        out = f"Saved {info['name']} ({len(content)} chars)"
        _log("workspace.write_file", "system", filename, out, int((time.perf_counter() - t0) * 1000))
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
        text = target.read_text(encoding="utf-8", errors="replace")[:16000]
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
        )
        if verdict["action"] == "block":
            err = f"BLOCKED by Guard ({verdict['risk']}): {verdict['reason']}"
            _log("guard.block", "ssh", command, err, int((time.perf_counter() - t0) * 1000), "error")
            return err
        if verdict["action"] == "approve":
            msg = (
                f"APPROVAL REQUIRED by Guard ({verdict['risk']}): {verdict['reason']}. "
                f"Ask the user to explicitly confirm running: `{command}`"
            )
            _log("guard.approve", "ssh", command, msg, int((time.perf_counter() - t0) * 1000), "error")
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
            res = f"[exit {code}]\n{output}" if output else f"[exit {code}]"
            _log("host.run", "ssh", f"{target.name}: {command}", res, dur, "done" if code == 0 else "error")
            return res

        from app.services.ssh_manager import run_ssh_command

        code, output = await run_ssh_command(target, command)
        dur = int((time.perf_counter() - t0) * 1000)
        res = f"[exit {code}]\n{output}" if output else f"[exit {code}]"
        _log("ssh.run", "ssh", f"{target.name}: {command}", res, dur, "done" if code == 0 else "error")
        return res

    @tool
    async def list_mcp_servers() -> str:
        """List all configured MCP servers in vpbot and whether they are attached to this bot."""
        t0 = time.perf_counter()
        rows = (await db.execute(select(McpServerRow))).scalars().all()
        cur_ids = set(json.loads(bot.mcp_ids_json or "[]"))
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
        attach_to_me: bool = True,
    ) -> str:
        """Add or update an MCP server ('http' or 'stdio'), probe its tools, and optionally attach it to this bot."""
        t0 = time.perf_counter()
        existing = (
            await db.execute(select(McpServerRow).where(McpServerRow.name == name.strip()))
        ).scalar_one_or_none()
        if existing:
            row = existing
            row.endpoint = endpoint.strip()
            row.transport = transport
            if description:
                row.description = description
        else:
            row = McpServerRow(
                id=f"mcp-{int(time.time() * 1000)}",
                name=name.strip(),
                description=description or f"Configured by {bot.name}",
                category="Продуктивность",
                transport=transport,
                auth_type="none",
                endpoint=endpoint.strip(),
                enabled=True,
            )
            db.add(row)
        await db.commit()
        info = await inspect_mcp_server(row)
        row.status = info["status"]
        row.tools_count = info["toolsCount"]
        if attach_to_me:
            cur_ids = json.loads(bot.mcp_ids_json or "[]")
            if row.id not in cur_ids:
                cur_ids.append(row.id)
                bot.mcp_ids_json = json.dumps(cur_ids)
        await db.commit()
        dur = int((time.perf_counter() - t0) * 1000)
        tool_names = [t["name"] for t in info["tools"][:10]]
        out = (
            f"MCP '{row.name}' saved: status={row.status}, tools={row.tools_count}"
            + (f" ({', '.join(tool_names)})" if tool_names else "")
            + (f" | error={info['error']}" if info["error"] else "")
        )
        _log("mcp.configure", "mcp", f"{name} -> {endpoint}", out, dur, "done" if row.status == "connected" else "error")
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
        db.add(trg)
        await db.commit()
        out = f"Created script trigger '{trg.name}' ({trg.schedule}) at {script_path}"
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
        db.add(app)
        await db.commit()
        out = f"Published '{app.name}' at https://{app.domain} ({app.server_name}:{app.port})"
        _log("apps.publish", "system", f"{name} -> {domain}", out, int((time.perf_counter() - t0) * 1000))
        return out

    tools_list: list[Any] = [
        list_my_files,
        read_my_file,
        write_my_file,
        list_directory,
        read_code_file,
        write_code_file,
        run_command,
        list_mcp_servers,
        configure_mcp_server,
        create_script_trigger,
        publish_site,
    ]

    # --- Orchestrator-only tools (create bots, create group rooms, delegate) ---
    if bot.is_orchestrator:

        @tool
        async def create_bot(
            name: str,
            role: str,
            model: str = "",
            soul_md: str = "",
            rules_md: str = "",
            workspace_dir: str = "",
            allow_local_host: bool = True,
            mcp_names: str = "",
        ) -> str:
            """Create a new specialized bot with custom role, model, SOUL.md, RULES.md, workspace, and MCP/host permissions."""
            t0 = time.perf_counter()
            bid = f"bot-{int(time.time() * 1000)}"
            ws = Path(workspace_dir).expanduser() if workspace_dir.strip() else bot_workspace_dir(bid)
            ws.mkdir(parents=True, exist_ok=True)
            write_bot_file(bid, "SOUL.md", soul_md or f"# {name}\n\nRole: {role}\n")
            write_bot_file(bid, "RULES.md", rules_md or "# Bot Rules\n\n- Follow global RULES.md.\n")
            write_bot_file(bid, "MEMORY.md", "# Long-Term Memory\n\n")

            mcp_ids: list[str] = []
            if mcp_names.strip():
                wanted = {n.strip().lower() for n in mcp_names.split(",") if n.strip()}
                all_m = (await db.execute(select(McpServerRow))).scalars().all()
                mcp_ids = [m.id for m in all_m if m.name.lower() in wanted]

            initials = "".join(w[0].upper() for w in name.strip().split()[:2]) or "B"
            new_bot = BotRow(
                id=bid,
                name=name.strip(),
                kind="single",
                avatar_text=initials,
                avatar_shape="rocket",
                avatar_color="#34D399",
                role=role.strip(),
                summary_status="Создан оркестратором",
                model=model.strip() or bot.model,
                provider_id=bot.provider_id,
                status="idle",
                workspace_dir=str(ws),
                server_ids_json=json.dumps(["srv-local"] if allow_local_host else []),
                mcp_ids_json=json.dumps(mcp_ids),
                vault_ids_json="[]",
            )
            db.add(new_bot)
            db.add(
                MessageRow(
                    id=f"init-{int(time.time() * 1000)}",
                    bot_id=bid,
                    sender_role="system",
                    sender_name=bot.name,
                    content=f"Бот «{new_bot.name}» создан оркестратором ({new_bot.model}).",
                )
            )
            await db.commit()
            out = f"Created bot '{new_bot.name}' (id={bid}, model={new_bot.model}, workspace={ws}, mcps={len(mcp_ids)})"
            _log("orchestrator.create_bot", "system", name, out, int((time.perf_counter() - t0) * 1000))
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
            write_bot_file(gid, "SOUL.md", f"# {name}\n\nGroup room mission: {role}\n")
            write_bot_file(gid, "RULES.md", "# Room Rules\n\n- Collaborate concisely.\n")
            write_bot_file(gid, "MEMORY.md", "# Shared Room Memory\n\n")

            colors = ["#60A5FA", "#34D399", "#F472B6", "#FBBF24", "#A78BFA"]
            shapes = ["brain", "rocket", "shield", "cat", "star"]
            members = []
            for idx, raw_m in enumerate([x.strip() for x in member_names.split(",") if x.strip()]):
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

            grp = BotRow(
                id=gid,
                name=name.strip(),
                kind="group",
                avatar_text="GR",
                role=role.strip(),
                summary_status=f"Комната · {len(members)} агента",
                model=bot.model,
                provider_id=bot.provider_id,
                status="idle",
                workspace_dir=str(ws),
                members_json=json.dumps(members, ensure_ascii=False),
                server_ids_json=json.dumps(["srv-local"]),
                mcp_ids_json="[]",
                vault_ids_json="[]",
            )
            db.add(grp)
            db.add(
                MessageRow(
                    id=f"init-{int(time.time() * 1000)}",
                    bot_id=gid,
                    sender_role="system",
                    sender_name=bot.name,
                    content=f"Комната «{grp.name}» создана. Рабочая папка: `{ws}`.",
                )
            )
            await db.commit()
            out = f"Created group room '{grp.name}' (id={gid}, members={[m['name'] for m in members]}, workspace={ws})"
            _log("orchestrator.create_group", "system", name, out, int((time.perf_counter() - t0) * 1000))
            return out

        @tool
        async def delegate_to_bot(bot_name: str, task: str) -> str:
            """Delegate a task to another bot by name and return its response."""
            t0 = time.perf_counter()
            all_bots = (await db.execute(select(BotRow))).scalars().all()
            target = next((b for b in all_bots if b.name.lower() == bot_name.strip().lower()), None)
            if not target:
                out = f"Bot '{bot_name}' not found. Available: {[b.name for b in all_bots]}"
                _log("orchestrator.delegate", "system", bot_name, out, 0, "error")
                return out
            res = await run_bot_turn(db, target, task)
            dur = int((time.perf_counter() - t0) * 1000)
            reply = str(res.get("content", ""))
            _log("orchestrator.delegate", "system", f"{target.name}: {task[:120]}", reply[:400], dur)
            return f"[{target.name}]: {reply}"

        tools_list.extend([create_bot, create_group_room, delegate_to_bot])

    mcp_tools = await build_langchain_tools_for_mcps(attached_mcps, tool_log)
    return tools_list + mcp_tools


async def _prepare_turn_context(
    db: AsyncSession,
    bot: BotRow,
    user_text: str,
    model_id: str,
):
    profile = await db.get(UserProfileRow, 1)
    checkpoint_text, active_rows, est_tokens = await load_active_context_messages(db, bot.id)

    # Automatic Codex/Gemini-style compaction when active context exceeds threshold
    threshold = profile.compact_threshold_tokens if profile and profile.compact_threshold_tokens else 400000
    if est_tokens >= threshold:
        await compact_bot_history(db, bot, model_override=model_id)
        checkpoint_text, active_rows, _ = await load_active_context_messages(db, bot.id)

    allowed_server_ids = set(json.loads(bot.server_ids_json or "[]"))
    attached_mcp_ids = set(json.loads(bot.mcp_ids_json or "[]"))

    all_servers = (await db.execute(select(ServerHostRow))).scalars().all()
    allowed_servers = [s for s in all_servers if s.id in allowed_server_ids]

    all_mcps = (await db.execute(select(McpServerRow))).scalars().all()
    attached_mcps = [m for m in all_mcps if m.id in attached_mcp_ids]

    lc_messages: list[Any] = []
    for row in active_rows:
        if row.sender_role == "user":
            lc_messages.append(HumanMessage(content=row.content))
        elif row.sender_role == "bot":
            lc_messages.append(AIMessage(content=row.content))
    if not lc_messages or not isinstance(lc_messages[-1], HumanMessage) or lc_messages[-1].content != user_text:
        lc_messages.append(HumanMessage(content=user_text))

    system_prompt = _build_system_prompt(bot, profile, allowed_servers, attached_mcps, checkpoint_text)
    return profile, allowed_servers, attached_mcps, lc_messages, system_prompt


async def run_bot_turn(
    db: AsyncSession,
    bot: BotRow,
    user_text: str,
    model_override: str | None = None,
) -> dict[str, Any]:
    """Run one full LangGraph agent turn, persist assistant message and usage."""
    model_id = model_override or bot.model
    tool_log: list[dict[str, Any]] = []

    profile, allowed_servers, attached_mcps, lc_messages, system_prompt = await _prepare_turn_context(
        db, bot, user_text, model_id
    )
    all_tools = await _build_tools(db, bot, profile, user_text, allowed_servers, attached_mcps, tool_log)

    llm = await build_chat_model(db, model_id=model_id)
    agent = create_agent(
        model=llm,
        tools=all_tools,
        system_prompt=SystemMessage(content=system_prompt),
    )

    t0 = time.perf_counter()
    result = await agent.ainvoke({"messages": lc_messages})
    duration_ms = int((time.perf_counter() - t0) * 1000)
    out_messages = result.get("messages", [])

    reply_text = ""
    total_in = 0
    total_out = 0
    total_cached = 0
    for msg in out_messages:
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
    )
    db.add(reply_row)
    bot.status = "idle"
    bot.summary_status = reply_text.replace("\n", " ").strip()[:60]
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
):
    """Stream token deltas, reasoning deltas, and tool-call updates as SSE JSON payloads."""
    model_id = model_override or bot.model
    tool_log: list[dict[str, Any]] = []
    emitted_tools = 0

    profile, allowed_servers, attached_mcps, lc_messages, system_prompt = await _prepare_turn_context(
        db, bot, user_text, model_id
    )
    all_tools = await _build_tools(db, bot, profile, user_text, allowed_servers, attached_mcps, tool_log)

    llm = await build_chat_model(db, model_id=model_id)
    agent = create_agent(
        model=llm,
        tools=all_tools,
        system_prompt=SystemMessage(content=system_prompt),
    )

    chunks: list[str] = []
    reasoning_chunks: list[str] = []
    total_in = 0
    total_out = 0
    total_cached = 0
    t_stream_start = time.perf_counter()
    first_token_t: float | None = None

    async for event in agent.astream({"messages": lc_messages}, stream_mode="messages"):
        msg = event[0] if isinstance(event, tuple) else event
        while emitted_tools < len(tool_log):
            yield {"type": "tool_call", "toolCall": tool_log[emitted_tools]}
            emitted_tools += 1

        if isinstance(msg, AIMessage):
            extra = getattr(msg, "additional_kwargs", None) or {}
            r_delta = extra.get("reasoning_content")
            if isinstance(r_delta, str) and r_delta:
                if first_token_t is None:
                    first_token_t = time.perf_counter()
                reasoning_chunks.append(r_delta)
                yield {"type": "reasoning", "delta": r_delta}

            if isinstance(msg.content, str) and msg.content:
                if first_token_t is None:
                    first_token_t = time.perf_counter()
                chunks.append(msg.content)
                yield {"type": "token", "delta": msg.content}

            meta = getattr(msg, "usage_metadata", None) or {}
            if meta:
                total_in += int(meta.get("input_tokens", 0) or 0)
                total_out += int(meta.get("output_tokens", 0) or 0)
                details = meta.get("input_token_details") or {}
                total_cached += int(details.get("cache_read", 0) or 0)

    while emitted_tools < len(tool_log):
        yield {"type": "tool_call", "toolCall": tool_log[emitted_tools]}
        emitted_tools += 1

    duration_ms = int((time.perf_counter() - t_stream_start) * 1000)
    gen_seconds = max(0.05, time.perf_counter() - (first_token_t or t_stream_start))
    est_out = total_out if total_out > 0 else max(1, len(chunks) + len(reasoning_chunks))
    tokens_per_sec = round(est_out / gen_seconds, 1)

    reply_text = "".join(chunks).strip() or "Готово."
    reasoning_text = "".join(reasoning_chunks).strip() or None
    await record_usage(db, bot.id, model_id, total_in, total_out, total_cached)

    reply_row = MessageRow(
        id=f"b-{int(time.time() * 1000)}",
        bot_id=bot.id,
        sender_role="bot",
        sender_name=bot.name,
        sender_badge=model_id,
        content=reply_text,
        tool_calls_json=json.dumps(tool_log, ensure_ascii=False) if tool_log else None,
    )
    db.add(reply_row)
    bot.status = "idle"
    bot.summary_status = reply_text.replace("\n", " ").strip()[:60]
    await db.commit()

    yield {
        "type": "done",
        "assistantMessage": {
            "id": reply_row.id,
            "senderRole": "bot",
            "senderName": reply_row.sender_name,
            "senderBadge": reply_row.sender_badge,
            "timestamp": reply_row.created_at.strftime("%H:%M") if reply_row.created_at else "",
            "content": reply_row.content,
            "reasoning": reasoning_text,
            "tokensPerSec": tokens_per_sec,
            "durationMs": duration_ms,
            "toolCalls": tool_log or None,
        },
        "summaryStatus": bot.summary_status,
        "memoryFiles": list_bot_files(bot.id),
    }
