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
    pool_pre_ping=True,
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

    stmts = [
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS guard_mode VARCHAR(16) DEFAULT 'auto'",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS context_window_tokens INTEGER DEFAULT 500000",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS compact_threshold_tokens INTEGER DEFAULT 400000",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS search_provider VARCHAR(32) DEFAULT 'duckduckgo'",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS search_api_key_enc TEXT DEFAULT ''",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS search_api_key_masked VARCHAR(64) DEFAULT ''",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS search_base_url VARCHAR(512) DEFAULT ''",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS asr_provider VARCHAR(32) DEFAULT 'groq'",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS asr_model VARCHAR(120) DEFAULT 'whisper-large-v3-turbo'",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS asr_api_key_enc TEXT DEFAULT ''",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS asr_api_key_masked VARCHAR(64) DEFAULT ''",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS asr_base_url VARCHAR(512) DEFAULT ''",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS public_url VARCHAR(512) DEFAULT ''",
        "ALTER TABLE user_profile ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) DEFAULT 'Asia/Tokyo'",
        "ALTER TABLE messages ADD COLUMN IF NOT EXISTS segments_json TEXT",
        "ALTER TABLE messages ADD COLUMN IF NOT EXISTS reasoning TEXT",
        "ALTER TABLE messages ADD COLUMN IF NOT EXISTS tokens_per_sec DOUBLE PRECISION",
        "ALTER TABLE messages ADD COLUMN IF NOT EXISTS duration_ms INTEGER",
        "ALTER TABLE messages ADD COLUMN IF NOT EXISTS secret_request_json TEXT",
        "ALTER TABLE providers ADD COLUMN IF NOT EXISTS reasoning_config_json TEXT",
        "ALTER TABLE bots ADD COLUMN IF NOT EXISTS room_bulletin TEXT DEFAULT ''",
        "ALTER TABLE bots ADD COLUMN IF NOT EXISTS room_responder_json TEXT",
        "ALTER TABLE bots ADD COLUMN IF NOT EXISTS room_max_hops INTEGER DEFAULT 3",
        "ALTER TABLE bots ADD COLUMN IF NOT EXISTS reasoning_effort VARCHAR(16)",
        "ALTER TABLE bots ADD COLUMN IF NOT EXISTS plan_json TEXT",
        "ALTER TABLE messages ADD COLUMN IF NOT EXISTS meta_json TEXT",
        "ALTER TABLE messages ADD COLUMN IF NOT EXISTS llm_steps_json TEXT",
        "ALTER TABLE servers ADD COLUMN IF NOT EXISTS host_key TEXT",
        "ALTER TABLE triggers ADD COLUMN IF NOT EXISTS webhook_secret VARCHAR(128)",
    ]
    async with engine.begin() as conn:
        for stmt in stmts:
            await conn.execute(text(stmt))


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with async_session_factory() as session:
        yield session
