"""Patient-scoped repository helpers with authorization hooks."""

from __future__ import annotations

from typing import Any

from app.database.firestore import get_db, list_measurements
from app.security.firebase_auth import AuthenticatedUser
from app.security.permissions import assert_patient_access


def get_patient_measurements(
    user: AuthenticatedUser,
    patient_id: str,
    *,
    metric: str | None = None,
    limit: int = 200,
) -> list[dict[str, Any]]:
    assert_patient_access(user, patient_id)
    return list_measurements(patient_id, metric=metric, limit=limit)


def get_patient_profile(user: AuthenticatedUser, patient_id: str) -> dict[str, Any] | None:
    assert_patient_access(user, patient_id)
    db = get_db()
    if db is None:
        return {"id": patient_id, "status": "firestore_unavailable"}
    snap = db.collection("patients").document(patient_id).get()
    if not snap.exists:
        return None
    data = snap.to_dict() or {}
    data["id"] = snap.id
    return data
