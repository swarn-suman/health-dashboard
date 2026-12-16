"""Build observation series for charts. Never invent missing points."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from statistics import mean
from typing import Any

from app.database.firestore import list_measurements

_CHART_METRICS = (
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
        # Civil dates without timezone
        if "T" not in text and len(text) >= 10:
            text = text[:10] + "T00:00:00+00:00"
        dt = datetime.fromisoformat(text)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _day_key(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).date().isoformat()


def _to_float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _points_for_metric(rows: list[dict[str, Any]], *, metric: str, aggregate_daily: bool) -> list[dict[str, Any]]:
    if not rows:
        return []

    if not aggregate_daily:
        out: list[dict[str, Any]] = []
        for row in reversed(rows):  # chronological for charts
            ts = _parse_ts(row.get("timestamp"))
            val = _to_float(row.get("value"))
            if ts is None or val is None:
                continue
            out.append(
                {
                    "t": ts.isoformat(),
                    "day": _day_key(ts),
                    "v": val,
                    "unit": row.get("unit"),
                }
            )
        return out

    buckets: dict[str, list[float]] = defaultdict(list)
    units: dict[str, str | None] = {}
    for row in rows:
        ts = _parse_ts(row.get("timestamp"))
        val = _to_float(row.get("value"))
        if ts is None or val is None:
            continue
        key = _day_key(ts)
        buckets[key].append(val)
        if key not in units:
            units[key] = row.get("unit")

    points: list[dict[str, Any]] = []
    for day in sorted(buckets.keys()):
        values = buckets[day]
        if metric == "steps":
            # Prefer max daily total if multiple rollups exist; else sum of fragments.
            agg = max(values) if len(values) <= 3 else sum(values)
        elif metric == "sleep":
            agg = max(values)  # main overnight session
        else:
            agg = mean(values)
        points.append(
            {
                "t": f"{day}T00:00:00+00:00",
                "day": day,
                "v": round(agg, 2) if not float(agg).is_integer() else int(agg),
                "unit": units.get(day),
                "n": len(values),
            }
        )
    return points


def _stats(points: list[dict[str, Any]], metric: str) -> dict[str, Any] | None:
    if not points:
        return None
    vals = [float(p["v"]) for p in points]
    latest = points[-1]
    return {
        "metric": metric,
        "count": len(vals),
        "latest": latest["v"],
        "latest_at": latest["t"],
        "min": min(vals),
        "max": max(vals),
        "avg": round(mean(vals), 2),
    }


def build_analytics(patient_id: str, *, days: int = 14) -> dict[str, Any]:
    days = max(1, min(days, 90))
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)

    series: dict[str, list[dict[str, Any]]] = {}
    stats: dict[str, Any] = {}

    for metric in _CHART_METRICS:
        # Heart samples are dense — pull more then daily-average.
        limit = 400 if metric == "heart_rate" else 120
        rows = list_measurements(patient_id, metric=metric, limit=limit)
        filtered: list[dict[str, Any]] = []
        for row in rows:
            ts = _parse_ts(row.get("timestamp"))
            if ts is None or ts < cutoff:
                continue
            filtered.append(row)
        aggregate = metric in {"heart_rate", "hrv_rmssd", "spo2", "steps", "sleep", "resting_heart_rate"}
        points = _points_for_metric(filtered, metric=metric, aggregate_daily=aggregate)
        series[metric] = points
        st = _stats(points, metric)
        if st:
            stats[metric] = st

    return {
        "patient_id": patient_id,
        "days": days,
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "series": series,
        "stats": stats,
        "available": sorted(stats.keys()),
        "disclaimer": "Observations only. Missing metrics stay unavailable — values are never invented.",
    }
