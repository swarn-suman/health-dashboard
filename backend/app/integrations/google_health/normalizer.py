"""Normalize Google Health / CSV rows into measurement documents."""

from __future__ import annotations

from typing import Any


def normalize_measurement(raw: dict[str, Any], *, source: str) -> dict[str, Any] | None:
    metric = raw.get("metric")
    value = raw.get("value")
    timestamp = raw.get("timestamp")
    if metric is None or value is None or timestamp is None:
        return None
    # Distinguish missing vs zero upstream; never coerce null to 0.
    return {
        "source": source,
        "metric": str(metric),
        "value": value,
        "unit": raw.get("unit"),
        "timestamp": timestamp,
        "timezone": raw.get("timezone", "Asia/Kolkata"),
        "device": raw.get("device"),
        "data_quality": raw.get("data_quality", "unknown"),
        "original_source_id": raw.get("original_source_id"),
    }
