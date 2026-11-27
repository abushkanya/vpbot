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
        # Ensure new columns exist on existing SQLite databases without wiping user data
        for stmt in [
            "ALTER TABLE user_profile ADD COLUMN guard_mode VARCHAR(16) DEFAULT 'auto'",
            "ALTER TABLE user_profile ADD COLUMN context_window_tokens INTEGER DEFAULT 500000",
            "ALTER TABLE user_profile ADD COLUMN compact_threshold_tokens INTEGER DEFAULT 400000",
            "ALTER TABLE messages ADD COLUMN segments_json TEXT",
        ]:
            try:
                await conn.execute(text(stmt))
            except Exception:
                pass


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with async_session_factory() as session:
        yield session
