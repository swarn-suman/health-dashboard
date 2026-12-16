"""Firestore client wrapper. Memory-efficient, page-bounded queries."""

from __future__ import annotations

import logging
from typing import Any

from app.config import get_settings

logger = logging.getLogger(__name__)
_db = None


def get_db():
    global _db
    if _db is not None:
        return _db
    settings = get_settings()
    if not settings.firebase_project_id:
        return None
    try:
        # Prefer Admin SDK client (same Certificate as auth) when initialized.
        import firebase_admin
        from firebase_admin import firestore as admin_firestore

        if firebase_admin._apps:
            _db = admin_firestore.client()
            return _db
    except Exception:
        logger.exception("Firebase Admin Firestore client init failed")

    try:
        from google.cloud import firestore

        _db = firestore.Client(project=settings.firebase_project_id)
        return _db
    except Exception:
        logger.exception("Firestore client init failed")
        return None


def list_measurements(
    patient_id: str,
    *,
    metric: str | None = None,
    limit: int = 200,
) -> list[dict[str, Any]]:
    """Bounded query — never pull unbounded collections into memory."""
    db = get_db()
    if db is None:
        return []
    limit = max(1, min(limit, 500))
    query = db.collection("patients").document(patient_id).collection("measurements")
    if metric:
        query = query.where("metric", "==", metric)
    query = query.order_by("timestamp", direction="DESCENDING").limit(limit)
    return [doc.to_dict() | {"id": doc.id} for doc in query.stream()]


def latest_measurements_by_metric(
    patient_id: str,
    metrics: list[str],
    *,
    per_metric_limit: int = 5,
) -> dict[str, list[dict[str, Any]]]:
    """Fetch recent rows per metric so sparse types (sleep) are not drowned by heart samples."""
    out: dict[str, list[dict[str, Any]]] = {}
    for metric in metrics:
        out[metric] = list_measurements(patient_id, metric=metric, limit=per_metric_limit)
    return out
