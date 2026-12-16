"""Persist OAuth pending state and user tokens on patient integrations."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any

from app.database.firestore import get_db
from app.integrations.google_health.credentials import _patient_integration_ref, public_status
from app.integrations.google_health.oauth import decrypt_token, encrypt_token, refresh_access_token, token_expiry_iso

logger = logging.getLogger(__name__)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def save_pending_oauth(
    *,
    patient_id: str,
    state: str,
    code_verifier: str,
    redirect_uri: str,
    requested_by: str,
) -> None:
    db = get_db()
    if db is None:
        raise RuntimeError("Firestore unavailable")
    db.collection("app_config").document("google_health_oauth_pending").collection("states").document(state).set(
        {
            "patient_id": patient_id,
            "code_verifier_enc": encrypt_token(code_verifier),
            "redirect_uri": redirect_uri,
            "requested_by": requested_by,
            "created_at": _now(),
        }
    )


def consume_pending_oauth(state: str) -> dict[str, Any] | None:
    db = get_db()
    if db is None:
        return None
    ref = db.collection("app_config").document("google_health_oauth_pending").collection("states").document(state)
    snap = ref.get()
    if not snap.exists:
        return None
    data = snap.to_dict() or {}
    ref.delete()
    try:
        data["code_verifier"] = decrypt_token(data.pop("code_verifier_enc"))
    except Exception:
        return None
    return data


def save_user_tokens(
    *,
    patient_id: str,
    access_token: str,
    refresh_token: str | None,
    expires_in: int | None,
    scope: str | None,
    identity: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ref = _patient_integration_ref(patient_id)
    if ref is None:
        raise RuntimeError("Firestore unavailable")
    snap = ref.get()
    existing = (snap.to_dict() or {}) if snap.exists else {}
    refresh = refresh_token or (
        decrypt_token(existing["refresh_token_enc"]) if existing.get("refresh_token_enc") else None
    )
    if not refresh:
        raise RuntimeError("No refresh token returned — revoke prior Google consent and reconnect with prompt=consent")

    payload: dict[str, Any] = {
        "access_token_enc": encrypt_token(access_token),
        "refresh_token_enc": encrypt_token(refresh),
        "token_expires_at": token_expiry_iso(expires_in),
        "oauth_scope": scope,
        "oauth_connected": True,
        "oauth_connected_at": _now(),
        "updated_at": _now(),
    }
    if identity:
        payload["health_user_id"] = identity.get("healthUserId") or identity.get("health_user_id")
        payload["legacy_user_id"] = identity.get("legacyUserId") or identity.get("legacy_user_id")
        payload["account_linked"] = identity.get("accountStatus") != "ACCOUNT_NOT_LINKED"
        payload["identity_raw_keys"] = sorted(identity.keys())
    ref.set(payload, merge=True)

    db = get_db()
    if db is not None:
        db.collection("patients").document(patient_id).set(
            {
                "google_health_oauth_connected": True,
                "google_health_enabled": bool(existing.get("enabled", True)),
                "updated_at": _now(),
            },
            merge=True,
        )
    return public_connection_status(patient_id)


def public_connection_status(patient_id: str) -> dict[str, Any]:
    return public_status(patient_id)


async def get_valid_access_token(patient_id: str) -> str:
    ref = _patient_integration_ref(patient_id)
    if ref is None:
        raise RuntimeError("Firestore unavailable")
    snap = await asyncio.to_thread(ref.get)
    if not snap.exists:
        raise RuntimeError("Google Health is not connected for this member")
    stored = snap.to_dict() or {}
    if not stored.get("refresh_token_enc"):
        raise RuntimeError("Google Health is not connected for this member — Connect Google first")

    access_enc = stored.get("access_token_enc")
    expires_at = stored.get("token_expires_at")
    if access_enc and expires_at:
        try:
            exp = datetime.fromisoformat(str(expires_at).replace("Z", "+00:00"))
            if exp > datetime.now(timezone.utc):
                return decrypt_token(access_enc)
        except Exception:
            pass

    refresh = decrypt_token(stored["refresh_token_enc"])
    token = await refresh_access_token(patient_id=patient_id, refresh_token=refresh)
    access = token.get("access_token")
    if not access:
        raise RuntimeError("Token refresh did not return an access token")
    update: dict[str, Any] = {
        "access_token_enc": encrypt_token(access),
        "token_expires_at": token_expiry_iso(token.get("expires_in")),
        "updated_at": _now(),
    }
    if token.get("refresh_token"):
        update["refresh_token_enc"] = encrypt_token(token["refresh_token"])
    await asyncio.to_thread(ref.set, update, merge=True)
    return access


def record_sync_result(
    patient_id: str,
    *,
    status: str,
    counts: dict[str, int] | None = None,
    error: str | None = None,
) -> None:
    ref = _patient_integration_ref(patient_id)
    if ref is None:
        return
    payload: dict[str, Any] = {
        "last_sync_at": _now(),
        "last_sync_status": status,
        "last_sync_error": error,
        "last_sync_counts": counts or {},
        "updated_at": _now(),
    }
    ref.set(payload, merge=True)
    # Public, secret-free mirror so the browser can read sync status straight from Firestore
    # (the integrations subcollection is not client-readable).
    db = get_db()
    if db is not None:
        db.collection("patients").document(patient_id).set(
            {
                "sync_status": {
                    "last_sync_at": payload["last_sync_at"],
                    "last_sync_status": status,
                    "last_sync_error": error,
                    "last_sync_counts": counts or {},
                }
            },
            merge=True,
        )
