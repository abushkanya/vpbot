"""Multi-provider Whisper ASR transcription service (Groq, OpenAI, Custom OpenAI-compatible)."""

import httpx

GROQ_TRANSCRIPTIONS_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
OPENAI_TRANSCRIPTIONS_URL = "https://api.openai.com/v1/audio/transcriptions"


def resolve_asr_endpoint(provider: str, base_url: str = "") -> str:
    prov = (provider or "groq").strip().lower()
    if prov == "openai":
        return OPENAI_TRANSCRIPTIONS_URL
    if prov == "custom":
        clean = (base_url or "").strip().rstrip("/")
        if not clean:
            raise ValueError("Custom ASR Base URL is not configured in Settings -> General -> Whisper ASR.")
        return clean if clean.endswith("/audio/transcriptions") else f"{clean}/audio/transcriptions"
    return GROQ_TRANSCRIPTIONS_URL


def resolve_asr_models_url(provider: str, base_url: str = "") -> str:
    prov = (provider or "groq").strip().lower()
    if prov == "openai":
        return "https://api.openai.com/v1/models"
    if prov == "custom":
        clean = (base_url or "").strip().rstrip("/")
        if not clean:
            return ""
        if clean.endswith("/audio/transcriptions"):
            clean = clean[: -len("/audio/transcriptions")]
        return f"{clean}/models"
    return "https://api.groq.com/openai/v1/models"


def default_asr_model(provider: str) -> str:
    prov = (provider or "groq").strip().lower()
    if prov == "openai":
        return "gpt-4o-mini-transcribe"
    return "whisper-large-v3-turbo"


def fallback_asr_models(provider: str) -> list[str]:
    prov = (provider or "groq").strip().lower()
    if prov == "openai":
        return ["gpt-4o-mini-transcribe", "gpt-4o-transcribe", "whisper-1"]
    if prov == "custom":
        return ["whisper-1"]
    return ["whisper-large-v3-turbo", "whisper-large-v3"]


async def fetch_asr_models(provider: str, api_key: str = "", base_url: str = "") -> dict:
    """Fetch live ASR/Whisper model IDs from Groq, OpenAI, or Custom /models endpoint."""
    prov = (provider or "groq").strip().lower()
    if prov == "off":
        return {"models": [], "live": False, "error": None}
    url = resolve_asr_models_url(prov, base_url)
    if not url:
        return {"models": fallback_asr_models(prov), "live": False, "error": "Base URL is empty"}
    if prov in ("groq", "openai") and not api_key:
        return {"models": fallback_asr_models(prov), "live": False, "error": "API key not set yet"}

    headers: dict[str, str] = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
            data = resp.json()
        raw_ids = [str(m.get("id", "")) for m in (data.get("data") or []) if m.get("id")]
        if prov in ("groq", "openai"):
            asr_ids = sorted(
                mid for mid in raw_ids
                if any(k in mid.lower() for k in ("whisper", "transcribe", "asr", "stt"))
            )
        else:
            asr_ids = sorted(raw_ids)
        if asr_ids:
            return {"models": asr_ids, "live": True, "error": None}
        return {"models": fallback_asr_models(prov), "live": False, "error": "No ASR models in /models response"}
    except Exception as exc:
        return {
            "models": fallback_asr_models(prov),
            "live": False,
            "error": f"{type(exc).__name__}: {exc}",
        }


async def transcribe_audio(
    provider: str,
    model: str,
    api_key: str,
    base_url: str,
    audio_bytes: bytes,
    filename: str = "recording.webm",
    mime_type: str = "audio/webm",
    language: str = "",
) -> str:
    """Transcribe raw audio bytes via Groq, OpenAI, or custom OpenAI-compatible Whisper API."""
    prov = (provider or "groq").strip().lower()
    if prov == "off":
        raise ValueError("Voice input (ASR) is disabled in Settings.")
    if prov in ("groq", "openai") and not api_key:
        raise ValueError(
            f"{prov.upper()} API key is not configured. Add it in Settings -> General -> Whisper ASR."
        )

    endpoint = resolve_asr_endpoint(prov, base_url)
    use_model = (model or "").strip() or default_asr_model(prov)

    headers: dict[str, str] = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    form_data: dict[str, str] = {
        "model": use_model,
        "response_format": "json",
    }
    if language.strip():
        form_data["language"] = language.strip()

    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(
            endpoint,
            headers=headers,
            data=form_data,
            files={"file": (filename, audio_bytes, mime_type or "audio/webm")},
        )
        if resp.status_code >= 400:
            detail = resp.text[:300]
            raise RuntimeError(f"ASR API {resp.status_code}: {detail}")
        payload = resp.json()
        return str(payload.get("text", "")).strip()
