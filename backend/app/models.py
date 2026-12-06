"""SQLAlchemy ORM models for vpbot."""

from datetime import datetime, timezone
from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class UserProfileRow(Base):
    __tablename__ = "user_profile"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    name: Mapped[str] = mapped_column(String(120), default="Nyaa")
    avatar_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    about: Mapped[str] = mapped_column(Text, default="")
    allow_agents_to_edit_about: Mapped[bool] = mapped_column(Boolean, default=True)
    global_rules: Mapped[str] = mapped_column(Text, default="")
    guard_model: Mapped[str] = mapped_column(String(160), default="deepseek-chat")
    guard_mode: Mapped[str] = mapped_column(String(16), default="auto")  # auto | strict | off
    reviewer_model: Mapped[str] = mapped_column(String(160), default="deepseek-chat")
    summarizer_model: Mapped[str] = mapped_column(String(160), default="deepseek-chat")
    formula_copy_mode: Mapped[str] = mapped_column(String(32), default="dual")
    context_window_tokens: Mapped[int] = mapped_column(Integer, default=500000)
    compact_threshold_tokens: Mapped[int] = mapped_column(Integer, default=400000)
    search_provider: Mapped[str] = mapped_column(String(32), default="duckduckgo")
    search_api_key_enc: Mapped[str] = mapped_column(Text, default="")
    search_api_key_masked: Mapped[str] = mapped_column(String(64), default="")
    search_base_url: Mapped[str] = mapped_column(String(512), default="")
    asr_provider: Mapped[str] = mapped_column(String(32), default="groq")
    asr_model: Mapped[str] = mapped_column(String(120), default="whisper-large-v3-turbo")
    asr_api_key_enc: Mapped[str] = mapped_column(Text, default="")
    asr_api_key_masked: Mapped[str] = mapped_column(String(64), default="")
    asr_base_url: Mapped[str] = mapped_column(String(512), default="")
    public_url: Mapped[str] = mapped_column(String(512), default="")
    timezone: Mapped[str] = mapped_column(String(64), default="Asia/Tokyo")


class ProviderRow(Base):
    __tablename__ = "providers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    base_url: Mapped[str] = mapped_column(String(512))
    api_key_enc: Mapped[str] = mapped_column(Text, default="")
    api_key_masked: Mapped[str] = mapped_column(String(64), default="no-key")
    models_json: Mapped[str] = mapped_column(Text, default="[]")
    reasoning_config_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    latency_ms: Mapped[int] = mapped_column(Integer, default=250)


class BotRow(Base):
    __tablename__ = "bots"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(16), default="single")
    pinned: Mapped[bool] = mapped_column(Boolean, default=False)
    is_orchestrator: Mapped[bool] = mapped_column(Boolean, default=False)
    avatar_text: Mapped[str] = mapped_column(String(8), default="B")
    avatar_bg: Mapped[str] = mapped_column(String(64), default="bg-zinc-900 text-white")
    avatar_shape: Mapped[str] = mapped_column(String(32), default="ghost")
    avatar_color: Mapped[str] = mapped_column(String(16), default="#60A5FA")
    role: Mapped[str] = mapped_column(String(255), default="Personal AI Agent")
    summary_status: Mapped[str] = mapped_column(String(255), default="Ready")
    model: Mapped[str] = mapped_column(String(160), default="deepseek-chat")
    provider_id: Mapped[str] = mapped_column(String(64), default="prov-default")
    status: Mapped[str] = mapped_column(String(32), default="idle")
    workspace_dir: Mapped[str] = mapped_column(String(512), default="")
    memory_limit_kb: Mapped[int] = mapped_column(Integer, default=16)
    goal_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    plan_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    members_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    room_bulletin: Mapped[str] = mapped_column(Text, default="")
    room_responder_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    room_max_hops: Mapped[int] = mapped_column(Integer, default=3)
    mcp_ids_json: Mapped[str] = mapped_column(Text, default="[]")
    server_ids_json: Mapped[str] = mapped_column(Text, default="[]")
    vault_ids_json: Mapped[str] = mapped_column(Text, default="[]")
    browser_engine: Mapped[str] = mapped_column(String(32), default="chromium-stealth")
    reasoning_effort: Mapped[str | None] = mapped_column(String(16), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class BotDocumentRow(Base):
    __tablename__ = "bot_documents"
    __table_args__ = (UniqueConstraint("bot_id", "name", name="uq_bot_documents_bot_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    bot_id: Mapped[str] = mapped_column(String(64), ForeignKey("bots.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    content: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class MessageRow(Base):
    __tablename__ = "messages"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    bot_id: Mapped[str] = mapped_column(String(64), ForeignKey("bots.id", ondelete="CASCADE"), index=True)
    sender_role: Mapped[str] = mapped_column(String(16))  # user | bot | system
    sender_name: Mapped[str] = mapped_column(String(120))
    sender_badge: Mapped[str | None] = mapped_column(String(160), nullable=True)
    sender_color: Mapped[str | None] = mapped_column(String(64), nullable=True)
    content: Mapped[str] = mapped_column(Text, default="")
    reasoning: Mapped[str | None] = mapped_column(Text, nullable=True)
    tokens_per_sec: Mapped[float | None] = mapped_column(Float, nullable=True)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    tool_calls_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    llm_steps_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    segments_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    approval_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    secret_request_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    blocks_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    completed_plan_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_voice: Mapped[bool] = mapped_column(Boolean, default=False)
    meta_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)


class ServerHostRow(Base):
    __tablename__ = "servers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    host: Mapped[str] = mapped_column(String(255))
    port: Mapped[int] = mapped_column(Integer, default=22)
    username: Mapped[str] = mapped_column(String(120), default="root")
    is_local: Mapped[bool] = mapped_column(Boolean, default=False)
    connection_type: Mapped[str] = mapped_column(String(16), default="ssh")  # local | ssh | reverse
    shell: Mapped[str] = mapped_column(String(16), default="bash")  # bash | pwsh
    telemetry_configured: Mapped[bool] = mapped_column(Boolean, default=False)
    private_key_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    public_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    host_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    reverse_token_hash: Mapped[str | None] = mapped_column(String(128), nullable=True)
    specs: Mapped[str] = mapped_column(String(255), default="SSH Host")
    status: Mapped[str] = mapped_column(String(16), default="online")
    cpu: Mapped[int] = mapped_column(Integer, default=0)
    ram: Mapped[int] = mapped_column(Integer, default=0)
    disk: Mapped[int] = mapped_column(Integer, default=0)
    tags_json: Mapped[str] = mapped_column(Text, default="[]")


class VaultSecretRow(Base):
    __tablename__ = "vault_secrets"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ref: Mapped[str] = mapped_column(String(120), unique=True, index=True)
    kind: Mapped[str] = mapped_column(String(32), default="api_key")
    domains_json: Mapped[str] = mapped_column(Text, default="[]")
    fields_json: Mapped[str] = mapped_column(Text, default="[]")
    payload_enc: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class McpServerRow(Base):
    __tablename__ = "mcp_servers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    description: Mapped[str] = mapped_column(String(512), default="")
    category: Mapped[str] = mapped_column(String(64), default="Продуктивность")
    transport: Mapped[str] = mapped_column(String(16), default="http")  # http | sse | stdio
    auth_type: Mapped[str] = mapped_column(String(16), default="none")  # none | headers | oauth | env
    endpoint: Mapped[str] = mapped_column(String(1024))
    headers_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    env_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    oauth_tokens_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    tools_count: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(32), default="disconnected")


class TriggerRuleRow(Base):
    __tablename__ = "triggers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    type: Mapped[str] = mapped_column(String(16), default="cron")  # cron | webhook | event
    schedule: Mapped[str] = mapped_column(String(255))
    script_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    interval_seconds: Mapped[int] = mapped_column(Integer, default=300)
    bot_id: Mapped[str] = mapped_column(String(64), ForeignKey("bots.id", ondelete="CASCADE"))
    prompt: Mapped[str] = mapped_column(Text)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    webhook_secret: Mapped[str | None] = mapped_column(String(128), nullable=True)
    last_run: Mapped[str] = mapped_column(String(64), default="Never")
    last_status: Mapped[str] = mapped_column(String(16), default="ok")


class PublishedAppRow(Base):
    __tablename__ = "published_apps"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    domain: Mapped[str] = mapped_column(String(255))
    port: Mapped[int] = mapped_column(Integer, default=8080)
    server_name: Mapped[str] = mapped_column(String(120), default="vpbot-host")
    app_type: Mapped[str] = mapped_column(String(32), default="web")
    ssl: Mapped[bool] = mapped_column(Boolean, default=True)
    status: Mapped[str] = mapped_column(String(16), default="running")
    created_by: Mapped[str] = mapped_column(String(120), default="Батя")
    updated_at: Mapped[str] = mapped_column(String(64), default="Now")


class UsageEventRow(Base):
    __tablename__ = "usage_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    bot_id: Mapped[str] = mapped_column(String(64), index=True)
    model: Mapped[str] = mapped_column(String(160), index=True)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cached_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cost_usd: Mapped[float] = mapped_column(Float, default=0.0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
