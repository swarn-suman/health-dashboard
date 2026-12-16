"""Build deterministic observation summaries for PDF reports. Never invent values."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from statistics import mean
from typing import Any
from zoneinfo import ZoneInfo

from app.config import get_settings
from app.database.firestore import list_measurements

ReportType = str  # daily | weekly | monthly

_METRIC_LABELS = {
    "resting_heart_rate": "Resting heart rate",
    "heart_rate": "Heart rate",
    "hrv_rmssd": "HRV (RMSSD)",
    "sleep": "Sleep",
    "spo2": "SpO₂",
    "steps": "Steps",
}

def _tz() -> ZoneInfo:
    try:
        return ZoneInfo(get_settings().timezone or "Asia/Kolkata")
    except Exception:
        return ZoneInfo("Asia/Kolkata")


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
        dt = datetime.fromisoformat(text)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def period_window(report_type: ReportType, *, as_of: date | None = None) -> tuple[datetime, datetime, str, str]:
    """Return UTC start/end (end exclusive), period key, and human label."""
    tz = _tz()
    today = as_of or datetime.now(tz).date()
    if report_type == "daily":
        start_local = datetime(today.year, today.month, today.day, tzinfo=tz)
        end_local = start_local + timedelta(days=1)
        key = today.isoformat()
        label = today.isoformat()
    elif report_type == "monthly":
        start_local = datetime(today.year, today.month, 1, tzinfo=tz)
        if today.month == 12:
            end_local = datetime(today.year + 1, 1, 1, tzinfo=tz)
        else:
            end_local = datetime(today.year, today.month + 1, 1, tzinfo=tz)
        key = f"{today.year:04d}-{today.month:02d}"
        label = start_local.strftime("%B %Y")
    else:
        # ISO week (Mon–Sun) in reporting timezone
        weekday = today.weekday()  # Mon=0
        week_start = today - timedelta(days=weekday)
        start_local = datetime(week_start.year, week_start.month, week_start.day, tzinfo=tz)
        end_local = start_local + timedelta(days=7)
        iso = week_start.isocalendar()
        key = f"{iso.year:04d}-W{iso.week:02d}"
        label = f"Week of {week_start.isoformat()} (ISO {key})"
        report_type = "weekly"

    return start_local.astimezone(timezone.utc), end_local.astimezone(timezone.utc), key, label


def _fmt_value(metric: str, value: float, unit: str | None) -> str:
    if metric == "sleep":
        hours = int(value // 60)
        mins = int(value % 60)
        return f"{hours}h {mins:02d}m"
    text = f"{value:.0f}" if float(value).is_integer() else f"{value:.1f}"
    return f"{text}{(' ' + unit) if unit else ''}".strip()


def _summarize_metric(metric: str, rows: list[dict[str, Any]]) -> list[str]:
    label = _METRIC_LABELS.get(metric, metric)
    nums: list[float] = []
    unit: str | None = None
    for row in rows:
        try:
            nums.append(float(row.get("value")))
        except (TypeError, ValueError):
            continue
        if unit is None and row.get("unit"):
            unit = str(row.get("unit"))
    if not nums:
        return [f"{label}: no observations in period"]

    lines = [f"{label}: {len(nums)} observation(s)"]
    if metric == "sleep":
        lines.append(f"  Latest: {_fmt_value(metric, nums[0], unit)}")
        if len(nums) > 1:
            lines.append(f"  Average duration: {_fmt_value(metric, mean(nums), unit)}")
    elif metric == "steps":
        lines.append(f"  Latest: {_fmt_value(metric, nums[0], unit or 'steps')}")
        lines.append(f"  Period total (sum of samples): {_fmt_value(metric, sum(nums), unit or 'steps')}")
    else:
        lines.append(f"  Latest: {_fmt_value(metric, nums[0], unit)}")
        lines.append(
            f"  Range: {_fmt_value(metric, min(nums), unit)} – {_fmt_value(metric, max(nums), unit)}"
        )
        if len(nums) > 1:
            lines.append(f"  Average: {_fmt_value(metric, mean(nums), unit)}")
    return lines


def build_report_lines(
    patient_id: str,
    *,
    report_type: ReportType,
    patient_label: str,
    as_of: date | None = None,
) -> dict[str, Any]:
    report_type = (report_type or "weekly").strip().lower()
    if report_type not in {"daily", "weekly", "monthly"}:
        raise ValueError("report_type must be daily, weekly, or monthly")

    start, end, period_key, period_label = period_window(report_type, as_of=as_of)
    # Bound query size for e2-micro; filter to window in process.
    raw = list_measurements(patient_id, limit=500)
    in_window: list[dict[str, Any]] = []
    by_metric: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in raw:
        ts = _parse_ts(row.get("timestamp"))
        if ts is None or ts < start or ts >= end:
            continue
        in_window.append(row)
        metric = str(row.get("metric") or "")
        if metric:
            by_metric[metric].append(row)

    lines: list[str] = [
        f"Member: {patient_label}",
        f"Report type: {report_type}",
        f"Observations in period: {len(in_window)}",
        "Missing metrics stay unavailable — values are never invented.",
        "",
    ]

    # Prefer resting HR when present; otherwise fall back to heart_rate samples.
    heart_metric = "resting_heart_rate" if by_metric.get("resting_heart_rate") else "heart_rate"
    ordered = [heart_metric, "hrv_rmssd", "sleep", "spo2", "steps"]
    seen: set[str] = set()
    any_data = False
    for metric in ordered:
        if metric in seen:
            continue
        seen.add(metric)
        rows = by_metric.get(metric) or []
        if not rows:
            continue
        any_data = True
        lines.extend(_summarize_metric(metric, rows))
        lines.append("")

    if not any_data:
        lines.append("No stored measurements in this period. Sync Google Health, then generate again.")
        lines.append("")

    lines.append("Non-diagnostic wellness observations only. Not medical advice.")
    return {
        "report_type": report_type,
        "period_key": period_key,
        "period_label": period_label,
        "window_start": start.isoformat(),
        "window_end": end.isoformat(),
        "observation_count": len(in_window),
        "lines": lines,
        "title": f"Family Health — {report_type.capitalize()} report",
    }
