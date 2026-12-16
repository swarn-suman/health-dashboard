"""Resend API credentials — Settings UI store (encrypted) or env fallback."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from app.config import get_settings
from app.database.firestore import get_db
from app.security.encryption import decrypt_secret, encrypt_secret

DOC_PATH = ("app_config", "resend")


@dataclass(frozen=True)
class ResendCredentials:
    api_key: str
    from_email: str
    enabled: bool
    source: str  # "settings" | "env" | "none"


def _doc_ref():
    db = get_db()
    if db is None:
        return None
    return db.collection(DOC_PATH[0]).document(DOC_PATH[1])


def load_stored_config() -> dict[str, Any] | None:
    try:
        ref = _doc_ref()
        if ref is None:
            return None
        snap = ref.get()
        if not snap.exists:
            return None
        return snap.to_dict() or {}
    except Exception:
        return None


def public_status() -> dict[str, Any]:
    settings = get_settings()
    stored = load_stored_config() or {}
    from_email = (stored.get("from_email") or settings.resend_from_email or "").strip()
    key_configured = bool(stored.get("api_key_enc") or settings.resend_api_key)
    enabled_flag = bool(stored.get("enabled", bool(settings.resend_api_key)))

    source = "none"
    if stored.get("api_key_enc") or stored.get("from_email"):
        source = "settings"
    elif settings.resend_api_key or settings.resend_from_email:
        source = "env"

    return {
        "configured": bool(key_configured and from_email),
        "enabled": enabled_flag and bool(key_configured and from_email),
        "from_email": from_email,
        "api_key_configured": key_configured,
        "source": source,
        "updated_at": stored.get("updated_at"),
    }


def resolve_credentials() -> ResendCredentials:
    settings = get_settings()
    stored = load_stored_config() or {}

    from_email = (stored.get("from_email") or settings.resend_from_email or "").strip()
    enabled_flag = bool(stored.get("enabled", bool(settings.resend_api_key)))

    api_key = ""
    if stored.get("api_key_enc"):
        try:
            api_key = decrypt_secret(stored["api_key_enc"])
        except Exception:
            api_key = ""
    elif settings.resend_api_key:
        api_key = settings.resend_api_key

    if stored.get("api_key_enc") or stored.get("from_email"):
        source = "settings"
    elif settings.resend_api_key or settings.resend_from_email:
        source = "env"
    else:
        source = "none"

    enabled = enabled_flag and bool(api_key and from_email)
    return ResendCredentials(
        api_key=api_key,
        from_email=from_email,
        enabled=enabled,
        source=source if (api_key or from_email) else "none",
    )


def save_credentials(
    *,
    api_key: str | None,
    from_email: str,
    enabled: bool | None,
    updated_by: str,
) -> dict[str, Any]:
    ref = _doc_ref()
    if ref is None:
        raise RuntimeError("Firestore unavailable — cannot save Resend settings")

    existing = load_stored_config() or {}
    email = from_email.strip()
    if not email or "@" not in email:
        raise ValueError("from_email must be a valid sender address")

    key_enc = existing.get("api_key_enc")
    if api_key is not None and api_key.strip():
        key_enc = encrypt_secret(api_key.strip())
    if not key_enc and not get_settings().resend_api_key:
        raise ValueError("api_key is required on first save")

    en = existing.get("enabled", False) if enabled is None else bool(enabled)
    payload = {
        "from_email": email,
        "api_key_enc": key_enc,
        "enabled": en,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "updated_by": updated_by,
    }
    ref.set(payload, merge=True)
    return public_status()


def clear_credentials(*, updated_by: str) -> dict[str, Any]:
    ref = _doc_ref()
    if ref is None:
        raise RuntimeError("Firestore unavailable — cannot clear Resend settings")
    ref.set(
        {
            "from_email": "",
            "api_key_enc": "",
            "enabled": False,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "updated_by": updated_by,
            "cleared": True,
        },
        merge=True,
    )
    return public_status()
