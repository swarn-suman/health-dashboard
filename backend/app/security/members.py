"""Family member allowlist + pending invites."""

from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from typing import Any, Literal

from app.config import get_settings
from app.database.firestore import get_db
from app.security.access import allowed_emails, parse_email_list, save_allowed_emails
from app.security.family import PRIMARY_PATIENT_ID

logger = logging.getLogger(__name__)

MEMBERS_DOC = ("app_config", "members")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

MemberRole = Literal["owner", "caregiver", "viewer"]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize(email: str) -> str:
    return email.strip().lower()


def _doc() -> Any:
    db = get_db()
    if db is None:
        raise RuntimeError("Firestore unavailable")
    return db.collection(MEMBERS_DOC[0]).document(MEMBERS_DOC[1])


def _load_members_map() -> dict[str, dict[str, Any]]:
    try:
        snap = _doc().get()
    except RuntimeError:
        return {}
    if not snap.exists:
        return {}
    data = snap.to_dict() or {}
    raw = data.get("by_email") or {}
    if not isinstance(raw, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for key, value in raw.items():
        email = _normalize(str(key))
        if not email:
            continue
        entry = value if isinstance(value, dict) else {}
        out[email] = {
            "email": email,
            "role": entry.get("role") or "caregiver",
            "status": entry.get("status") or "invited",
            "uid": entry.get("uid"),
            "updated_at": entry.get("updated_at"),
        }
    return out


def _save_members_map(members: dict[str, dict[str, Any]]) -> None:
    _doc().set({"by_email": members, "updated_at": _now()}, merge=True)


def list_members() -> list[dict[str, Any]]:
    """Union allowlist + member metadata for Settings UI."""
    settings = get_settings()
    env_emails = parse_email_list(settings.allowed_emails)
    allow = allowed_emails()
    stored = _load_members_map()

    # Seed missing allowlisted emails into the view.
    for email in allow:
        if email not in stored:
            stored[email] = {
                "email": email,
                "role": "caregiver",
                "status": "allowed",
                "uid": None,
                "updated_at": None,
                "locked": email in env_emails,
            }
        else:
            stored[email]["locked"] = email in env_emails

    # Include pending invites even if somehow missing from allow (shouldn't happen).
    for email, entry in list(stored.items()):
        entry["email"] = email
        entry.setdefault("locked", email in env_emails)

    return sorted(stored.values(), key=lambda m: (m.get("role") != "owner", m["email"]))


def add_member(email: str, role: MemberRole = "caregiver") -> dict[str, Any]:
    normalized = _normalize(email)
    if not EMAIL_RE.match(normalized):
        raise ValueError("Enter a valid email address")
    if role not in {"caregiver", "viewer"}:
        raise ValueError("Role must be caregiver or viewer")

    members = _load_members_map()
    save_allowed_emails(allowed_emails() | {normalized})

    uid = None
    status = "invited"
    try:
        from firebase_admin import auth

        from app.security.family import FAMILY_ID, grant_role_on_all_family_patients

        user = auth.get_user_by_email(normalized)
        uid = user.uid
        grant_role_on_all_family_patients(uid, role, FAMILY_ID)
        # Ensure at least primary is present if family collection is empty.
        record = auth.get_user(uid)
        claims = dict(record.custom_claims or {})
        patient_map = dict(claims.get("patients") or {})
        if PRIMARY_PATIENT_ID not in patient_map:
            patient_map[PRIMARY_PATIENT_ID] = role
            claims["patients"] = patient_map
            auth.set_custom_user_claims(uid, claims)
        status = "active"
    except Exception:
        # User has not signed in yet — invite is enough to allow first login.
        logger.info("member_invite_pending email=%s", normalized)

    entry = {
        "email": normalized,
        "role": role,
        "status": status,
        "uid": uid,
        "updated_at": _now(),
    }
    members[normalized] = entry
    _save_members_map(members)
    entry["locked"] = normalized in parse_email_list(get_settings().allowed_emails)
    return entry


def remove_member(email: str) -> dict[str, Any]:
    normalized = _normalize(email)
    settings = get_settings()
    env_emails = parse_email_list(settings.allowed_emails)
    if normalized in env_emails:
        raise ValueError("Cannot remove emails configured in ALLOWED_EMAILS on the server")

    members = _load_members_map()
    members.pop(normalized, None)
    _save_members_map(members)

    remaining = (allowed_emails() - {normalized}) | env_emails
    if not remaining:
        raise ValueError("At least one allowed email is required")
    save_allowed_emails(remaining)

    # Best-effort: clear patient claims if the Firebase user exists.
    try:
        from firebase_admin import auth

        user = auth.get_user_by_email(normalized)
        claims = dict(user.custom_claims or {})
        patients = dict(claims.get("patients") or {})
        patients.pop(PRIMARY_PATIENT_ID, None)
        if patients:
            claims["patients"] = patients
        else:
            claims.pop("patients", None)
        claims.pop("admin", None)
        auth.set_custom_user_claims(user.uid, claims or None)
    except Exception:
        logger.info("member_remove_claims_skipped email=%s", normalized)

    return {"removed": normalized, "emails": sorted(allowed_emails())}


def upsert_owner_member(email: str, uid: str) -> None:
    normalized = _normalize(email)
    if not normalized:
        return
    members = _load_members_map()
    members[normalized] = {
        "email": normalized,
        "role": "owner",
        "status": "active",
        "uid": uid,
        "updated_at": _now(),
    }
    _save_members_map(members)


def apply_pending_invite(email: str | None, uid: str) -> dict[str, Any] | None:
    """On first login, apply stored role claims for invited members."""
    normalized = (email or "").strip().lower()
    if not normalized:
        return None
    members = _load_members_map()
    entry = members.get(normalized)
    if not entry:
        return None
    role = entry.get("role") or "caregiver"
    if role == "owner":
        return None
    try:
        from app.security.family import FAMILY_ID, grant_role_on_all_family_patients

        grant_role_on_all_family_patients(uid, role, FAMILY_ID)
        entry["status"] = "active"
        entry["uid"] = uid
        entry["updated_at"] = _now()
        members[normalized] = entry
        _save_members_map(members)
        return {"email": normalized, "role": role, "needs_token_refresh": True}
    except Exception:
        logger.exception("apply_pending_invite_failed email=%s", normalized)
        return None
