"""LangChain OpenAI-compatible LLM factory and usage tracking."""

import json
from langchain_openai import ChatOpenAI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import ProviderRow, UsageEventRow
from app.services.vault import vault_crypto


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


async def build_chat_model(
    db: AsyncSession,
    model_id: str,
    temperature: float = 0.2,
) -> ChatOpenAI:
    """Create a configured ChatOpenAI instance pointing to the resolved OpenAI-compatible endpoint."""
    base_url, api_key, _ = await resolve_provider_for_model(db, model_id)
    if not api_key:
        raise ValueError("No API key configured for the selected provider.")

    return ChatOpenAI(
        model=model_id,
        base_url=base_url,
        api_key=api_key,
        temperature=temperature,
        timeout=90,
        max_retries=2,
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
