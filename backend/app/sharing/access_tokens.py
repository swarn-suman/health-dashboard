"""Doctor share tokens — store hashes only."""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone


def mint_share_token() -> tuple[str, str]:
    """Returns (raw_token, sha256_hex). Persist only the hash."""
    raw = secrets.token_urlsafe(32)
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    return raw, digest


def default_expiry(hours: int = 72) -> datetime:
    return datetime.now(timezone.utc) + timedelta(hours=hours)


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()
