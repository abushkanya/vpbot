"""LangChain OpenAI-compatible LLM factory and usage tracking."""

import json
from typing import Any
from langchain_core.language_models import LanguageModelInput
from langchain_core.messages import AIMessage, HumanMessage
from langchain_openai import ChatOpenAI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import ProviderRow, UsageEventRow
from app.services.vault import vault_crypto


class ReasoningChatOpenAI(ChatOpenAI):
    """ChatOpenAI subclass that preserves and passes back DeepSeek / OpenAI-compatible reasoning_content."""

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

    def _create_chat_result(
        self,
        response: dict | Any,
        generation_info: dict | None = None,
    ):
        result = super()._create_chat_result(response, generation_info)
        if isinstance(response, dict):
            choices = response.get("choices") or []
        elif hasattr(response, "model_dump"):
            choices = response.model_dump(warnings=False).get("choices") or []
        else:
            choices = []
        for gen, choice in zip(result.generations, choices):
            if not isinstance(choice, dict):
                continue
            msg = choice.get("message") or {}
            if not isinstance(msg, dict):
                continue
            rc = msg.get("reasoning_content") or msg.get("reasoning")
            if isinstance(rc, str) and rc:
                gen.message.additional_kwargs["reasoning_content"] = rc
        return result

    def _get_request_payload(
        self,
        input_: LanguageModelInput,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> dict:
        payload = super()._get_request_payload(input_, stop=stop, **kwargs)
        wire_messages = payload.get("messages")
        if not isinstance(wire_messages, list):
            return payload

        messages = self._convert_input(input_).to_messages()
        if len(wire_messages) != len(messages):
            return payload

        # Only pass reasoning_content back for assistant tool-call sub-turns within the
        # current user turn (after the last HumanMessage), matching DeepSeek / thinking API rules.
        last_human_idx = -1
        for i, m in enumerate(messages):
            if isinstance(m, HumanMessage):
                last_human_idx = i

        for i, (m, wire) in enumerate(zip(messages, wire_messages)):
            if i <= last_human_idx or not isinstance(m, AIMessage) or not isinstance(wire, dict):
                continue
            rc = (m.additional_kwargs or {}).get("reasoning_content")
            if isinstance(rc, str) and rc:
                wire["reasoning_content"] = rc

        return payload


ALL_REASONING_LEVELS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")


def default_reasoning_config(base_url: str = "") -> dict[str, Any]:
    """Sensible initial reasoning mapper config for a provider (fully editable in Settings)."""
    u = (base_url or "").lower()
    if "deepseek" in u:
        return {"mode": "thinking_and_effort", "levels": ["none", "low", "medium", "high", "max"]}
    if "openrouter" in u:
        return {"mode": "reasoning_object", "levels": ["none", "minimal", "low", "medium", "high", "xhigh", "max"]}
    return {"mode": "reasoning_effort", "levels": ["none", "low", "medium", "high"]}


def parse_reasoning_config(raw: str | None, base_url: str = "") -> dict[str, Any]:
    if raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict) and parsed.get("mode") in (
                "reasoning_effort",
                "thinking_and_effort",
                "reasoning_object",
                "disabled",
            ):
                levels = [lv for lv in (parsed.get("levels") or []) if lv in ALL_REASONING_LEVELS]
                return {"mode": parsed["mode"], "levels": levels}
        except Exception:
            pass
    return default_reasoning_config(base_url)


async def resolve_provider_for_model(
    db: AsyncSession,
    model_id: str,
) -> tuple[str, str, str, dict[str, Any]]:
    """Return (base_url, api_key, provider_name, reasoning_config) for a given model id."""
    providers = (await db.execute(select(ProviderRow).where(ProviderRow.active.is_(True)))).scalars().all()
    for p in providers:
        models = json.loads(p.models_json or "[]")
        if any(m.get("id") == model_id for m in models):
            api_key = vault_crypto.decrypt_text(p.api_key_enc) if p.api_key_enc else ""
            return p.base_url, api_key, p.name, parse_reasoning_config(p.reasoning_config_json, p.base_url)

    if providers:
        p = providers[0]
        api_key = vault_crypto.decrypt_text(p.api_key_enc) if p.api_key_enc else ""
        return p.base_url, api_key, p.name, parse_reasoning_config(p.reasoning_config_json, p.base_url)

    raise RuntimeError("Нет настроенных провайдеров. Добавь провайдера в Настройки → Провайдеры.")


def _build_reasoning_extra_body(
    reasoning_config: dict[str, Any],
    reasoning_effort: str | None,
) -> dict[str, Any] | None:
    """Build provider request payload strictly from the user-configured per-provider reasoning mapper."""
    eff = (reasoning_effort or "").strip().lower()
    if eff == "off":
        eff = "none"
    mode = str(reasoning_config.get("mode") or "disabled")
    levels = reasoning_config.get("levels") or []
    if mode == "disabled" or not eff or eff not in levels:
        return None

    if mode == "thinking_and_effort":
        return {
            "thinking": {"type": "disabled" if eff == "none" else "enabled"},
            "reasoning_effort": eff,
        }
    if mode == "reasoning_object":
        return {"reasoning": {"effort": eff}}
    if mode == "reasoning_effort":
        return {"reasoning_effort": eff}
    return None


async def build_chat_model(
    db: AsyncSession,
    model_id: str,
    temperature: float = 0.2,
    reasoning_effort: str | None = None,
) -> ChatOpenAI:
    """Create a configured ChatOpenAI instance pointing to the resolved OpenAI-compatible endpoint."""
    base_url, api_key, _, reasoning_config = await resolve_provider_for_model(db, model_id)
    if not api_key:
        raise ValueError("No API key configured for the selected provider.")

    extra_body = _build_reasoning_extra_body(reasoning_config, reasoning_effort)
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
