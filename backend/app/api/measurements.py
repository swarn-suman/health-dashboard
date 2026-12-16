"""Patient measurement read APIs for dashboard / vitals UI."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from typing import Any

from fastapi import APIRouter, Depends, Query

from app.database.firestore import list_measurements
from app.database.tile_snapshot import format_tiles, read_tile_snapshot, update_tile_snapshot_from_docs
from app.security.firebase_auth import AuthenticatedUser, require_user
from app.security.permissions import assert_patient_access

router = APIRouter(prefix="/api/v1/patients/{patient_id}/measurements", tags=["measurements"])

_TILE_METRICS = (
    "resting_heart_rate",
    "heart_rate",
    "hrv_rmssd",
    "sleep",
    "spo2",
    "steps",
)


def _build_summary_fast(patient_id: str) -> dict[str, Any]:
    """Prefer denormalized tile_snapshot; fall back to one mixed query (no composite index)."""
    snapshot = read_tile_snapshot(patient_id)
    if snapshot and isinstance(snapshot.get("latest"), dict) and snapshot["latest"]:
        latest = snapshot["latest"]
        counts = {metric: 1 for metric in latest}
        return {
            "patient_id": patient_id,
            "total": int(snapshot.get("total_hint") or len(latest)),
            "counts": counts,
            "latest": latest,
            "tiles": format_tiles(latest),
            "source": "tile_snapshot",
        }

    # Fallback: one recent stream, pick first seen per metric (DESC timestamp order).
    rows = list_measurements(patient_id, limit=200)
    latest: dict[str, dict[str, Any]] = {}
    counts: dict[str, int] = defaultdict(int)
    for row in rows:
        metric = str(row.get("metric") or "")
        if not metric:
            continue
        counts[metric] += 1
        if metric in _TILE_METRICS and metric not in latest:
            latest[metric] = {
                "metric": metric,
                "value": row.get("value"),
                "unit": row.get("unit"),
                "timestamp": row.get("timestamp"),
                "source": row.get("source"),
            }

    if latest:
        # Seed snapshot so the next Home load is a single document read.
        try:
            update_tile_snapshot_from_docs(patient_id, list(latest.values()))
        except Exception:
            pass

    return {
        "patient_id": patient_id,
        "total": len(rows),
        "counts": dict(counts),
        "latest": latest,
        "tiles": format_tiles(latest),
        "source": "measurements_fallback",
    }


@router.get("")
async def get_measurements(
    patient_id: str,
    metric: str | None = Query(default=None, max_length=64),
    limit: int = Query(default=100, ge=1, le=500),
    user: AuthenticatedUser = Depends(require_user),
) -> dict[str, Any]:
    assert_patient_access(user, patient_id, role="viewer")
    rows = await asyncio.to_thread(list_measurements, patient_id, metric=metric, limit=limit)
    return {"patient_id": patient_id, "measurements": rows, "count": len(rows)}


@router.get("/summary")
async def get_measurement_summary(
    patient_id: str,
    user: AuthenticatedUser = Depends(require_user),
) -> dict[str, Any]:
    """Latest value per metric for Home tiles — fast path uses sync-written snapshot."""
    assert_patient_access(user, patient_id, role="viewer")
    return await asyncio.to_thread(_build_summary_fast, patient_id)
