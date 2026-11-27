"""Zero-exposure AES-256-GCM vault encryption service."""

import base64
import json
import os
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
