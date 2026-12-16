"""Owner-editable alert settings (Firestore ``app_config/alerts``)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from app.database.firestore import get_db

DOC_PATH = ("app_config", "alerts")
MIN_LEVELS = ("attention", "urgent")
DEFAULT_MAX_EMAILS_PER_DAY = 60


@dataclass(frozen=True)
class AlertConfig:
    enabled: bool = True
    min_level: str = "attention"
    include_values: bool = True
    max_emails_per_day: int = DEFAULT_MAX_EMAILS_PER_DAY
    muted_emails: tuple[str, ...] = field(default_factory=tuple)

    def public(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "min_level": self.min_level,
            "include_values": self.include_values,
            "max_emails_per_day": self.max_emails_per_day,
            "muted_emails": list(self.muted_emails),
        }


def _doc_ref():
    db = get_db()
    return None if db is None else db.collection(DOC_PATH[0]).document(DOC_PATH[1])


def _from_dict(data: dict[str, Any]) -> AlertConfig:
    min_level = data.get("min_level")
    cap = data.get("max_emails_per_day")
    muted = data.get("muted_emails")
    return AlertConfig(
        enabled=bool(data.get("enabled", True)),
        min_level=min_level if min_level in MIN_LEVELS else "attention",
        include_values=bool(data.get("include_values", True)),
        max_emails_per_day=int(cap) if isinstance(cap, int) and 1 <= cap <= 500 else DEFAULT_MAX_EMAILS_PER_DAY,
        muted_emails=tuple(sorted({str(e).strip().lower() for e in muted if str(e).strip()})) if isinstance(muted, list) else (),
    )


def load_config() -> AlertConfig:
    try:
        ref = _doc_ref()
        if ref is None:
            return AlertConfig()
        snap = ref.get()
        return _from_dict(snap.to_dict() or {}) if snap.exists else AlertConfig()
    except Exception:
        return AlertConfig()


def save_config(
    *,
    enabled: bool | None,
    min_level: str | None,
    include_values: bool | None,
    muted_emails: list[str] | None,
    updated_by: str,
) -> AlertConfig:
    ref = _doc_ref()
    if ref is None:
        raise RuntimeError("Firestore unavailable - cannot save alert settings")
    if min_level is not None and min_level not in MIN_LEVELS:
        raise ValueError("min_level must be 'attention' or 'urgent'")
    current = load_config()
    payload: dict[str, Any] = {
        "enabled": current.enabled if enabled is None else bool(enabled),
        "min_level": current.min_level if min_level is None else min_level,
        "include_values": current.include_values if include_values is None else bool(include_values),
        "max_emails_per_day": current.max_emails_per_day,
        "muted_emails": list(current.muted_emails if muted_emails is None else sorted({e.strip().lower() for e in muted_emails if e.strip()})),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "updated_by": updated_by,
    }
    ref.set(payload, merge=True)
    return _from_dict(payload)


def recipients(config: AlertConfig) -> list[str]:
    """Everyone who can sign in (owner, caregivers, viewers), minus anyone who muted alerts."""
    from app.security.members import EMAIL_RE, list_members

    try:
        members = list_members()
    except Exception:
        return []
    muted = set(config.muted_emails)
    seen: set[str] = set()
    out: list[str] = []
    for m in members:
        email = str(m.get("email") or "").strip().lower()
        if not email or email in muted or email in seen or not EMAIL_RE.match(email):
            continue
        seen.add(email)
        out.append(email)
    return out
