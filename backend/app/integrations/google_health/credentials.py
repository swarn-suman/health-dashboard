"""Resolve Google Health OAuth credentials per family member (patient) or global fallback."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from app.config import get_settings
from app.database.firestore import get_db
from app.security.encryption import decrypt_secret, encrypt_secret

GLOBAL_DOC = ("app_config", "google_health")
INTEGRATION_ID = "google_health"


@dataclass(frozen=True)
class GoogleHealthCredentials:
    client_id: str
    client_secret: str
    redirect_uri: str
    enabled: bool
    source: str  # "patient" | "settings" | "env" | "none"
    patient_id: str | None = None
    member_name: str | None = None


def _global_ref():
    db = get_db()
    if db is None:
        return None
    return db.collection(GLOBAL_DOC[0]).document(GLOBAL_DOC[1])


def _patient_integration_ref(patient_id: str):
    db = get_db()
    if db is None:
        return None
    return (
        db.collection("patients")
        .document(patient_id)
        .collection("integrations")
        .document(INTEGRATION_ID)
    )


def _default_redirect_uri() -> str:
    settings = get_settings()
    if settings.google_redirect_uri:
        return settings.google_redirect_uri
    base = settings.api_base_url.rstrip("/")
    return f"{base}/api/v1/integrations/google-health/callback"


def _load_doc(ref) -> dict[str, Any]:
    if ref is None:
        return {}
    try:
        snap = ref.get()
        if not snap.exists:
            return {}
        return snap.to_dict() or {}
    except Exception:
        return {}


def load_stored_config(patient_id: str | None = None) -> dict[str, Any] | None:
    """Load patient-scoped credentials first, else global Settings doc."""
    try:
        if patient_id:
            stored = _load_doc(_patient_integration_ref(patient_id))
            if stored.get("client_id") or stored.get("client_secret_enc"):
                return stored
        stored = _load_doc(_global_ref())
        return stored or None
    except Exception:
        return None


def _member_name(patient_id: str | None) -> str | None:
    if not patient_id:
        return None
    db = get_db()
    if db is None:
        return None
    try:
        snap = db.collection("patients").document(patient_id).get()
        if not snap.exists:
            return None
        data = snap.to_dict() or {}
        return (data.get("display_name") or patient_id).strip()
    except Exception:
        return None


def public_status(patient_id: str | None = None) -> dict[str, Any]:
    """Safe status for the Settings UI — never returns the secret."""
    settings = get_settings()
    stored = load_stored_config(patient_id) or {}
    client_id = (stored.get("client_id") or settings.google_client_id or "").strip()
    secret_configured = bool(stored.get("client_secret_enc") or settings.google_client_secret)
    redirect_uri = (stored.get("redirect_uri") or _default_redirect_uri()).strip()
    enabled = bool(stored.get("enabled", settings.google_health_enabled))

    source = "none"
    if patient_id and (
        _load_doc(_patient_integration_ref(patient_id)).get("client_id")
        or _load_doc(_patient_integration_ref(patient_id)).get("client_secret_enc")
    ):
        source = "patient"
    elif stored.get("client_id") or stored.get("client_secret_enc"):
        source = "settings"
    elif settings.google_client_id or settings.google_client_secret:
        source = "env"

    name = _member_name(patient_id)
    patient_doc = _load_doc(_patient_integration_ref(patient_id)) if patient_id else {}
    last_sync_status = patient_doc.get("last_sync_status")
    last_sync_at = patient_doc.get("last_sync_at")
    last_sync_error = patient_doc.get("last_sync_error")
    # Clear stuck "running" after 10 minutes so the UI does not look wedged forever.
    if last_sync_status == "running" and isinstance(last_sync_at, str):
        try:
            started = datetime.fromisoformat(last_sync_at.replace("Z", "+00:00"))
            age = datetime.now(timezone.utc) - started.astimezone(timezone.utc)
            if age.total_seconds() > 600:
                last_sync_status = "error"
                last_sync_error = last_sync_error or "Previous sync timed out — try Sync now again"
        except Exception:
            pass
    return {
        "configured": bool(client_id and secret_configured and redirect_uri),
        "enabled": enabled and bool(client_id and secret_configured),
        "client_id": client_id,
        "client_secret_configured": secret_configured,
        "redirect_uri": redirect_uri,
        "source": source,
        "updated_at": stored.get("updated_at"),
        "patient_id": patient_id,
        "member_name": name,
        "oauth_connected": bool(patient_doc.get("oauth_connected") and patient_doc.get("refresh_token_enc")),
        "oauth_connected_at": patient_doc.get("oauth_connected_at"),
        "account_linked": patient_doc.get("account_linked"),
        "last_sync_at": last_sync_at,
        "last_sync_status": last_sync_status,
        "last_sync_error": last_sync_error,
        "last_sync_counts": patient_doc.get("last_sync_counts"),
    }


def resolve_credentials(patient_id: str | None = None) -> GoogleHealthCredentials:
    settings = get_settings()
    stored = load_stored_config(patient_id) or {}

    client_id = (stored.get("client_id") or settings.google_client_id or "").strip()
    redirect_uri = (stored.get("redirect_uri") or _default_redirect_uri()).strip()
    enabled_flag = bool(stored.get("enabled", settings.google_health_enabled))

    secret = ""
    if stored.get("client_secret_enc"):
        try:
            secret = decrypt_secret(stored["client_secret_enc"])
        except Exception:
            secret = ""
    elif settings.google_client_secret:
        secret = settings.google_client_secret

    patient_stored = _load_doc(_patient_integration_ref(patient_id)) if patient_id else {}
    if patient_id and (patient_stored.get("client_id") or patient_stored.get("client_secret_enc")):
        source = "patient"
    elif stored.get("client_id") or stored.get("client_secret_enc"):
        source = "settings"
    elif settings.google_client_id or settings.google_client_secret:
        source = "env"
    else:
        source = "none"

    enabled = enabled_flag and bool(client_id and secret and redirect_uri)
    return GoogleHealthCredentials(
        client_id=client_id,
        client_secret=secret,
        redirect_uri=redirect_uri,
        enabled=enabled,
        source=source,
        patient_id=patient_id,
        member_name=_member_name(patient_id),
    )


def save_credentials(
    *,
    patient_id: str,
    client_id: str,
    client_secret: str | None,
    redirect_uri: str | None,
    enabled: bool | None,
    updated_by: str,
) -> dict[str, Any]:
    """Upsert Google OAuth credentials for one family member (patient)."""
    if not patient_id.strip():
        raise ValueError("patient_id (family member) is required")

    db = get_db()
    if db is None:
        raise RuntimeError("Firestore unavailable — cannot save settings")

    patient_ref = db.collection("patients").document(patient_id)
    patient_snap = patient_ref.get()
    if not patient_snap.exists:
        raise ValueError("Family member profile not found — add them under Family first")

    ref = _patient_integration_ref(patient_id)
    if ref is None:
        raise RuntimeError("Firestore unavailable — cannot save settings")

    existing = _load_doc(ref)
    cid = client_id.strip()
    if not cid:
        raise ValueError("client_id is required")

    secret_enc = existing.get("client_secret_enc")
    if client_secret is not None and client_secret.strip():
        secret_enc = encrypt_secret(client_secret.strip())
    if not secret_enc and not get_settings().google_client_secret:
        raise ValueError("client_secret is required on first save")

    uri = (redirect_uri or existing.get("redirect_uri") or _default_redirect_uri()).strip()
    en = existing.get("enabled", False) if enabled is None else bool(enabled)
    member_name = (patient_snap.to_dict() or {}).get("display_name") or patient_id

    payload = {
        "client_id": cid,
        "client_secret_enc": secret_enc,
        "redirect_uri": uri,
        "enabled": en,
        "member_name": member_name,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "updated_by": updated_by,
    }
    ref.set(payload, merge=True)

    # Keep a searchable hint on the patient profile (never the secret).
    patient_ref.set(
        {
            "google_health_configured": True,
            "google_health_enabled": en,
            "updated_at": payload["updated_at"],
        },
        merge=True,
    )
    return public_status(patient_id)


def clear_credentials(*, patient_id: str, updated_by: str) -> dict[str, Any]:
    if not patient_id.strip():
        raise ValueError("patient_id (family member) is required")
    ref = _patient_integration_ref(patient_id)
    if ref is None:
        raise RuntimeError("Firestore unavailable — cannot clear settings")
    ref.set(
        {
            "client_id": "",
            "client_secret_enc": "",
            "redirect_uri": _default_redirect_uri(),
            "enabled": False,
            "access_token_enc": "",
            "refresh_token_enc": "",
            "oauth_connected": False,
            "oauth_connected_at": None,
            "last_sync_at": None,
            "last_sync_status": None,
            "last_sync_error": None,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "updated_by": updated_by,
            "cleared": True,
        },
        merge=True,
    )
    db = get_db()
    if db is not None:
        db.collection("patients").document(patient_id).set(
            {
                "google_health_configured": False,
                "google_health_enabled": False,
                "google_health_oauth_connected": False,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
            merge=True,
        )
    return public_status(patient_id)
