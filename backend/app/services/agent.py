"""LangChain / LangGraph agent runner with built-in self-configuration and MCP tools."""

import asyncio
import json
import platform
import time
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
    ServerHostRow,
    TriggerRuleRow,
    UserProfileRow,
)
from app.services.llm import build_chat_model, record_usage
from app.services.mcp_manager import build_langchain_tools_for_mcps, inspect_mcp_server
from app.services.workspace import build_topic_index, list_bot_files, read_bot_file, write_bot_file


async def _run_local_command(command: str, timeout: int = 30) -> tuple[int, str]:
    """Execute a one-shot shell command on the local host."""
    if platform.system().lower().startswith("win"):
        proc = await asyncio.create_subprocess_exec(
            "pwsh",
            "-NoProfile",
            "-Command",
            command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
    else:
        proc = await asyncio.create_subprocess_shell(
            command,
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

    return "\n\n".join(stable_parts + volatile_parts)


async def run_bot_turn(
    db: AsyncSession,
    bot: BotRow,
    user_text: str,
    model_override: str | None = None,
) -> dict[str, Any]:
    """Run one full LangGraph agent turn, persist assistant message and usage."""
    model_id = model_override or bot.model
    profile = await db.get(UserProfileRow, 1)

    allowed_server_ids = set(json.loads(bot.server_ids_json or "[]"))
    attached_mcp_ids = set(json.loads(bot.mcp_ids_json or "[]"))

    all_servers = (await db.execute(select(ServerHostRow))).scalars().all()
    allowed_servers = [s for s in all_servers if s.id in allowed_server_ids]

    all_mcps = (await db.execute(select(McpServerRow))).scalars().all()
    attached_mcps = [m for m in all_mcps if m.id in attached_mcp_ids]

    tool_log: list[dict[str, Any]] = []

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

    # --- Built-in vpbot tools so the agent can configure and operate the OS ---

    @tool
    def list_my_files() -> str:
        """List markdown memory and topic files in this bot's workspace."""
        t0 = time.perf_counter()
        files = list_bot_files(bot.id)
        out = "\n".join(f"- {f['name']} ({len(f['content'])} bytes)" for f in files) or "No files"
        _log("workspace.list_files", "system", bot.id, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def read_my_file(filename: str) -> str:
        """Read a markdown file (e.g. SOUL.md, MEMORY.md, or a topic file) from this bot's workspace."""
        t0 = time.perf_counter()
        content = read_bot_file(bot.id, filename)
        out = content or f"File {filename} is empty or does not exist."
        _log("workspace.read_file", "system", filename, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def write_my_file(filename: str, content: str) -> str:
        """Write or update a markdown file (e.g. MEMORY.md or topic notes) in this bot's workspace."""
        t0 = time.perf_counter()
        info = write_bot_file(bot.id, filename, content)
        out = f"Saved {info['name']} ({len(content)} chars)"
        _log("workspace.write_file", "system", filename, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def run_command(command: str, host_name: str = "local") -> str:
        """Execute a one-shot shell command on an allowed host (default: local host)."""
        t0 = time.perf_counter()
        target = None
        for s in allowed_servers:
            if s.is_local and host_name in ("local", "vpbot-host", s.name):
                target = s
                break
            if host_name.lower() in s.name.lower() or host_name == s.host:
                target = s
                break
        if not target:
            err = f"Host '{host_name}' is not in this bot's allowed server list."
            _log("host.run", "ssh", f"{host_name}: {command}", err, 0, "error")
            return err

        if target.is_local:
            code, output = await _run_local_command(command)
            dur = int((time.perf_counter() - t0) * 1000)
            res = f"[exit {code}]\n{output}" if output else f"[exit {code}]"
            _log("host.run", "ssh", f"{target.name}: {command}", res, dur, "done" if code == 0 else "error")
            return res

        # Remote SSH execution via ssh_manager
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
        lines = [
            f"- {r.name} | {r.transport} | {r.endpoint} | status={r.status} | tools={r.tools_count} | attached={r.id in cur_ids}"
            for r in rows
        ]
        out = "\n".join(lines) or "No MCP servers configured yet."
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
        """Add or update an MCP server (transport: 'http' or 'stdio'), test its tools, and optionally attach it to this bot."""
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
        """Create a script-based automation trigger. The script prints 'DO NOT TRIGGER' to skip or 'TRIGGER: <data>' to wake this bot."""
        t0 = time.perf_counter()
        safe_name = "".join(c for c in script_filename if c.isalnum() or c in (".", "_", "-")) or "check.py"
        script_path = settings.triggers_dir / safe_name
        script_path.write_text(script_code, encoding="utf-8")

        interval_label = f"every {max(1, interval_seconds // 60)}m"
        trg = TriggerRuleRow(
            id=f"trg-{int(time.time() * 1000)}",
            name=name.strip(),
            type="event",
            schedule=f"{interval_label} · {safe_name}",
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

    builtin_tools = [
        list_my_files,
        read_my_file,
        write_my_file,
        run_command,
        list_mcp_servers,
        configure_mcp_server,
        create_script_trigger,
    ]
    mcp_tools = await build_langchain_tools_for_mcps(attached_mcps, tool_log)
    all_tools = builtin_tools + mcp_tools

    # Build recent chat history (last 24 messages)
    history_rows = (
        await db.execute(
            select(MessageRow)
            .where(MessageRow.bot_id == bot.id)
            .order_by(MessageRow.created_at.desc())
            .limit(24)
        )
    ).scalars().all()
    history_rows = list(reversed(history_rows))

    lc_messages: list[Any] = []
    for row in history_rows:
        if row.sender_role == "user":
            lc_messages.append(HumanMessage(content=row.content))
        elif row.sender_role == "bot":
            lc_messages.append(AIMessage(content=row.content))
    # Ensure latest user message is included
    if not lc_messages or not isinstance(lc_messages[-1], HumanMessage) or lc_messages[-1].content != user_text:
        lc_messages.append(HumanMessage(content=user_text))

    system_prompt = _build_system_prompt(bot, profile, allowed_servers, attached_mcps)
    llm = await build_chat_model(db, model_id=model_id)
    agent = create_agent(
        model=llm,
        tools=all_tools,
        system_prompt=SystemMessage(content=system_prompt),
    )

    result = await agent.ainvoke({"messages": lc_messages})
    out_messages = result.get("messages", [])

    # Extract final AI text and aggregate token usage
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

    # Save assistant reply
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
    """Stream token deltas and tool-call updates as SSE JSON payloads."""
    model_id = model_override or bot.model
    profile = await db.get(UserProfileRow, 1)

    allowed_server_ids = set(json.loads(bot.server_ids_json or "[]"))
    attached_mcp_ids = set(json.loads(bot.mcp_ids_json or "[]"))

    all_servers = (await db.execute(select(ServerHostRow))).scalars().all()
    allowed_servers = [s for s in all_servers if s.id in allowed_server_ids]

    all_mcps = (await db.execute(select(McpServerRow))).scalars().all()
    attached_mcps = [m for m in all_mcps if m.id in attached_mcp_ids]

    tool_log: list[dict[str, Any]] = []
    emitted_tools = 0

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
        """List markdown memory and topic files in this bot's workspace."""
        t0 = time.perf_counter()
        files = list_bot_files(bot.id)
        out = "\n".join(f"- {f['name']} ({len(f['content'])} bytes)" for f in files) or "No files"
        _log("workspace.list_files", "system", bot.id, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def read_my_file(filename: str) -> str:
        """Read a markdown file from this bot's workspace."""
        t0 = time.perf_counter()
        content = read_bot_file(bot.id, filename)
        out = content or f"File {filename} is empty or does not exist."
        _log("workspace.read_file", "system", filename, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    def write_my_file(filename: str, content: str) -> str:
        """Write or update a markdown file in this bot's workspace."""
        t0 = time.perf_counter()
        info = write_bot_file(bot.id, filename, content)
        out = f"Saved {info['name']} ({len(content)} chars)"
        _log("workspace.write_file", "system", filename, out, int((time.perf_counter() - t0) * 1000))
        return out

    @tool
    async def run_command(command: str, host_name: str = "local") -> str:
        """Execute a one-shot shell command on an allowed host (default: local host)."""
        t0 = time.perf_counter()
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
            code, output = await _run_local_command(command)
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
        """List all configured MCP servers in vpbot."""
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
        """Add or update an MCP server, test its tools, and optionally attach it to this bot."""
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
        out = f"Created script trigger '{trg.name}' ({trg.schedule})"
        _log("trigger.create_script", "system", safe_name, out, int((time.perf_counter() - t0) * 1000))
        return out

    all_tools = [
        list_my_files,
        read_my_file,
        write_my_file,
        run_command,
        list_mcp_servers,
        configure_mcp_server,
        create_script_trigger,
    ] + await build_langchain_tools_for_mcps(attached_mcps, tool_log)

    history_rows = list(
        reversed(
            (
                await db.execute(
                    select(MessageRow)
                    .where(MessageRow.bot_id == bot.id)
                    .order_by(MessageRow.created_at.desc())
                    .limit(24)
                )
            ).scalars().all()
        )
    )
    lc_messages: list[Any] = []
    for row in history_rows:
        if row.sender_role == "user":
            lc_messages.append(HumanMessage(content=row.content))
        elif row.sender_role == "bot":
            lc_messages.append(AIMessage(content=row.content))
    if not lc_messages or not isinstance(lc_messages[-1], HumanMessage) or lc_messages[-1].content != user_text:
        lc_messages.append(HumanMessage(content=user_text))

    system_prompt = _build_system_prompt(bot, profile, allowed_servers, attached_mcps)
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
        # Flush newly recorded tool calls live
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
