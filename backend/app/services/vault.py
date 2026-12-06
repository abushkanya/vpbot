"""Zero-exposure AES-256-GCM vault encryption service."""

import base64
import json
import os
import time
from typing import Any
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.config import settings


class VaultCrypto:
    """Encrypts and decrypts secret payloads using a local 256-bit master key."""

    def __init__(self) -> None:
        self._key = self._load_or_create_key()
        self._aesgcm = AESGCM(self._key)

    def _load_or_create_key(self) -> bytes:
        path = settings.vault_key_path
        if path.exists():
            raw = base64.b64decode(path.read_text(encoding="utf-8").strip())
            if len(raw) == 32:
                return raw
        key = AESGCM.generate_key(bit_length=256)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(base64.b64encode(key).decode("ascii"), encoding="utf-8")
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
        return key

    def encrypt_dict(self, payload: dict[str, Any]) -> str:
        nonce = os.urandom(12)
        plaintext = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        ciphertext = self._aesgcm.encrypt(nonce, plaintext, None)
        return base64.b64encode(nonce + ciphertext).decode("ascii")

    def decrypt_dict(self, token: str) -> dict[str, Any]:
        raw = base64.b64decode(token.encode("ascii"))
        nonce, ciphertext = raw[:12], raw[12:]
        plaintext = self._aesgcm.decrypt(nonce, ciphertext, None)
        return json.loads(plaintext.decode("utf-8"))

    def encrypt_text(self, value: str) -> str:
        return self.encrypt_dict({"v": value})

    def decrypt_text(self, token: str) -> str:
        return str(self.decrypt_dict(token).get("v", ""))


vault_crypto = VaultCrypto()


class EphemeralSecretStore:
    """In-memory AES-GCM encrypted one-time secrets scoped to (bot_id, ref) with TTL (never written to DB)."""

    DEFAULT_TTL_SECONDS = 900  # 15 minutes

    def __init__(self) -> None:
        self._items: dict[tuple[str, str], dict[str, Any]] = {}

    def _prune(self) -> None:
        now = time.time()
        expired = [k for k, v in self._items.items() if v.get("expires_at", 0) <= now]
        for k in expired:
            self._items.pop(k, None)

    def put(
        self,
        bot_id: str,
        ref: str,
        values: dict[str, str],
        domains: list[str] | None = None,
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
    ) -> None:
        self._prune()
        clean_ref = ref.strip()
        self._items[(bot_id, clean_ref)] = {
            "ref": clean_ref,
            "domains": [d.strip() for d in (domains or []) if d and d.strip()],
            "fields": list(values.keys()),
            "payload_enc": vault_crypto.encrypt_dict(values),
            "expires_at": time.time() + max(60, ttl_seconds),
        }

    def get_entry(self, bot_id: str, ref: str) -> dict[str, Any] | None:
        self._prune()
        entry = self._items.get((bot_id, ref.strip()))
        if not entry:
            return None
        return {
            "ref": entry["ref"],
            "domains": list(entry["domains"]),
            "fields": list(entry["fields"]),
            "payload": vault_crypto.decrypt_dict(entry["payload_enc"]),
        }

    def list_for_bot(self, bot_id: str) -> list[dict[str, Any]]:
        self._prune()
        out: list[dict[str, Any]] = []
        for (bid, _), entry in self._items.items():
            if bid == bot_id:
                out.append(
                    {
                        "ref": entry["ref"],
                        "domains": list(entry["domains"]),
                        "fields": list(entry["fields"]),
                    }
                )
        return out


ephemeral_secrets = EphemeralSecretStore()
