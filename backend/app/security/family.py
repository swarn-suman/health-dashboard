"""Shared family / multi-patient helpers."""

from __future__ import annotations

import logging

from app.database.firestore import get_db

logger = logging.getLogger(__name__)

FAMILY_ID = "family-primary"
PRIMARY_PATIENT_ID = "primary"


def grant_owner_claim(uid: str, patient_id: str) -> None:
    from firebase_admin import auth

    record = auth.get_user(uid)
    claims = dict(record.custom_claims or {})
    patient_map = dict(claims.get("patients") or {})
    patient_map[patient_id] = "owner"
    claims["patients"] = patient_map
    claims["admin"] = True
    auth.set_custom_user_claims(uid, claims)


def revoke_patient_claim(uid: str, patient_id: str) -> None:
    from firebase_admin import auth

    record = auth.get_user(uid)
    claims = dict(record.custom_claims or {})
    patient_map = dict(claims.get("patients") or {})
    if patient_id not in patient_map:
        return
    patient_map.pop(patient_id, None)
    if patient_map:
        claims["patients"] = patient_map
    else:
        claims.pop("patients", None)
    auth.set_custom_user_claims(uid, claims or None)


def grant_role_on_all_family_patients(uid: str, role: str, family_id: str = FAMILY_ID) -> None:
    """Give caregiver/viewer access to every patient in the family."""
    from firebase_admin import auth

    db = get_db()
    ids: list[str] = []
    if db is not None:
        try:
            ids = [doc.id for doc in db.collection("patients").where("family_id", "==", family_id).stream()]
        except Exception:
            logger.exception("list_family_patients_failed")
    if not ids:
        ids = [PRIMARY_PATIENT_ID]

    record = auth.get_user(uid)
    claims = dict(record.custom_claims or {})
    patient_map = dict(claims.get("patients") or {})
    for pid in ids:
        if patient_map.get(pid) == "owner":
            continue
        patient_map[pid] = role
    claims["patients"] = patient_map
    auth.set_custom_user_claims(uid, claims)
