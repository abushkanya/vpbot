"""LangChain OpenAI-compatible LLM factory and usage tracking."""

import json
from typing import Any
from langchain_openai import ChatOpenAI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import ProviderRow, UsageEventRow
from app.services.vault import vault_crypto


class ReasoningChatOpenAI(ChatOpenAI):
    """ChatOpenAI subclass that preserves DeepSeek / OpenAI-compatible delta.reasoning_content."""

    def _convert_chunk_to_generation_chunk(
        self,
        chunk: dict,
        default_chunk_class: type,
        base_generation_info: dict | None,
    ):
        gen_chunk = super()._convert_chunk_to_generation_chunk(
            chunk, default_chunk_class, base_generation_info
        )
        if gen_chunk is not None:
            choices = chunk.get("choices") or []
            if choices and isinstance(choices[0], dict):
                delta = choices[0].get("delta") or {}
                rc = delta.get("reasoning_content") or delta.get("reasoning")
                if isinstance(rc, str) and rc:
                    gen_chunk.message.additional_kwargs["reasoning_content"] = rc
        return gen_chunk


async def resolve_provider_for_model(
    db: AsyncSession,
    model_id: str,
) -> tuple[str, str, str]:
    """Return (base_url, api_key, provider_name) for a given model id."""
    providers = (await db.execute(select(ProviderRow).where(ProviderRow.active.is_(True)))).scalars().all()
    for p in providers:
        models = json.loads(p.models_json or "[]")
        if any(m.get("id") == model_id for m in models):
            api_key = vault_crypto.decrypt_text(p.api_key_enc) if p.api_key_enc else settings.openai_compatible_key
            return p.base_url, api_key, p.name

    # Fallback to first active provider or .env
    if providers:
        p = providers[0]
        api_key = vault_crypto.decrypt_text(p.api_key_enc) if p.api_key_enc else settings.openai_compatible_key
        return p.base_url, api_key, p.name

    return (
        settings.openai_compatible_endpoint.rstrip("/"),
        settings.openai_compatible_key,
        "Default (.env)",
    )


def _build_reasoning_extra_body(
    base_url: str,
    model_id: str,
    reasoning_effort: str | None,
) -> dict[str, Any] | None:
    """Map UI reasoningEffort ('off'|'low'|'medium'|'high'|'max') to provider-native parameters."""
    eff = (reasoning_effort or "").strip().lower()
    if eff not in ("off", "low", "medium", "high", "max"):
        return None
    u = (base_url or "").lower()
    m = (model_id or "").lower()

    # DeepSeek V4 / deepseek-flash native thinking + reasoning_effort (none | low | medium | high | max)
    if "deepseek" in u or m.startswith("deepseek"):
        if eff == "off":
            return {"thinking": {"type": "disabled"}, "reasoning_effort": "none"}
        return {"thinking": {"type": "enabled"}, "reasoning_effort": eff}

    # OpenRouter unified reasoning object
    if "openrouter" in u:
        mapped = "none" if eff == "off" else ("high" if eff == "max" else eff)
        return {"reasoning": {"effort": mapped}}

    # OpenAI o1/o3/o4/gpt-5 & Gemini OpenAI-compatible endpoints
    if any(k in m for k in ("o1", "o3", "o4", "gpt-5", "gemini", "grok", "qwen")):
        if eff == "off":
            # o1/o3/o4 do not accept 'none'; fall back to 'low'
            mapped = "low" if any(m.startswith(p) for p in ("o1", "o3", "o4")) else "none"
        else:
            mapped = "high" if eff == "max" else eff
        return {"reasoning_effort": mapped}

    return None


async def build_chat_model(
    db: AsyncSession,
    model_id: str,
    temperature: float = 0.2,
    reasoning_effort: str | None = None,
) -> ChatOpenAI:
    """Create a configured ChatOpenAI instance pointing to the resolved OpenAI-compatible endpoint."""
    base_url, api_key, _ = await resolve_provider_for_model(db, model_id)
    if not api_key:
        raise ValueError("No API key configured for the selected provider.")

    extra_body = _build_reasoning_extra_body(base_url, model_id, reasoning_effort)
    kwargs: dict[str, Any] = {}
    if extra_body:
        kwargs["extra_body"] = extra_body

    return ReasoningChatOpenAI(
        model=model_id,
        base_url=base_url,
        api_key=api_key,
        temperature=temperature,
        timeout=90,
        max_retries=2,
        stream_usage=True,
        **kwargs,
    )


async def record_usage(
    db: AsyncSession,
    bot_id: str,
    model_id: str,
    input_tokens: int,
    output_tokens: int,
    cached_tokens: int = 0,
) -> None:
    """Persist token usage event for analytics."""
    if input_tokens <= 0 and output_tokens <= 0:
        return
    # Approximate default OpenAI-compatible pricing ($/1M tokens)
    cost = (
        max(0, input_tokens - cached_tokens) * 0.27
        + cached_tokens * 0.07
        + output_tokens * 1.10
    ) / 1_000_000
    db.add(
        UsageEventRow(
            bot_id=bot_id,
            model=model_id,
            input_tokens=input_tokens,
            cached_tokens=cached_tokens,
            output_tokens=output_tokens,
            cost_usd=round(cost, 6),
        )
    )
    await db.commit()
