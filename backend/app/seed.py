"""Idempotent initial database seeding."""

import json
import platform
import shutil
from pathlib import Path
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import (
    BotDocumentRow,
    BotRow,
    MessageRow,
    ProviderRow,
    ServerHostRow,
    TriggerRuleRow,
    UsageEventRow,
    UserProfileRow,
)
from app.services.vault import vault_crypto
from app.services.workspace import (
    bot_workspace_dir,
    migrate_legacy_bot_files_to_db,
    write_bot_file,
)


def mask_key(key: str) -> str:
    if not key:
        return "no-key"
    if len(key) <= 10:
        return "••••••"
    return f"{key[:5]}••••••••••{key[-4:]}"


async def seed_database(db: AsyncSession) -> None:
    """Ensure baseline profile, local host, and main orchestrator bot exist."""
    # 1. User profile
    profile = await db.get(UserProfileRow, 1)
    if not profile:
        db.add(
            UserProfileRow(
                id=1,
                name="Nyaa",
                about="- Personal AI Agent OS owner.\n- Prefers concise, direct answers.",
                allow_agents_to_edit_about=True,
                global_rules=(
                    "- Be concise and practical.\n"
                    "- Ask for HITL approval before destructive or mutating server commands."
                ),
                guard_model="",
                reviewer_model="",
                summarizer_model="",
                formula_copy_mode="dual",
            )
        )

    # 2. Local host node
    local_srv = await db.get(ServerHostRow, "srv-local")
    if not local_srv:
        is_win = platform.system().lower().startswith("win")
        db.add(
            ServerHostRow(
                id="srv-local",
                name="vpbot-host (local)",
                host="127.0.0.1",
                port=22,
                username="local",
                is_local=True,
                connection_type="local",
                shell="pwsh" if is_win else "bash",
                telemetry_configured=True,
                specs=f"{platform.system()} {platform.machine()} · local host",
                status="online",
                cpu=12,
                ram=38,
                disk=42,
                tags_json=json.dumps(["local", "host"]),
            )
        )

    # 4. One-time migration: rename legacy default orchestrator ID 'bot-batya' -> 'main'
    legacy_bot = await db.get(BotRow, "bot-batya")
    existing_main = await db.get(BotRow, "main")
    if legacy_bot and not existing_main:
        old_dir = Path(legacy_bot.workspace_dir) if legacy_bot.workspace_dir else bot_workspace_dir("bot-batya")
        new_dir = bot_workspace_dir("main")
        if old_dir.exists() and old_dir != new_dir:
            if new_dir.exists() and not any(new_dir.iterdir()):
                new_dir.rmdir()
            if not new_dir.exists():
                shutil.move(str(old_dir), str(new_dir))
            else:
                for item in old_dir.iterdir():
                    dest = new_dir / item.name
                    if not dest.exists():
                        shutil.move(str(item), str(dest))

        cloned = BotRow(
            id="main",
            name=legacy_bot.name,
            kind=legacy_bot.kind,
            pinned=legacy_bot.pinned,
            is_orchestrator=legacy_bot.is_orchestrator,
            avatar_text=legacy_bot.avatar_text,
            avatar_bg=legacy_bot.avatar_bg,
            avatar_shape=legacy_bot.avatar_shape,
            avatar_color=legacy_bot.avatar_color,
            role=legacy_bot.role,
            summary_status=legacy_bot.summary_status,
            model=legacy_bot.model,
            provider_id=legacy_bot.provider_id,
            status=legacy_bot.status,
            workspace_dir=str(new_dir),
            memory_limit_kb=legacy_bot.memory_limit_kb,
            goal_json=legacy_bot.goal_json,
            members_json=legacy_bot.members_json,
            room_bulletin=legacy_bot.room_bulletin,
            room_responder_json=legacy_bot.room_responder_json,
            room_max_hops=legacy_bot.room_max_hops,
            mcp_ids_json=legacy_bot.mcp_ids_json,
            server_ids_json=legacy_bot.server_ids_json,
            vault_ids_json=legacy_bot.vault_ids_json,
            browser_engine=legacy_bot.browser_engine,
            created_at=legacy_bot.created_at,
        )
        db.add(cloned)
        await db.flush()

        await db.execute(update(MessageRow).where(MessageRow.bot_id == "bot-batya").values(bot_id="main"))
        await db.execute(update(BotDocumentRow).where(BotDocumentRow.bot_id == "bot-batya").values(bot_id="main"))
        await db.execute(update(TriggerRuleRow).where(TriggerRuleRow.bot_id == "bot-batya").values(bot_id="main"))
        await db.execute(update(UsageEventRow).where(UsageEventRow.bot_id == "bot-batya").values(bot_id="main"))

        # Update any group rooms referencing 'bot-batya'
        rooms = (await db.execute(select(BotRow).where(BotRow.kind == "group"))).scalars().all()
        for rm in rooms:
            if rm.members_json and "bot-batya" in rm.members_json:
                rm.members_json = rm.members_json.replace('"bot-batya"', '"main"')
            if rm.room_responder_json and "bot-batya" in rm.room_responder_json:
                rm.room_responder_json = rm.room_responder_json.replace('"bot-batya"', '"main"')

        await db.execute(delete(BotRow).where(BotRow.id == "bot-batya"))
        await db.flush()

    # Rename legacy "Батя" / "VPBOT" main orchestrator to neutral "VPBot"
    main_row = await db.get(BotRow, "main")
    if main_row and main_row.name in ("Батя", "VPBOT"):
        main_row.name = "VPBot"
        main_row.avatar_text = "V"
        if main_row.role == "Главный оркестратор · MCP · Серверы · Автоматизации":
            main_row.role = "Main Orchestrator · MCP · Servers · Automations"
        if main_row.summary_status in ("Готов к работе", "Готов к задачам"):
            main_row.summary_status = "Ready"
        await db.flush()

    # 5. Main orchestrator bot ("main") if no bots exist
    existing_bot = (await db.execute(select(BotRow).limit(1))).scalar_one_or_none()
    if not existing_bot:
        main_dir = bot_workspace_dir("main")
        db.add(
            BotRow(
                id="main",
                name="VPBot",
                kind="single",
                pinned=True,
                is_orchestrator=True,
                avatar_text="V",
                avatar_bg="bg-zinc-900 text-white",
                avatar_shape="ghost",
                avatar_color="#60A5FA",
                role="Main Orchestrator · MCP · Servers · Automations",
                summary_status="Ready",
                model="",
                provider_id="",
                status="idle",
                workspace_dir=str(main_dir),
                memory_limit_kb=16,
                mcp_ids_json="[]",
                server_ids_json=json.dumps(["srv-local"]),
                vault_ids_json="[]",
                browser_engine="chromium-stealth",
            )
        )
        await db.flush()
        await write_bot_file(
            db,
            "main",
            "SOUL.md",
            (
                "# Main Orchestrator\n\n"
                "You are the main personal orchestrator in vpbot.\n"
                "- Answer concisely and practically in the user's language.\n"
                "- You can manage memory, configure MCP servers, inspect hosts, "
                "and run commands when the user asks.\n"
                "- Always explain risky actions clearly before executing them.\n"
            ),
            commit=False,
        )
        await write_bot_file(
            db,
            "main",
            "RULES.md",
            "# Bot Rules\n\n- Follow global RULES.md.\n",
            commit=False,
        )
        await write_bot_file(
            db,
            "main",
            "MEMORY.md",
            "# Long-Term Memory\n\n- Connected to live vpbot FastAPI + LangChain backend.\n",
            commit=False,
        )
        db.add(
            MessageRow(
                id="msg-welcome-main",
                bot_id="main",
                sender_role="system",
                sender_name="vpbot",
                content="Backend connected. Add a provider in Settings → Providers and start any task.",
            )
        )

    # One-time migration of any legacy *.md files on disk into PostgreSQL bot_documents
    await migrate_legacy_bot_files_to_db(db)

    # Reset any bots left in 'working' state from a previous interrupted server run
    await db.execute(update(BotRow).where(BotRow.status == "working").values(status="idle"))
    await db.commit()
