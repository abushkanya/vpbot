"""Application configuration loaded from environment variables and root .env."""

from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATA_DIR = PROJECT_ROOT / "backend" / "data"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(PROJECT_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Server & storage
    host: str = "127.0.0.1"
    port: int = 8000
    data_dir: Path = DEFAULT_DATA_DIR
    database_url: str = "postgresql+asyncpg://vpbot:vpbot_local_password@localhost:5432/vpbot"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    vpbot_auth_user: str = "admin"
    vpbot_auth_password: str = ""

    @property
    def resolved_database_url(self) -> str:
        url = (self.database_url or "").strip()
        if not url:
            url = "postgresql+asyncpg://vpbot:vpbot_local_password@localhost:5432/vpbot"
        if url.startswith("postgres://"):
            url = "postgresql+asyncpg://" + url[len("postgres://"):]
        elif url.startswith("postgresql://"):
            url = "postgresql+asyncpg://" + url[len("postgresql://"):]
        if not url.startswith("postgresql+asyncpg://"):
            raise ValueError(
                "Unsupported DATABASE_URL: vpbot requires PostgreSQL (postgresql+asyncpg://...)"
            )
        return url

    @property
    def bots_dir(self) -> Path:
        return self.data_dir / "bots"

    @property
    def triggers_dir(self) -> Path:
        return self.data_dir / "triggers"

    @property
    def vault_key_path(self) -> Path:
        return self.data_dir / "vault.key"


settings = Settings()
settings.data_dir.mkdir(parents=True, exist_ok=True)
settings.bots_dir.mkdir(parents=True, exist_ok=True)
settings.triggers_dir.mkdir(parents=True, exist_ok=True)
