"""Denormalized Home tile values — avoid heavy measurement queries on every page load."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.database.firestore import get_db

_TILE_METRICS = (
    "resting_heart_rate",
    "heart_rate",
    "hrv_rmssd",
    "sleep",
    "spo2",
    "steps",
)


def _parse_ts(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    text = str(value).strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        if "T" not in text and len(text) >= 10:
            text = text[:10] + "T00:00:00+00:00"
        dt = datetime.fromisoformat(text)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def update_tile_snapshot_from_docs(patient_id: str, docs: list[dict[str, Any]]) -> dict[str, Any]:
    """Merge newest values from this sync batch into patients/{id}.tile_snapshot."""
    db = get_db()
    if db is None:
        return {}

    ref = db.collection("patients").document(patient_id)
    snap = ref.get()
    existing = ((snap.to_dict() or {}).get("tile_snapshot") or {}) if snap.exists else {}
    latest: dict[str, dict[str, Any]] = dict(existing.get("latest") or {})

    for doc in docs:
        metric = str(doc.get("metric") or "")
        if metric not in _TILE_METRICS:
            continue
        ts = _parse_ts(doc.get("timestamp"))
        if ts is None or doc.get("value") is None:
            continue
        prev = latest.get(metric)
        prev_ts = _parse_ts(prev.get("timestamp")) if isinstance(prev, dict) else None
        if prev_ts is not None and ts <= prev_ts:
            continue
        latest[metric] = {
            "metric": metric,
            "value": doc.get("value"),
            "unit": doc.get("unit"),
            "timestamp": doc.get("timestamp"),
            "source": doc.get("source"),
        }

    payload = {
        "latest": latest,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "total_hint": int(existing.get("total_hint") or 0) + len(docs),
    }
    ref.set({"tile_snapshot": payload, "updated_at": payload["updated_at"]}, merge=True)
    return payload


def read_tile_snapshot(patient_id: str) -> dict[str, Any] | None:
    db = get_db()
    if db is None:
        return None
    snap = db.collection("patients").document(patient_id).get()
    if not snap.exists:
        return None
    data = (snap.to_dict() or {}).get("tile_snapshot")
    return data if isinstance(data, dict) else None


def format_tiles(latest: dict[str, dict[str, Any]]) -> dict[str, str | None]:
    def _fmt(metric: str, suffix: str = "") -> str | None:
        item = latest.get(metric)
        if not item or item.get("value") is None:
            return None
        value = item["value"]
        unit = item.get("unit") or suffix
        try:
            num = float(value)
            if metric == "sleep":
                hours = int(num // 60)
                mins = int(num % 60)
                return f"{hours}h {mins:02d}m"
            text = f"{num:.0f}" if num == int(num) else f"{num:.1f}"
        except Exception:
            text = str(value)
        return f"{text}{(' ' + unit) if unit else ''}".strip()

    return {
        "heart": _fmt("resting_heart_rate", "bpm") or _fmt("heart_rate", "bpm"),
        "hrv": _fmt("hrv_rmssd", "ms"),
        "sleep": _fmt("sleep", "min"),
        "spo2": _fmt("spo2", "%"),
        "steps": _fmt("steps", "steps"),
    }
