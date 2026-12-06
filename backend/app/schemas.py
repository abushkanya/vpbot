"""Pydantic v2 API schemas."""

from typing import Any, Literal
from pydantic import BaseModel, Field


class UserProfileIn(BaseModel):
    name: str
    avatarUrl: str | None = None
    about: str = ""
    allowAgentsToEditAbout: bool = True
    globalRules: str = ""


class SystemSettingsPatch(BaseModel):
    guardModel: str | None = None
    guardMode: Literal["auto", "strict", "off"] | None = None
    reviewerModel: str | None = None
    summarizerModel: str | None = None
    formulaCopyMode: str | None = None
    contextWindowTokens: int | None = None
    compactThresholdTokens: int | None = None
    searchProvider: Literal["duckduckgo", "tavily", "brave", "serper", "searxng"] | None = None
    searchApiKey: str | None = None
    searchBaseUrl: str | None = None
    asrProvider: Literal["groq", "openai", "custom", "off"] | None = None
    asrModel: str | None = None
    asrApiKey: str | None = None
    asrBaseUrl: str | None = None
    publicUrl: str | None = None
    timezone: str | None = None


class AudioTranscribeIn(BaseModel):
    dataBase64: str
    mimeType: str = "audio/webm"
    filename: str = "recording.webm"
    language: str = ""


class ProviderCreateIn(BaseModel):
    name: str
    baseUrl: str
    apiKey: str = ""
    models: list[str] = Field(default_factory=list)


class ProviderPatchIn(BaseModel):
    name: str | None = None
    baseUrl: str | None = None
    apiKey: str | None = None


class ProviderModelIn(BaseModel):
    modelId: str


class VaultSecretCreateIn(BaseModel):
    ref: str
    kind: Literal["login", "api_key", "ssh_key"] = "api_key"
    domains: list[str] = Field(default_factory=list)
    fields: list[str] = Field(default_factory=list)
    payload: dict[str, str] = Field(default_factory=dict)


class BotCreateIn(BaseModel):
    name: str
    kind: Literal["single", "group"] = "single"
    role: str = "Personal AI Agent"
    model: str = "deepseek-chat"
    avatarShape: str = "ghost"
    avatarColor: str = "#60A5FA"
    memberIds: list[str] | None = None
    roomBulletin: str | None = None
    defaultResponder: dict[str, Any] | None = None
    roomMaxHops: int | None = None


class BotPatchIn(BaseModel):
    name: str | None = None
    role: str | None = None
    model: str | None = None
    pinned: bool | None = None
    isOrchestrator: bool | None = None
    avatarShape: str | None = None
    avatarColor: str | None = None
    workspaceDir: str | None = None
    memoryLimitKb: int | None = None
    status: str | None = None
    goal: dict[str, Any] | None = None
    plan: list[dict[str, Any]] | None = None
    browserEngine: str | None = None
    reasoningEffort: str | None = None
    memberIds: list[str] | None = None
    roomBulletin: str | None = None
    defaultResponder: dict[str, Any] | None = None
    roomMaxHops: int | None = None


class MemoryFileSaveIn(BaseModel):
    content: str


class ChatSendIn(BaseModel):
    content: str
    isVoice: bool = False
    model: str | None = None
    reasoningEffort: str | None = None


class ApprovalDecisionIn(BaseModel):
    decision: Literal["approved", "rejected"]
    editedCommand: str | None = None


class ServerPrepareSshIn(BaseModel):
    name: str
    host: str
    port: int = 22
    user: str = "root"


class ServerReverseCreateIn(BaseModel):
    name: str
    os: Literal["win", "unix"] = "win"


class McpCreateIn(BaseModel):
    name: str
    description: str = ""
    category: str = "Продуктивность"
    transport: Literal["http", "sse", "stdio"] = "http"
    authType: Literal["none", "headers", "oauth", "env"] = "none"
    endpoint: str
    headers: dict[str, str] | None = None
    env: dict[str, str] | None = None
    enabled: bool = True


class TriggerCreateIn(BaseModel):
    name: str
    type: Literal["cron", "webhook", "event"] = "cron"
    schedule: str
    scriptPath: str | None = None
    intervalSeconds: int = 300
    botId: str
    prompt: str
    enabled: bool = True
    webhookSecret: str | None = None


class TriggerPatchIn(BaseModel):
    name: str | None = None
    type: Literal["cron", "webhook", "event"] | None = None
    schedule: str | None = None
    scriptPath: str | None = None
    intervalSeconds: int | None = None
    botId: str | None = None
    prompt: str | None = None
    enabled: bool | None = None
    webhookSecret: str | None = None
