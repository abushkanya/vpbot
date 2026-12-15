"""Workspace bootstrap, profile, providers, vault, servers, triggers, and apps routes."""

import json
import secrets
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import (
    BotRow,
    McpServerRow,
    MessageRow,
    ProviderRow,
    PublishedAppRow,
    ServerHostRow,
    TriggerRuleRow,
    UsageEventRow,
    UserProfileRow,
    VaultSecretRow,
)
from app.schemas import (
    AudioTranscribeIn,
    ProviderCreateIn,
    ProviderModelIn,
    ProviderPatchIn,
    SystemSettingsPatch,
    TriggerCreateIn,
    TriggerPatchIn,
    UserProfileIn,
    VaultSecretCreateIn,
)
from app.seed import mask_key
from app.services.browser_manager import browser_manager, normalize_browser_engine
from app.services.llm import ALL_REASONING_LEVELS, default_reasoning_config, parse_reasoning_config
from app.services.pty_hub import pty_hub
from app.services.runs import list_subagents, pending_delegations
from app.services.vault import vault_crypto
from app.services.workspace import list_all_bot_files_map

router = APIRouter(prefix="/api", tags=["workspace"])


def serialize_message_row(m: MessageRow, tz_name: str = "Asia/Tokyo") -> dict:
    try:
        user_tz = ZoneInfo(tz_name or "Asia/Tokyo")
    except Exception:
        user_tz = timezone.utc
    dt = m.created_at
    if dt:
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        ts = dt.astimezone(user_tz).strftime("%H:%M")
    else:
        ts = ""
    return {
        "id": m.id,
        "senderRole": m.sender_role,
        "senderName": m.sender_name,
        "senderBadge": m.sender_badge,
        "senderColor": m.sender_color,
        "timestamp": ts,
        "content": m.content,
        "reasoning": m.reasoning,
        "tokensPerSec": m.tokens_per_sec,
        "durationMs": m.duration_ms,
        "toolCalls": json.loads(m.tool_calls_json) if m.tool_calls_json else None,
        "segments": json.loads(m.segments_json) if m.segments_json else None,
        "approval": json.loads(m.approval_json) if m.approval_json else None,
        "secretRequest": json.loads(m.secret_request_json) if m.secret_request_json else None,
        "blocks": json.loads(m.blocks_json) if m.blocks_json else None,
        "completedPlan": json.loads(m.completed_plan_json) if m.completed_plan_json else None,
        "isVoice": m.is_voice,
        "meta": json.loads(m.meta_json) if m.meta_json else None,
    }


def serialize_bot(
    b: BotRow,
    messages: list[MessageRow],
    provider_name: str,
    browser_state: dict | None = None,
    bot_map: dict[str, BotRow] | None = None,
    tz_name: str = "Asia/Tokyo",
    has_more_messages: bool = False,
    memory_files: list[dict[str, str]] | None = None,
) -> dict:
    raw_members = json.loads(b.members_json) if b.members_json else None
    hydrated_members = None
    if isinstance(raw_members, list):
        hydrated_members = []
        for m in raw_members:
            if not isinstance(m, dict):
                continue
            mid = m.get("id")
            live = bot_map.get(mid) if (bot_map and mid) else None
            if live:
                hydrated_members.append(
                    {
                        "id": live.id,
                        "name": live.name,
                        "role": live.role,
                        "model": live.model,
                        "color": m.get("color") or "text-zinc-800",
                        "avatarShape": live.avatar_shape,
                        "avatarColor": live.avatar_color,
                    }
                )
            else:
                hydrated_members.append(m)

    default_responder = None
    if b.kind == "group":
        if b.room_responder_json:
            try:
                default_responder = json.loads(b.room_responder_json)
            except Exception:
                default_responder = None
        if not default_responder:
            first_id = next((m.get("id") for m in (hydrated_members or []) if m.get("id")), None)
            default_responder = {"kind": "member", "botId": first_id} if first_id else {"kind": "everyone"}

    try:
        user_tz = ZoneInfo(tz_name or "Asia/Tokyo")
    except Exception:
        user_tz = timezone.utc

    def _fmt_ts(dt: datetime | None) -> str:
        if not dt:
            return ""
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(user_tz).strftime("%H:%M")

    has_direct_chat = any(m.sender_role in ("user", "bot") for m in messages)
    effective_summary = (
        "Готов к задачам"
        if b.kind == "single" and not has_direct_chat
        else b.summary_status
    )

    return {
        "id": b.id,
        "name": b.name,
        "kind": b.kind,
        "pinned": b.pinned,
        "isOrchestrator": b.is_orchestrator,
        "avatarText": b.avatar_text,
        "avatarBg": b.avatar_bg,
        "avatarShape": b.avatar_shape,
        "avatarColor": b.avatar_color,
        "role": b.role,
        "summaryStatus": effective_summary,
        "model": b.model,
        "provider": provider_name,
        "status": b.status,
        "workspaceDir": b.workspace_dir,
        "memoryLimitKb": b.memory_limit_kb,
        "goal": json.loads(b.goal_json) if b.goal_json else None,
        "members": hydrated_members,
        "roomBulletin": b.room_bulletin or "",
        "defaultResponder": default_responder,
        "roomMaxHops": b.room_max_hops if b.room_max_hops is not None else 3,
        "reasoningEffort": b.reasoning_effort,
        "pendingDelegations": pending_delegations(b.id),
        "mcpIds": json.loads(b.mcp_ids_json or "[]"),
        "serverIds": json.loads(b.server_ids_json or "[]"),
        "vaultIds": json.loads(b.vault_ids_json or "[]"),
        "messages": [serialize_message_row(m, tz_name=tz_name) for m in messages],
        "hasMoreMessages": has_more_messages,
        "plan": json.loads(b.plan_json) if b.plan_json else [],
        "subagents": list_subagents(b.id),
        "memoryFiles": memory_files if memory_files is not None else [],
        "browser": browser_state
        or {
            "active": False,
            "control": "agent",
            "engine": normalize_browser_engine(b.browser_engine),
            "url": "about:blank",
            "title": "Браузер не запущен",
            "resolution": "1280×800",
            "lastUpdated": "—",
            "mockPageType": "idle",
        },
        "consoleSessions": pty_hub.list_for_bot(b.id),
    }


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/bootstrap")
async def bootstrap(
    message_limit: int = 120,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Return initial workspace state with bounded per-bot message history."""
    profile = await db.get(UserProfileRow, 1)
    providers = (await db.execute(select(ProviderRow))).scalars().all()
    provider_map = {p.id: p.name for p in providers}

    bots = (await db.execute(select(BotRow).order_by(BotRow.pinned.desc(), BotRow.created_at.asc()))).scalars().all()
    lim = max(20, min(500, message_limit))
    msgs_by_bot: dict[str, list[MessageRow]] = {}
    has_more_by_bot: dict[str, bool] = {}
    for b in bots:
        recent = (
            await db.execute(
                select(MessageRow)
                .where(MessageRow.bot_id == b.id)
                .order_by(MessageRow.created_at.desc())
                .limit(lim + 1)
            )
        ).scalars().all()
        has_more_by_bot[b.id] = len(recent) > lim
        msgs_by_bot[b.id] = list(reversed(recent[:lim]))

    servers = (await db.execute(select(ServerHostRow))).scalars().all()
    mcps = (await db.execute(select(McpServerRow))).scalars().all()
    vault_rows = (await db.execute(select(VaultSecretRow))).scalars().all()
    triggers = (await db.execute(select(TriggerRuleRow))).scalars().all()
    apps = (await db.execute(select(PublishedAppRow))).scalars().all()

    bot_map = {b.id: b for b in bots}
    bot_name_map = {b.id: b.name for b in bots}
    docs_by_bot = await list_all_bot_files_map(db)
    serialized_bots = []
    for b in bots:
        br_state = await browser_manager.get_state(b.id)
        serialized_bots.append(
            serialize_bot(
                b,
                msgs_by_bot.get(b.id, []),
                provider_map.get(b.provider_id, "OpenAI-compatible"),
                browser_state=br_state,
                bot_map=bot_map,
                tz_name=(profile.timezone if profile else "") or "Asia/Tokyo",
                has_more_messages=has_more_by_bot.get(b.id, False),
                memory_files=docs_by_bot.get(b.id, []),
            )
        )

    return {
        "userProfile": {
            "name": profile.name if profile else "Nyaa",
            "avatarUrl": profile.avatar_url if profile else None,
            "about": profile.about if profile else "",
            "allowAgentsToEditAbout": profile.allow_agents_to_edit_about if profile else True,
            "globalRules": profile.global_rules if profile else "",
        },
        "systemSettings": {
            "guardModel": profile.guard_model if profile else "deepseek-chat",
            "guardMode": profile.guard_mode if profile else "auto",
            "reviewerModel": profile.reviewer_model if profile else "deepseek-chat",
            "summarizerModel": profile.summarizer_model if profile else "deepseek-chat",
            "formulaCopyMode": profile.formula_copy_mode if profile else "dual",
            "contextWindowTokens": profile.context_window_tokens if profile else 500000,
            "compactThresholdTokens": profile.compact_threshold_tokens if profile else 400000,
            "searchProvider": (profile.search_provider or "duckduckgo") if profile else "duckduckgo",
            "searchApiKeyMasked": (profile.search_api_key_masked or "") if profile else "",
            "searchBaseUrl": (profile.search_base_url or "") if profile else "",
            "asrProvider": (profile.asr_provider or "groq") if profile else "groq",
            "asrModel": (profile.asr_model or "whisper-large-v3-turbo") if profile else "whisper-large-v3-turbo",
            "asrApiKeyMasked": (profile.asr_api_key_masked or "") if profile else "",
            "asrBaseUrl": (profile.asr_base_url or "") if profile else "",
            "publicUrl": (profile.public_url or "") if profile else "",
            "timezone": (profile.timezone or "Asia/Tokyo") if profile else "Asia/Tokyo",
        },
        "providers": [
            {
                "id": p.id,
                "name": p.name,
                "baseUrl": p.base_url,
                "apiKeyMasked": p.api_key_masked,
                "models": json.loads(p.models_json or "[]"),
                "reasoningConfig": parse_reasoning_config(p.reasoning_config_json, p.base_url),
                "active": p.active,
                "latencyMs": p.latency_ms,
            }
            for p in providers
        ],
        "bots": serialized_bots,
        "servers": [
            {
                "id": s.id,
                "name": s.name,
                "host": s.host,
                "port": s.port,
                "user": s.username,
                "isLocal": s.is_local,
                "connectionType": s.connection_type,
                "shell": s.shell,
                "telemetryConfigured": s.telemetry_configured,
                "specs": s.specs,
                "status": s.status,
                "cpu": s.cpu,
                "ram": s.ram,
                "disk": s.disk,
                "tags": json.loads(s.tags_json or "[]"),
            }
            for s in servers
        ],
        "mcps": [
            {
                "id": m.id,
                "name": m.name,
                "description": m.description,
                "category": m.category,
                "transport": m.transport,
                "authType": m.auth_type,
                "endpoint": m.endpoint,
                "enabled": m.enabled,
                "toolsCount": m.tools_count,
                "status": m.status,
            }
            for m in mcps
        ],
        "vault": [
            {
                "id": v.id,
                "ref": v.ref,
                "kind": v.kind,
                "domains": json.loads(v.domains_json or "[]"),
                "fields": json.loads(v.fields_json or "[]"),
                "updatedAt": v.updated_at.strftime("%d.%m %H:%M") if v.updated_at else "",
            }
            for v in vault_rows
        ],
        "triggers": [
            {
                "id": t.id,
                "name": t.name,
                "type": t.type,
                "schedule": t.schedule,
                "botId": t.bot_id,
                "botName": bot_name_map.get(t.bot_id, t.bot_id),
                "prompt": t.prompt,
                "enabled": t.enabled,
                "webhookSecret": t.webhook_secret,
                "lastRun": t.last_run,
                "lastStatus": t.last_status,
            }
            for t in triggers
        ],
        "apps": [
            {
                "id": a.id,
                "name": a.name,
                "domain": a.domain,
                "port": a.port,
                "serverName": a.server_name,
                "type": a.app_type,
                "ssl": a.ssl,
                "status": a.status,
                "createdBy": a.created_by,
                "updatedAt": a.updated_at,
            }
            for a in apps
        ],
    }


@router.put("/profile")
async def update_profile(body: UserProfileIn, db: AsyncSession = Depends(get_db)) -> dict:
    profile = await db.get(UserProfileRow, 1)
    if not profile:
        profile = UserProfileRow(id=1)
        db.add(profile)
    profile.name = body.name
    profile.avatar_url = body.avatarUrl
    profile.about = body.about
    profile.allow_agents_to_edit_about = body.allowAgentsToEditAbout
    profile.global_rules = body.globalRules
    await db.commit()
    return {"ok": True}


@router.patch("/settings/system")
async def patch_system_settings(
    body: SystemSettingsPatch,
    db: AsyncSession = Depends(get_db),
) -> dict:
    profile = await db.get(UserProfileRow, 1)
    if not profile:
        raise HTTPException(404, "Profile not initialized")
    if body.guardModel is not None:
        profile.guard_model = body.guardModel
    if body.guardMode is not None:
        profile.guard_mode = body.guardMode
    if body.reviewerModel is not None:
        profile.reviewer_model = body.reviewerModel
    if body.summarizerModel is not None:
        profile.summarizer_model = body.summarizerModel
    if body.formulaCopyMode is not None:
        profile.formula_copy_mode = body.formulaCopyMode
    if body.contextWindowTokens is not None:
        profile.context_window_tokens = max(16000, body.contextWindowTokens)
    if body.compactThresholdTokens is not None:
        profile.compact_threshold_tokens = max(8000, body.compactThresholdTokens)
    if body.searchProvider is not None:
        profile.search_provider = body.searchProvider
    if body.searchApiKey is not None:
        key_val = body.searchApiKey.strip()
        if key_val:
            profile.search_api_key_enc = vault_crypto.encrypt_text(key_val)
            profile.search_api_key_masked = mask_key(key_val)
        else:
            profile.search_api_key_enc = ""
            profile.search_api_key_masked = ""
    if body.searchBaseUrl is not None:
        profile.search_base_url = body.searchBaseUrl.strip()
    if body.asrProvider is not None:
        profile.asr_provider = body.asrProvider
    if body.asrModel is not None:
        profile.asr_model = body.asrModel.strip()
    if body.asrApiKey is not None:
        asr_key = body.asrApiKey.strip()
        if asr_key:
            profile.asr_api_key_enc = vault_crypto.encrypt_text(asr_key)
            profile.asr_api_key_masked = mask_key(asr_key)
        else:
            profile.asr_api_key_enc = ""
            profile.asr_api_key_masked = ""
    if body.asrBaseUrl is not None:
        profile.asr_base_url = body.asrBaseUrl.strip()
    if body.publicUrl is not None:
        profile.public_url = body.publicUrl.strip().rstrip("/")
    if body.timezone is not None and body.timezone.strip():
        profile.timezone = body.timezone.strip()
    await db.commit()
    return {
        "ok": True,
        "searchApiKeyMasked": profile.search_api_key_masked or "",
        "asrApiKeyMasked": profile.asr_api_key_masked or "",
        "publicUrl": profile.public_url or "",
        "timezone": profile.timezone or "Asia/Tokyo",
    }


async def _fetch_remote_models_detailed(
    base_url: str,
    api_key: str = "",
) -> tuple[list[str], str | None, int | None]:
    """Fetch live model IDs from an OpenAI-compatible GET {base_url}/models endpoint.

    Returns (model_ids, error_message, latency_ms).
    """
    import httpx

    clean_base = (base_url or "").strip().rstrip("/")
    if not clean_base:
        return [], "Не указан Base URL провайдера", None
    url = clean_base if clean_base.endswith("/models") else f"{clean_base}/models"
    headers: dict[str, str] = {"Accept": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    started = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            resp = await client.get(url, headers=headers)
        latency_ms = max(1, int((time.perf_counter() - started) * 1000))
    except httpx.TimeoutException:
        return [], "Таймаут запроса к /models (15с)", None
    except httpx.RequestError as exc:
        return [], f"Ошибка сети: {exc}", None
    except Exception as exc:
        return [], f"{type(exc).__name__}: {exc}", None

    if resp.status_code >= 400:
        detail = ""
        try:
            err_json = resp.json()
            if isinstance(err_json, dict):
                err_obj = err_json.get("error")
                if isinstance(err_obj, dict) and err_obj.get("message"):
                    detail = str(err_obj["message"])
                elif isinstance(err_obj, str) and err_obj:
                    detail = err_obj
                elif err_json.get("detail"):
                    detail = str(err_json["detail"])
                elif err_json.get("message"):
                    detail = str(err_json["message"])
        except Exception:
            pass
        if not detail:
            detail = (resp.text or "").strip().replace("\n", " ")[:140]
        msg = f"HTTP {resp.status_code}: {detail}" if detail else f"HTTP {resp.status_code}"
        return [], msg, latency_ms

    try:
        data = resp.json()
    except Exception:
        return [], "Ответ /models не является валидным JSON", latency_ms

    raw_items: list = []
    if isinstance(data, dict):
        if isinstance(data.get("data"), list):
            raw_items = data["data"]
        elif isinstance(data.get("models"), list):
            raw_items = data["models"]
    elif isinstance(data, list):
        raw_items = data

    ids: list[str] = []
    for item in raw_items:
        if isinstance(item, dict):
            mid = item.get("id") or item.get("name")
            if mid:
                ids.append(str(mid).strip())
        elif isinstance(item, str) and item.strip():
            ids.append(item.strip())

    unique_ids = sorted(set(m for m in ids if m))
    if not unique_ids:
        return [], "Эндпоинт /models вернул пустой список моделей", latency_ms
    return unique_ids, None, latency_ms


async def _fetch_remote_models(base_url: str, api_key: str = "") -> list[str]:
    """Fetch live model IDs from an OpenAI-compatible GET {base_url}/models endpoint."""
    ids, _err, _latency = await _fetch_remote_models_detailed(base_url, api_key)
    return ids


@router.post("/providers")
async def add_provider(body: ProviderCreateIn, db: AsyncSession = Depends(get_db)) -> dict:
    pid = f"prov-{int(time.time() * 1000)}"
    base_url = body.baseUrl.strip().rstrip("/")
    fetched_ids = list(body.models) if body.models else await _fetch_remote_models(base_url, body.apiKey.strip())
    models = [{"id": m, "enabled": True} for m in fetched_ids] or [
        {"id": f"{body.name.lower().replace(' ', '-')}-default", "enabled": True}
    ]
    rc = default_reasoning_config(base_url)
    row = ProviderRow(
        id=pid,
        name=body.name.strip(),
        base_url=base_url,
        api_key_enc=vault_crypto.encrypt_text(body.apiKey) if body.apiKey else "",
        api_key_masked=mask_key(body.apiKey),
        models_json=json.dumps(models),
        reasoning_config_json=json.dumps(rc),
        active=True,
        latency_ms=250,
    )
    db.add(row)
    await db.commit()
    return {
        "id": row.id,
        "name": row.name,
        "baseUrl": row.base_url,
        "apiKeyMasked": row.api_key_masked,
        "models": models,
        "reasoningConfig": rc,
        "active": row.active,
        "latencyMs": row.latency_ms,
    }


@router.patch("/providers/{provider_id}")
async def update_provider(
    provider_id: str,
    body: ProviderPatchIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Update a provider's name, base URL, and/or API key."""
    row = await db.get(ProviderRow, provider_id)
    if not row:
        raise HTTPException(404, "Provider not found")
    if body.name is not None and body.name.strip():
        row.name = body.name.strip()
    if body.baseUrl is not None and body.baseUrl.strip():
        row.base_url = body.baseUrl.strip().rstrip("/")
    if body.apiKey is not None:
        clean_key = body.apiKey.strip()
        row.api_key_enc = vault_crypto.encrypt_text(clean_key) if clean_key else ""
        row.api_key_masked = mask_key(clean_key)
    await db.commit()
    return {
        "id": row.id,
        "name": row.name,
        "baseUrl": row.base_url,
        "apiKeyMasked": row.api_key_masked,
        "models": json.loads(row.models_json or "[]"),
        "reasoningConfig": parse_reasoning_config(row.reasoning_config_json, row.base_url),
        "active": row.active,
        "latencyMs": row.latency_ms,
    }


@router.delete("/providers/{provider_id}")
async def delete_provider(provider_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    """Delete an OpenAI-compatible provider."""
    row = await db.get(ProviderRow, provider_id)
    if row:
        await db.delete(row)
        await db.commit()
    return {"ok": True}


@router.patch("/providers/{provider_id}/reasoning")
async def update_provider_reasoning(
    provider_id: str,
    body: dict,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Update per-provider reasoning effort mapper (mode + enabled levels from the 7 standard tiers)."""
    row = await db.get(ProviderRow, provider_id)
    if not row:
        raise HTTPException(404, "Provider not found")
    mode = str(body.get("mode") or "reasoning_effort")
    if mode not in ("reasoning_effort", "thinking_and_effort", "reasoning_object", "disabled"):
        raise HTTPException(400, f"Invalid reasoning mode: {mode}")
    raw_levels = body.get("levels") or []
    levels = [lv for lv in ALL_REASONING_LEVELS if lv in raw_levels]
    rc = {"mode": mode, "levels": levels}
    row.reasoning_config_json = json.dumps(rc)
    await db.commit()
    return {"reasoningConfig": rc}


@router.post("/providers/{provider_id}/models/refresh")
async def refresh_provider_models(provider_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    """Live-fetch models from the provider's /models endpoint and merge with existing enabled flags."""
    row = await db.get(ProviderRow, provider_id)
    if not row:
        raise HTTPException(404, "Provider not found")
    existing = json.loads(row.models_json or "[]")
    api_key = ""
    if row.api_key_enc:
        try:
            api_key = vault_crypto.decrypt_text(row.api_key_enc)
        except Exception:
            return {
                "models": existing,
                "live": False,
                "count": len(existing),
                "added": 0,
                "removed": 0,
                "latencyMs": row.latency_ms,
                "error": "Не удалось расшифровать сохранённый API-ключ — сохраните его заново",
            }

    live_ids, error, latency_ms = await _fetch_remote_models_detailed(row.base_url, api_key)
    if error or not live_ids:
        return {
            "models": existing,
            "live": False,
            "count": len(existing),
            "added": 0,
            "removed": 0,
            "latencyMs": row.latency_ms,
            "error": error or "Эндпоинт /models вернул пустой список моделей",
        }

    enabled_map = {m["id"]: bool(m.get("enabled", True)) for m in existing}
    old_ids = set(enabled_map.keys())
    new_ids = set(live_ids)
    added = len(new_ids - old_ids)
    removed = len(old_ids - new_ids)
    merged = [{"id": mid, "enabled": enabled_map.get(mid, True)} for mid in live_ids]
    row.models_json = json.dumps(merged)
    if latency_ms is not None:
        row.latency_ms = latency_ms
    await db.commit()
    return {
        "models": merged,
        "live": True,
        "count": len(merged),
        "added": added,
        "removed": removed,
        "latencyMs": row.latency_ms,
        "error": None,
    }


@router.post("/providers/{provider_id}/models")
async def add_provider_model(
    provider_id: str,
    body: ProviderModelIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(ProviderRow, provider_id)
    if not row:
        raise HTTPException(404, "Provider not found")
    models = json.loads(row.models_json or "[]")
    if not any(m["id"] == body.modelId for m in models):
        models.append({"id": body.modelId, "enabled": True})
        row.models_json = json.dumps(models)
        await db.commit()
    return {"models": models}


@router.patch("/providers/{provider_id}/models/{model_id:path}/toggle")
async def toggle_provider_model(
    provider_id: str,
    model_id: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(ProviderRow, provider_id)
    if not row:
        raise HTTPException(404, "Provider not found")
    models = json.loads(row.models_json or "[]")
    for m in models:
        if m["id"] == model_id:
            m["enabled"] = not m["enabled"]
    row.models_json = json.dumps(models)
    await db.commit()
    return {"models": models}


@router.delete("/providers/{provider_id}/models/{model_id:path}")
async def remove_provider_model(
    provider_id: str,
    model_id: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(ProviderRow, provider_id)
    if not row:
        raise HTTPException(404, "Provider not found")
    models = [m for m in json.loads(row.models_json or "[]") if m["id"] != model_id]
    row.models_json = json.dumps(models)
    await db.commit()
    return {"models": models}


@router.post("/vault")
async def add_vault_secret(body: VaultSecretCreateIn, db: AsyncSession = Depends(get_db)) -> dict:
    vid = f"sec-{int(time.time() * 1000)}"
    row = VaultSecretRow(
        id=vid,
        ref=body.ref.strip(),
        kind=body.kind,
        domains_json=json.dumps(body.domains or ["any"]),
        fields_json=json.dumps(body.fields or list(body.payload.keys())),
        payload_enc=vault_crypto.encrypt_dict(body.payload),
    )
    db.add(row)
    await db.commit()
    return {
        "id": row.id,
        "ref": row.ref,
        "kind": row.kind,
        "domains": json.loads(row.domains_json),
        "fields": json.loads(row.fields_json),
        "updatedAt": datetime.now().strftime("%d.%m %H:%M"),
    }


@router.delete("/vault/{secret_id}")
async def remove_vault_secret(secret_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(VaultSecretRow, secret_id)
    if row:
        await db.delete(row)
        await db.commit()
    return {"ok": True}


@router.post("/triggers")
async def create_trigger(body: TriggerCreateIn, db: AsyncSession = Depends(get_db)) -> dict:
    tid = f"trg-{int(time.time() * 1000)}"
    bot = await db.get(BotRow, body.botId)
    wh_secret = (
        (body.webhookSecret or "").strip() or secrets.token_urlsafe(24)
        if body.type == "webhook"
        else None
    )
    row = TriggerRuleRow(
        id=tid,
        name=body.name.strip(),
        type=body.type,
        schedule=body.schedule.strip(),
        script_path=body.scriptPath,
        interval_seconds=body.intervalSeconds,
        bot_id=body.botId,
        prompt=body.prompt.strip(),
        enabled=body.enabled,
        webhook_secret=wh_secret,
        last_run="Ещё не запускался",
        last_status="ok",
    )
    db.add(row)
    await db.commit()
    return {
        "id": row.id,
        "name": row.name,
        "type": row.type,
        "schedule": row.schedule,
        "botId": row.bot_id,
        "botName": bot.name if bot else row.bot_id,
        "prompt": row.prompt,
        "enabled": row.enabled,
        "webhookSecret": row.webhook_secret,
        "lastRun": row.last_run,
        "lastStatus": row.last_status,
    }


@router.patch("/triggers/{trigger_id}")
async def update_trigger(
    trigger_id: str,
    body: TriggerPatchIn,
    db: AsyncSession = Depends(get_db),
) -> dict:
    row = await db.get(TriggerRuleRow, trigger_id)
    if not row:
        raise HTTPException(404, "Trigger not found")
    if body.name is not None:
        row.name = body.name.strip()
    if body.type is not None:
        row.type = body.type
        if body.type == "webhook" and not row.webhook_secret:
            row.webhook_secret = secrets.token_urlsafe(24)
    if body.schedule is not None:
        row.schedule = body.schedule.strip()
    if body.scriptPath is not None:
        row.script_path = body.scriptPath
    if body.intervalSeconds is not None:
        row.interval_seconds = body.intervalSeconds
    if body.botId is not None:
        row.bot_id = body.botId
    if body.prompt is not None:
        row.prompt = body.prompt.strip()
    if body.enabled is not None:
        row.enabled = body.enabled
    if body.webhookSecret is not None:
        row.webhook_secret = body.webhookSecret.strip() or None
    await db.commit()
    bot = await db.get(BotRow, row.bot_id)
    return {
        "id": row.id,
        "name": row.name,
        "type": row.type,
        "schedule": row.schedule,
        "botId": row.bot_id,
        "botName": bot.name if bot else row.bot_id,
        "prompt": row.prompt,
        "enabled": row.enabled,
        "webhookSecret": row.webhook_secret,
        "lastRun": row.last_run,
        "lastStatus": row.last_status,
    }


@router.patch("/triggers/{trigger_id}/toggle")
async def toggle_trigger(trigger_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(TriggerRuleRow, trigger_id)
    if not row:
        raise HTTPException(404, "Trigger not found")
    row.enabled = not row.enabled
    await db.commit()
    return {"enabled": row.enabled}


@router.delete("/triggers/{trigger_id}")
async def delete_trigger(trigger_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(TriggerRuleRow, trigger_id)
    if row:
        await db.delete(row)
        await db.commit()
    return {"ok": True}


@router.delete("/apps/{app_id}")
async def delete_app(app_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    row = await db.get(PublishedAppRow, app_id)
    if row:
        await db.delete(row)
        await db.commit()
    return {"ok": True}


@router.post("/triggers/{trigger_id}/run")
async def run_trigger_now(trigger_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    """Execute a trigger immediately through the shared background `runs` engine."""
    from app.services.scheduler import fire_trigger_for_bot

    trg = await db.get(TriggerRuleRow, trigger_id)
    if not trg:
        raise HTTPException(404, "Trigger not found")
    bot = await db.get(BotRow, trg.bot_id)
    if not bot:
        raise HTTPException(404, "Target bot not found")

    try:
        assistant_msg = await fire_trigger_for_bot(trigger_id, wait_for_result=True)
        await db.refresh(trg)
        return {
            "ok": True,
            "lastRun": trg.last_run,
            "lastStatus": trg.last_status,
            "assistantMessage": assistant_msg,
        }
    except Exception as exc:
        trg.last_run = datetime.now().strftime("%d.%m %H:%M")
        trg.last_status = "alert"
        await db.commit()
        raise HTTPException(500, f"Trigger execution failed: {exc}")


@router.get("/usage")
async def get_usage_stats(
    bot_id: str | None = None,
    days: int = 140,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Return real daily token/cost history, per-bot breakdown, and per-model breakdown from PostgreSQL."""
    num_days = max(1, min(365, int(days or 140)))
    now = datetime.now(timezone.utc)
    start_day = (now - timedelta(days=num_days - 1)).date()
    stmt = select(UsageEventRow).order_by(UsageEventRow.created_at.asc())
    if bot_id:
        stmt = stmt.where(UsageEventRow.bot_id == bot_id)
    events = (await db.execute(stmt)).scalars().all()
    bots = (await db.execute(select(BotRow))).scalars().all()
    bot_map = {b.id: b.name for b in bots}

    daily_map: dict[str, dict] = {}
    for i in range(num_days):
        d = start_day + timedelta(days=i)
        key = d.isoformat()
        daily_map[key] = {
            "date": key,
            "label": "Сегодня" if i == num_days - 1 else d.strftime("%d.%m"),
            "inputTokens": 0,
            "cachedTokens": 0,
            "outputTokens": 0,
            "costUsd": 0.0,
        }

    agent_acc: dict[str, dict] = {}
    model_acc: dict[str, dict] = {}
    for ev in events:
        if ev.created_at:
            dkey = ev.created_at.date().isoformat()
            if dkey in daily_map:
                daily_map[dkey]["inputTokens"] += ev.input_tokens
                daily_map[dkey]["cachedTokens"] += ev.cached_tokens
                daily_map[dkey]["outputTokens"] += ev.output_tokens
                daily_map[dkey]["costUsd"] = round(daily_map[dkey]["costUsd"] + float(ev.cost_usd or 0.0), 4)

        bname = bot_map.get(ev.bot_id, ev.bot_id)
        ag = agent_acc.setdefault(
            ev.bot_id,
            {"botId": ev.bot_id, "botName": bname, "model": ev.model, "tokens": 0, "input": 0, "cached": 0, "costUsd": 0.0},
        )
        ag["tokens"] += ev.input_tokens + ev.output_tokens
        ag["input"] += ev.input_tokens
        ag["cached"] += ev.cached_tokens
        ag["costUsd"] = round(ag["costUsd"] + float(ev.cost_usd or 0.0), 4)
        ag["model"] = ev.model

        md = model_acc.setdefault(ev.model, {"model": ev.model, "tokens": 0, "costUsd": 0.0})
        md["tokens"] += ev.input_tokens + ev.output_tokens
        md["costUsd"] = round(md["costUsd"] + float(ev.cost_usd or 0.0), 4)

    agents = [
        {
            "botId": a["botId"],
            "botName": a["botName"],
            "model": a["model"],
            "tokens": a["tokens"],
            "cacheHitPct": round((a["cached"] / max(a["input"], 1)) * 100),
            "costUsd": round(a["costUsd"], 2),
        }
        for a in sorted(agent_acc.values(), key=lambda x: x["tokens"], reverse=True)
    ]
    models = [
        {"model": m["model"], "tokens": m["tokens"], "costUsd": round(m["costUsd"], 2)}
        for m in sorted(model_acc.values(), key=lambda x: x["tokens"], reverse=True)
    ]
    return {"days": list(daily_map.values()), "agents": agents, "models": models}


@router.post("/audio/transcribe")
async def transcribe_voice(body: AudioTranscribeIn, db: AsyncSession = Depends(get_db)) -> dict:
    """Transcribe recorded voice audio using configured Whisper ASR provider (Groq / OpenAI / Custom)."""
    import base64
    from app.services.asr import transcribe_audio

    raw_b64 = body.dataBase64
    if "," in raw_b64 and raw_b64.startswith("data:"):
        raw_b64 = raw_b64.split(",", 1)[1]
    try:
        audio_bytes = base64.b64decode(raw_b64)
    except Exception:
        raise HTTPException(400, "Invalid base64 audio payload")
    if len(audio_bytes) < 64:
        raise HTTPException(400, "Audio clip is empty")
    if len(audio_bytes) > 25 * 1024 * 1024:
        raise HTTPException(413, "Audio clip exceeds 25MB limit")

    profile = await db.get(UserProfileRow, 1)
    provider = (profile.asr_provider or "groq") if profile else "groq"
    model = (profile.asr_model or "whisper-large-v3-turbo") if profile else "whisper-large-v3-turbo"
    base_url = (profile.asr_base_url or "") if profile else ""
    api_key = ""
    if profile and profile.asr_api_key_enc:
        try:
            api_key = vault_crypto.decrypt_text(profile.asr_api_key_enc)
        except Exception:
            api_key = ""

    try:
        text = await transcribe_audio(
            provider=provider,
            model=model,
            api_key=api_key,
            base_url=base_url,
            audio_bytes=audio_bytes,
            filename=body.filename or "recording.webm",
            mime_type=body.mimeType or "audio/webm",
            language=body.language or "",
        )
        return {"text": text, "provider": provider, "model": model}
    except Exception as exc:
        raise HTTPException(400, str(exc))


@router.post("/audio/models")
async def list_asr_models(body: dict | None = None, db: AsyncSession = Depends(get_db)) -> dict:
    """Fetch live ASR/Whisper model list from Groq, OpenAI, or Custom /models endpoint."""
    from app.services.asr import fetch_asr_models

    payload = body or {}
    profile = await db.get(UserProfileRow, 1)
    provider = str(payload.get("provider") or (profile.asr_provider if profile else "groq") or "groq")
    base_url = str(payload.get("baseUrl") if payload.get("baseUrl") is not None else (profile.asr_base_url if profile else ""))
    api_key = str(payload.get("apiKey") or "").strip()
    if not api_key and profile and profile.asr_api_key_enc:
        try:
            api_key = vault_crypto.decrypt_text(profile.asr_api_key_enc)
        except Exception:
            api_key = ""
    return await fetch_asr_models(provider=provider, api_key=api_key, base_url=base_url)
