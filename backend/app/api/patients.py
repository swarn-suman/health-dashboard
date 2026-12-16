"""Family patient profiles — each member can have their own health data scope."""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from app.database.firestore import get_db
from app.security.authorization import is_family_owner, require_owner
from app.security.family import FAMILY_ID, PRIMARY_PATIENT_ID, grant_owner_claim, revoke_patient_claim
from app.security.firebase_auth import AuthenticatedUser, require_user
from app.security.permissions import assert_patient_access

router = APIRouter(prefix="/api/v1/patients", tags=["patients"])

_SLUG_RE = re.compile(r"[^a-z0-9]+")
_PATIENT_SUBCOLLECTIONS = (
    "integrations",
    "measurements",
    "daily_summaries",
    "sleep_sessions",
    "activity",
    "observations",
    "reports",
    "symptoms",
    "doctor_shares",
)


class PatientCreate(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)
    relationship: str = Field(default="family", max_length=40)
    timezone: str = Field(default="Asia/Kolkata", max_length=64)
    google_health_email: str | None = Field(default=None, max_length=320)
    notes: str | None = Field(default=None, max_length=500)


class PatientUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=80)
    relationship: str | None = Field(default=None, max_length=40)
    timezone: str | None = Field(default=None, max_length=64)
    google_health_email: str | None = Field(default=None, max_length=320)
    notes: str | None = Field(default=None, max_length=500)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _slug(name: str) -> str:
    base = _SLUG_RE.sub("-", name.strip().lower()).strip("-") or "member"
    return f"{base[:40]}-{uuid.uuid4().hex[:6]}"


def _patient_ids_for_user(user: AuthenticatedUser) -> list[str]:
    patients = user.claims.get("patients")
    if isinstance(patients, dict):
        return sorted(patients.keys())
    return []


def serialize_patient(doc_id: str, data: dict) -> dict:
    return {
        "id": doc_id,
        "display_name": data.get("display_name") or doc_id,
        "relationship": data.get("relationship") or "family",
        "timezone": data.get("timezone") or "Asia/Kolkata",
        "google_health_email": data.get("google_health_email"),
        "notes": data.get("notes"),
        "family_id": data.get("family_id") or FAMILY_ID,
        "created_at": data.get("created_at"),
        "updated_at": data.get("updated_at"),
        "measurement_count_hint": data.get("measurement_count_hint", 0),
        "google_health_configured": bool(data.get("google_health_configured")),
        "google_health_enabled": bool(data.get("google_health_enabled")),
    }


@router.get("")
def list_patients(user: AuthenticatedUser = Depends(require_user)) -> dict:
    db = get_db()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Firestore unavailable")

    claim_ids = set(_patient_ids_for_user(user))
    results: list[dict] = []

    if is_family_owner(user):
        for doc in db.collection("patients").where("family_id", "==", FAMILY_ID).stream():
            results.append(serialize_patient(doc.id, doc.to_dict() or {}))
    else:
        for pid in claim_ids:
            snap = db.collection("patients").document(pid).get()
            if snap.exists:
                results.append(serialize_patient(snap.id, snap.to_dict() or {}))

    results.sort(key=lambda p: (p.get("display_name") or "").lower())
    return {
        "patients": results,
        "selected_hint": results[0]["id"] if results else None,
        "needs_token_refresh": False,
    }


@router.post("")
def create_patient(
    body: PatientCreate,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    db = get_db()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Firestore unavailable")

    patient_id = _slug(body.display_name)
    email = (body.google_health_email or "").strip().lower() or None
    now = _now()
    payload = {
        "display_name": body.display_name.strip(),
        "relationship": body.relationship.strip() or "family",
        "timezone": body.timezone.strip() or "Asia/Kolkata",
        "google_health_email": email,
        "notes": (body.notes or "").strip() or None,
        "family_id": FAMILY_ID,
        "created_by": user.uid,
        "created_at": now,
        "updated_at": now,
    }
    db.collection("patients").document(patient_id).set(payload)

    try:
        grant_owner_claim(user.uid, patient_id)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Patient created but claims failed: {type(exc).__name__}",
        ) from exc

    return {
        "patient": serialize_patient(patient_id, payload),
        "needs_token_refresh": True,
        "message": "Family member added. Refresh your session, then connect Google Health for their data.",
    }


@router.get("/{patient_id}")
def get_patient(
    patient_id: str,
    user: AuthenticatedUser = Depends(require_user),
) -> dict:
    assert_patient_access(user, patient_id, role="viewer")
    db = get_db()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Firestore unavailable")
    snap = db.collection("patients").document(patient_id).get()
    if not snap.exists:
        # Owners can still see claim-only primary before profile exists.
        if is_family_owner(user) or patient_id in _patient_ids_for_user(user):
            return {
                "patient": serialize_patient(
                    patient_id,
                    {"display_name": patient_id.title(), "family_id": FAMILY_ID},
                )
            }
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Patient not found")
    return {"patient": serialize_patient(snap.id, snap.to_dict() or {})}


@router.patch("/{patient_id}")
def update_patient(
    patient_id: str,
    body: PatientUpdate,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    db = get_db()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Firestore unavailable")
    ref = db.collection("patients").document(patient_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Patient not found")
    updates = {k: v for k, v in body.model_dump().items() if v is not None}
    if "google_health_email" in updates and updates["google_health_email"]:
        updates["google_health_email"] = str(updates["google_health_email"]).strip().lower()
    if "display_name" in updates:
        updates["display_name"] = str(updates["display_name"]).strip()
    updates["updated_at"] = _now()
    ref.set(updates, merge=True)
    data = {**(snap.to_dict() or {}), **updates}
    return {"patient": serialize_patient(patient_id, data)}


def _delete_collection(coll, *, batch_size: int = 50) -> int:
    deleted = 0
    while True:
        docs = list(coll.limit(batch_size).stream())
        if not docs:
            break
        for doc in docs:
            doc.reference.delete()
            deleted += 1
    return deleted


@router.delete("/{patient_id}")
def delete_patient(
    patient_id: str,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    """Delete a family health profile and its nested data (owner only)."""
    db = get_db()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Firestore unavailable")

    family_docs = list(db.collection("patients").where("family_id", "==", FAMILY_ID).stream())
    family_ids = {doc.id for doc in family_docs}
    if patient_id not in family_ids and not db.collection("patients").document(patient_id).get().exists:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Family member not found")

    remaining = len(family_ids) if family_ids else 1
    if remaining <= 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot delete the last family health profile",
        )
    if patient_id == PRIMARY_PATIENT_ID:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot delete the primary family profile. Rename it instead, or delete other members.",
        )

    ref = db.collection("patients").document(patient_id)
    snap = ref.get()
    display_name = (snap.to_dict() or {}).get("display_name") if snap.exists else patient_id

    sub_deleted = 0
    for name in _PATIENT_SUBCOLLECTIONS:
        sub_deleted += _delete_collection(ref.collection(name))
    if snap.exists:
        ref.delete()

    # Strip claims from the owner and known Firestore users.
    try:
        revoke_patient_claim(user.uid, patient_id)
    except Exception:
        pass
    try:
        for user_doc in db.collection("users").stream():
            uid = user_doc.id
            if uid == user.uid:
                continue
            try:
                revoke_patient_claim(uid, patient_id)
            except Exception:
                continue
    except Exception:
        pass

    return {
        "deleted": patient_id,
        "display_name": display_name,
        "subcollections_cleared": sub_deleted,
        "needs_token_refresh": True,
        "message": f"Removed {display_name}. Refresh your session if the member still appears.",
    }
