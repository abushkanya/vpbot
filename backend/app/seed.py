"""Idempotent initial database seeding."""

import json
import platform
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import (
    BotRow,
    MessageRow,
    ProviderRow,
    ServerHostRow,
    UserProfileRow,
)
from app.services.vault import vault_crypto
from app.services.workspace import bot_workspace_dir, write_bot_file


def mask_key(key: str) -> str:
    if not key:
        return "no-key"
    if len(key) <= 10:
        return "••••••"
    return f"{key[:5]}••••••••••{key[-4:]}"


async def seed_database(db: AsyncSession) -> None:
    """Ensure baseline profile, default .env provider, local host, and main bot exist."""
    # 1. User profile
    profile = await db.get(UserProfileRow, 1)
    if not profile:
        default_model = settings.openai_compatible_model or "deepseek-chat"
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
                guard_model=default_model,
                reviewer_model=default_model,
                summarizer_model=default_model,
                formula_copy_mode="dual",
            )
        )

    # 2. Default provider from root .env (only when OPENAI_COMPATIBLE_KEY is actually provided)
    prov = await db.get(ProviderRow, "prov-env-default")
    default_model = settings.openai_compatible_model or "deepseek-chat"
    if not prov and settings.openai_compatible_key:
        models_list = [{"id": default_model, "enabled": True}]
        if "deepseek" in settings.openai_compatible_endpoint.lower() and default_model != "deepseek-reasoner":
            models_list.append({"id": "deepseek-reasoner", "enabled": True})

        db.add(
            ProviderRow(
                id="prov-env-default",
                name="DeepSeek (.env)" if "deepseek" in settings.openai_compatible_endpoint.lower() else "Default Provider (.env)",
                base_url=settings.openai_compatible_endpoint.rstrip("/"),
                api_key_enc=vault_crypto.encrypt_text(settings.openai_compatible_key),
                api_key_masked=mask_key(settings.openai_compatible_key),
                models_json=json.dumps(models_list),
                active=True,
                latency_ms=220,
            )
        )
    elif prov and settings.openai_compatible_key and not prov.api_key_enc:
        prov.api_key_enc = vault_crypto.encrypt_text(settings.openai_compatible_key)
        prov.api_key_masked = mask_key(settings.openai_compatible_key)

    # 3. Local host node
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

    # 4. Main orchestrator bot ("Батя") if no bots exist
    existing_bot = (await db.execute(select(BotRow).limit(1))).scalar_one_or_none()
    if not existing_bot:
        batya_dir = bot_workspace_dir("bot-batya")
        write_bot_file(
            "bot-batya",
            "SOUL.md",
            (
                "# Батя\n\n"
                "You are the main personal orchestrator in vpbot.\n"
                "- Answer concisely and practically in the user's language.\n"
                "- You can manage memory files, configure MCP servers, inspect hosts, "
                "and run commands when the user asks.\n"
                "- Always explain risky actions clearly before executing them.\n"
            ),
        )
        write_bot_file(
            "bot-batya",
            "MEMORY.md",
            "# Long-Term Memory\n\n- Connected to live vpbot FastAPI + LangChain backend.\n",
        )

        db.add(
            BotRow(
                id="bot-batya",
                name="Батя",
                kind="single",
                pinned=True,
                is_orchestrator=True,
                avatar_text="Б",
                avatar_bg="bg-zinc-900 text-white",
                avatar_shape="ghost",
                avatar_color="#60A5FA",
                role="Главный оркестратор · MCP · Серверы · Автоматизации",
                summary_status="Готов к работе (живой бэкенд)",
                model=default_model,
                provider_id="prov-env-default",
                status="idle",
                workspace_dir=str(batya_dir),
                memory_limit_kb=16,
                mcp_ids_json="[]",
                server_ids_json=json.dumps(["srv-local"]),
                vault_ids_json="[]",
                browser_engine="patchright-chromium",
            )
        )
        db.add(
            MessageRow(
                id="msg-welcome-batya",
                bot_id="bot-batya",
                sender_role="system",
                sender_name="vpbot",
                content=f"Бэкенд подключён ({default_model}). Пиши любую задачу.",
            )
        )

    # Reset any bots left in 'working' state from a previous interrupted server run
    await db.execute(update(BotRow).where(BotRow.status == "working").values(status="idle"))
    await db.commit()
