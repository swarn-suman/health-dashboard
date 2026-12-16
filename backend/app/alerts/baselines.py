"""Reference baselines used to decide what is "not normal".

Defaults describe a generally healthy adult and the usual clinical cut-offs. They are
alerting thresholds for a family caregiver, not diagnostic criteria. A cardiologist's
targets saved on the Clinical page (resting HR limit, SpO2 floor) replace the matching
"attention" defaults, and some rules compare against the person's own recent history.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Any, Mapping


@dataclass(frozen=True)
class Thresholds:
    # Resting heart rate (daily value from the wearable), bpm.
    rhr_high_attention: float = 100.0
    rhr_high_urgent: float = 120.0
    rhr_low_attention: float = 45.0
    rhr_low_urgent: float = 40.0
    # Rise over the person's own recent median that is worth a heads-up, bpm.
    rhr_personal_rise: float = 10.0

    # Sustained heart rate over the last ~15 minutes (could be exercise: wording says so).
    hr_sustained_attention: float = 120.0
    hr_sustained_night_attention: float = 100.0
    hr_sustained_urgent_fraction_of_max: float = 0.85
    hr_sustained_urgent_floor: float = 130.0
    hr_low_attention: float = 45.0
    hr_low_urgent: float = 40.0
    hr_assumed_max_age: int = 60

    # Blood oxygen, %.
    spo2_attention: float = 94.0
    spo2_urgent: float = 90.0

    # Heart-rate variability: fall below own median.
    hrv_drop_fraction: float = 0.35

    # Sleep (longest session in the last night), minutes.
    sleep_short_minutes: float = 240.0

    # Blood pressure (manual entries), mmHg.
    bp_crisis_systolic: float = 180.0
    bp_crisis_diastolic: float = 120.0
    bp_high_systolic: float = 160.0
    bp_high_diastolic: float = 100.0
    bp_elevated_systolic: float = 140.0
    bp_elevated_diastolic: float = 90.0
    bp_low_systolic: float = 90.0
    bp_low_diastolic: float = 60.0
    bp_very_low_systolic: float = 80.0
    bp_very_low_diastolic: float = 50.0


HEALTHY_ADULT = Thresholds()

URGENT_SYMPTOM_PREFIXES = ("chest pain", "fainting")


def _num(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


def thresholds_for(targets: Mapping[str, Any] | None) -> Thresholds:
    """Apply doctor-set targets from the Clinical profile on top of the healthy-adult defaults."""
    th = HEALTHY_ADULT
    if not targets:
        return th
    rhr = _num(targets.get("resting_hr_max"))
    spo2 = _num(targets.get("spo2_min"))
    if rhr and 60 <= rhr <= 130:
        th = replace(th, rhr_high_attention=rhr, rhr_high_urgent=max(th.rhr_high_urgent, rhr + 15))
    if spo2 and 85 <= spo2 <= 99:
        th = replace(th, spo2_attention=spo2, spo2_urgent=min(th.spo2_urgent, spo2 - 3))
    return th


def estimated_max_hr(age: int | None, th: Thresholds = HEALTHY_ADULT) -> float:
    return 220.0 - float(age if age is not None else th.hr_assumed_max_age)
