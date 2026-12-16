"""Build ChatGPT analysis prompts from stored observations only — never invent values."""

from __future__ import annotations

from datetime import datetime, timezone
from statistics import mean
from typing import Any

from app.database.firestore import latest_measurements_by_metric, list_measurements

_METRICS = (
    "resting_heart_rate",
    "heart_rate",
    "hrv_rmssd",
    "sleep",
    "spo2",
    "steps",
)

_LABELS = {
    "resting_heart_rate": "Resting heart rate (bpm)",
    "heart_rate": "Heart rate samples (bpm)",
    "hrv_rmssd": "HRV RMSSD (ms)",
    "sleep": "Sleep (minutes asleep)",
    "spo2": "SpO₂ (%)",
    "steps": "Steps (daily total when available)",
}


def _fmt_num(metric: str, value: Any) -> str:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return str(value)
    if metric == "sleep":
        hours = int(num // 60)
        mins = int(num % 60)
        return f"{hours}h {mins:02d}m ({int(num)} min)"
    if num == int(num):
        return str(int(num))
    return f"{num:.1f}"


def _metric_block(metric: str, rows: list[dict[str, Any]]) -> list[str]:
    label = _LABELS.get(metric, metric)
    if not rows:
        return [f"- {label}: unavailable (no stored observations)"]
    nums: list[float] = []
    for row in rows:
        try:
            nums.append(float(row.get("value")))
        except (TypeError, ValueError):
            continue
    if not nums:
        return [f"- {label}: unavailable (unreadable values)"]
    latest = rows[0]
    lines = [
        f"- {label}:",
        f"  latest: {_fmt_num(metric, nums[0])} at {latest.get('timestamp') or 'unknown time'}",
        f"  samples in export window: {len(nums)}",
    ]
    if len(nums) > 1:
        lines.append(f"  range: {_fmt_num(metric, min(nums))} – {_fmt_num(metric, max(nums))}")
        lines.append(f"  average: {_fmt_num(metric, mean(nums))}")
    return lines


def build_chatgpt_analysis_prompt(
    patient_id: str,
    *,
    patient_label: str,
    days_hint: int = 7,
) -> dict[str, Any]:
    by_metric = latest_measurements_by_metric(patient_id, list(_METRICS), per_metric_limit=14)
    # Extra recent rows for heart/steps context without inventing.
    extras = {
        "heart_rate": list_measurements(patient_id, metric="heart_rate", limit=20),
        "steps": list_measurements(patient_id, metric="steps", limit=14),
        "sleep": list_measurements(patient_id, metric="sleep", limit=14),
    }
    for key, rows in extras.items():
        if rows:
            by_metric[key] = rows

    present = sum(1 for rows in by_metric.values() if rows)
    generated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()

    lines: list[str] = [
        "You are helping a caregiver review non-diagnostic wellness observations from a private family health tracker.",
        "Use ONLY the numbers below. If a metric says unavailable, say it is unavailable — do not invent or estimate values.",
        "This is not medical advice. Do not diagnose. Focus on trends, completeness, and plain-language observations.",
        "",
        f"Member: {patient_label}",
        f"Export generated (UTC): {generated_at}",
        f"Approx window: last ~{days_hint} days of stored samples (bounded export)",
        f"Metrics with data: {present}/{len(_METRICS)}",
        "",
        "Observation summary:",
    ]
    for metric in _METRICS:
        lines.extend(_metric_block(metric, by_metric.get(metric) or []))

    lines.extend(
        [
            "",
            "Please:",
            "1) Summarize what is present vs missing.",
            "2) Note any notable ranges or day-to-day swings using only the numbers above.",
            "3) Suggest practical wellness questions a caregiver might ask a clinician (not diagnoses).",
            "4) Keep the tone calm and clear.",
        ]
    )
    prompt = "\n".join(lines)
    return {
        "patient_id": patient_id,
        "patient_label": patient_label,
        "generated_at": generated_at,
        "metrics_with_data": present,
        "prompt": prompt,
        "chatgpt_url": "https://chatgpt.com/",
        "disclaimer": (
            "Opening ChatGPT sends nothing automatically. The prompt is copied locally; "
            "pasting it into ChatGPT sends observation text to OpenAI outside this app."
        ),
    }
