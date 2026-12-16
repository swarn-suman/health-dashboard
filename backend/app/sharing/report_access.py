"""Report share access checks."""

from __future__ import annotations

from datetime import datetime, timezone


def is_share_active(*, expires_at: datetime, revoked: bool) -> bool:
    if revoked:
        return False
    now = datetime.now(timezone.utc)
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    return expires_at > now
