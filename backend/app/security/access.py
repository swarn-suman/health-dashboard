"""Email allowlist for private family access."""

from __future__ import annotations

import logging
import threading
import time
from datetime import datetime, timezone
from typing import Iterable

from app.config import get_settings
from app.database.firestore import get_db

logger = logging.getLogger(__name__)

ACCESS_DOC = ("app_config", "access")

# Every authenticated request checks the allowlist; a short TTL keeps that off Firestore.
_CACHE_TTL_SECONDS = 60.0
_cache_lock = threading.Lock()
_cached_emails: set[str] | None = None
_cached_at = 0.0


def invalidate_allowlist_cache() -> None:
    global _cached_emails
    with _cache_lock:
        _cached_emails = None


def _normalize_email(email: str | None) -> str | None:
    if not email or not isinstance(email, str):
        return None
    cleaned = email.strip().lower()
    return cleaned or None


def parse_email_list(raw: str | Iterable[str] | None) -> set[str]:
    if raw is None:
        return set()
    if isinstance(raw, str):
        parts = raw.replace(";", ",").split(",")
    else:
        parts = list(raw)
    return {e for e in (_normalize_email(p) for p in parts) if e}


def load_stored_allowed_emails() -> set[str]:
    global _cached_emails, _cached_at
    now = time.monotonic()
    with _cache_lock:
        if _cached_emails is not None and now - _cached_at < _CACHE_TTL_SECONDS:
            return set(_cached_emails)
    db = get_db()
    if db is None:
        return set()
    try:
        snap = db.collection(ACCESS_DOC[0]).document(ACCESS_DOC[1]).get()
        data = (snap.to_dict() or {}) if snap.exists else {}
        emails = parse_email_list(data.get("emails") or [])
    except Exception:
        logger.exception("failed_loading_allowed_emails")
        return set()
    with _cache_lock:
        _cached_emails = set(emails)
        _cached_at = now
    return emails


def allowed_emails() -> set[str]:
    """Union of env ALLOWED_EMAILS and Firestore app_config/access.emails."""
    settings = get_settings()
    return parse_email_list(settings.allowed_emails) | load_stored_allowed_emails()


def is_email_allowed(email: str | None) -> bool:
    normalized = _normalize_email(email)
    if not normalized:
        return False
    allow = allowed_emails()
    if not allow:
        # Fail closed in production when nothing is configured.
        settings = get_settings()
        return settings.app_env != "production"
    return normalized in allow


def save_allowed_emails(emails: Iterable[str]) -> list[str]:
    db = get_db()
    if db is None:
        raise RuntimeError("Firestore unavailable — cannot save access list")
    cleaned = sorted(parse_email_list(emails))
    if not cleaned:
        raise ValueError("At least one allowed email is required")
    settings = get_settings()
    env_emails = parse_email_list(settings.allowed_emails)
    # Keep env bootstrap emails even if omitted from UI save.
    merged = sorted(set(cleaned) | env_emails)
    db.collection(ACCESS_DOC[0]).document(ACCESS_DOC[1]).set(
        {
            "emails": merged,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        },
        merge=True,
    )
    invalidate_allowlist_cache()
    return merged
