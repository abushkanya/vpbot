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


def default_asr_model(provider: str) -> str:
    prov = (provider or "groq").strip().lower()
    if prov == "openai":
        return "gpt-4o-mini-transcribe"
    return "whisper-large-v3-turbo"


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
