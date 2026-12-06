"""Async SQLAlchemy engine and session management."""

from collections.abc import AsyncGenerator
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.config import settings


class Base(DeclarativeBase):
    pass


engine = create_async_engine(
    settings.resolved_database_url,
    echo=False,
    future=True,
    connect_args={"timeout": 30} if settings.resolved_database_url.startswith("sqlite") else {},
)

async_session_factory = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def init_db() -> None:
    """Create all database tables and apply lightweight additive column migrations."""
    import app.models  # noqa: F401
    from sqlalchemy import text

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    is_pg = settings.resolved_database_url.startswith("postgresql")
    if_not_exists = "IF NOT EXISTS " if is_pg else ""
    stmts = [
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}guard_mode VARCHAR(16) DEFAULT 'auto'",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}context_window_tokens INTEGER DEFAULT 500000",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}compact_threshold_tokens INTEGER DEFAULT 400000",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}search_provider VARCHAR(32) DEFAULT 'duckduckgo'",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}search_api_key_enc TEXT DEFAULT ''",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}search_api_key_masked VARCHAR(64) DEFAULT ''",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}search_base_url VARCHAR(512) DEFAULT ''",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}asr_provider VARCHAR(32) DEFAULT 'groq'",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}asr_model VARCHAR(120) DEFAULT 'whisper-large-v3-turbo'",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}asr_api_key_enc TEXT DEFAULT ''",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}asr_api_key_masked VARCHAR(64) DEFAULT ''",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}asr_base_url VARCHAR(512) DEFAULT ''",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}public_url VARCHAR(512) DEFAULT ''",
        f"ALTER TABLE user_profile ADD COLUMN {if_not_exists}timezone VARCHAR(64) DEFAULT 'Asia/Tokyo'",
        f"ALTER TABLE messages ADD COLUMN {if_not_exists}segments_json TEXT",
        f"ALTER TABLE messages ADD COLUMN {if_not_exists}reasoning TEXT",
        f"ALTER TABLE messages ADD COLUMN {if_not_exists}tokens_per_sec DOUBLE PRECISION",
        f"ALTER TABLE messages ADD COLUMN {if_not_exists}duration_ms INTEGER",
        f"ALTER TABLE messages ADD COLUMN {if_not_exists}secret_request_json TEXT",
        f"ALTER TABLE providers ADD COLUMN {if_not_exists}reasoning_config_json TEXT",
        f"ALTER TABLE bots ADD COLUMN {if_not_exists}room_bulletin TEXT DEFAULT ''",
        f"ALTER TABLE bots ADD COLUMN {if_not_exists}room_responder_json TEXT",
        f"ALTER TABLE bots ADD COLUMN {if_not_exists}room_max_hops INTEGER DEFAULT 3",
        f"ALTER TABLE bots ADD COLUMN {if_not_exists}reasoning_effort VARCHAR(16)",
        f"ALTER TABLE bots ADD COLUMN {if_not_exists}plan_json TEXT",
        f"ALTER TABLE messages ADD COLUMN {if_not_exists}meta_json TEXT",
        f"ALTER TABLE messages ADD COLUMN {if_not_exists}llm_steps_json TEXT",
        f"ALTER TABLE servers ADD COLUMN {if_not_exists}host_key TEXT",
        f"ALTER TABLE triggers ADD COLUMN {if_not_exists}webhook_secret VARCHAR(128)",
    ]
    for stmt in stmts:
        try:
            async with engine.begin() as conn:
                await conn.execute(text(stmt))
        except Exception:
            pass


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with async_session_factory() as session:
        yield session
