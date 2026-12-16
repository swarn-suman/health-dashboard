"""Patient-level authorization. Admin SDK bypasses Firestore rules — enforce here."""

from __future__ import annotations

from fastapi import HTTPException, status

from app.security.firebase_auth import AuthenticatedUser

_ROLE_RANK = {"viewer": 1, "caregiver": 2, "owner": 3}


def assert_patient_access(user: AuthenticatedUser, patient_id: str, *, role: str = "caregiver") -> None:
    """Deny unless the authenticated user is authorized for the patient.

    Patient identifiers supplied by clients are never trusted without this check.
    """
    if user.claims.get("admin") is True:
        return
    allowed = user.claims.get("patients") or {}
    # Custom claims shape: {"patients": {"<patientId>": "owner"|"caregiver"|"viewer"}}
    if isinstance(allowed, dict):
        have = allowed.get(patient_id)
        if have and _ROLE_RANK.get(str(have), 0) >= _ROLE_RANK.get(role, 0):
            return
    # Fallback claim list used during early setup
    patient_ids = user.claims.get("patient_ids") or []
    if isinstance(patient_ids, list) and patient_id in patient_ids:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Not authorized for this patient",
    )
