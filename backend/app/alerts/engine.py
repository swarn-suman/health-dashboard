"""Pure rule engine: measurements in, findings out. No I/O, so it is easy to test."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from statistics import median
from typing import Literal
from zoneinfo import ZoneInfo

from app.alerts.baselines import (
    URGENT_SYMPTOM_PREFIXES,
    Thresholds,
    estimated_max_hr,
)

Level = Literal["attention", "urgent"]
Group = Literal["live", "daily", "events"]

LEVEL_RANK: dict[str, int] = {"attention": 1, "urgent": 2}

LIVE_HOLD_MINUTES = 45
DAILY_HOLD_MINUTES = 26 * 60


@dataclass(frozen=True)
class Finding:
    key: str
    level: Level
    group: Group
    metric: str
    title: str
    detail: str
    observed_at: datetime
    hold_minutes: int = LIVE_HOLD_MINUTES
    one_shot: bool = False


@dataclass(frozen=True)
class BpReading:
    event_id: str
    at: datetime
    systolic: float
    diastolic: float
    pulse: float | None = None


@dataclass(frozen=True)
class SymptomEvent:
    event_id: str
    at: datetime
    symptom: str
    severity: int | None
    duration_min: float | None = None
    note: str | None = None


@dataclass
class EvalInputs:
    now: datetime
    tz: ZoneInfo
    age: int | None = None
    live_hr: list[tuple[datetime, float]] | None = None
    rhr: list[tuple[str, float]] = field(default_factory=list)
    hrv: list[tuple[str, float]] = field(default_factory=list)
    spo2: list[tuple[datetime, float]] = field(default_factory=list)
    sleep: list[tuple[datetime, float]] = field(default_factory=list)
    bp_new: list[BpReading] = field(default_factory=list)
    bp_history: list[BpReading] = field(default_factory=list)
    symptoms_new: list[SymptomEvent] = field(default_factory=list)


def _local(dt: datetime, tz: ZoneInfo) -> datetime:
    return dt.astimezone(tz)


def _clock(dt: datetime, tz: ZoneInfo) -> str:
    return _local(dt, tz).strftime("%d %b, %H:%M")


def _is_night(now: datetime, tz: ZoneInfo) -> bool:
    hour = _local(now, tz).hour
    return hour < 6 or hour >= 22


def _fmt(value: float) -> str:
    return f"{value:.0f}" if abs(value - round(value)) < 0.05 else f"{value:.1f}"


def evaluate_live_hr(inp: EvalInputs, th: Thresholds) -> list[Finding]:
    if not inp.live_hr:
        return []
    window_start = inp.now - timedelta(minutes=15)
    samples = sorted((t, v) for t, v in inp.live_hr if t >= window_start and t <= inp.now + timedelta(minutes=2) and 25 <= v <= 250)
    if len(samples) < 5:
        return []
    if inp.now - samples[-1][0] > timedelta(minutes=20):
        return []
    if samples[-1][0] - samples[0][0] < timedelta(minutes=8):
        return []

    med = median(v for _, v in samples)
    night = _is_night(inp.now, inp.tz)
    urgent_hi = max(th.hr_sustained_urgent_floor, th.hr_sustained_urgent_fraction_of_max * estimated_max_hr(inp.age, th))
    attention_hi = th.hr_sustained_night_attention if night else th.hr_sustained_attention
    observed = samples[-1][0]
    out: list[Finding] = []

    if med >= urgent_hi:
        out.append(
            Finding(
                key="hr_high",
                level="urgent",
                group="live",
                metric="heart_rate",
                title="Heart rate very high for 15 minutes",
                detail=(
                    f"Typical heart rate over the last 15 minutes was about {_fmt(med)} bpm "
                    f"(urgent limit {_fmt(urgent_hi)}). This can be hard exercise, but check on her now."
                ),
                observed_at=observed,
            )
        )
    elif med >= attention_hi:
        context = "while she is probably asleep" if night else "which can be normal during activity"
        out.append(
            Finding(
                key="hr_high",
                level="attention",
                group="live",
                metric="heart_rate",
                title="Heart rate raised for 15 minutes",
                detail=(
                    f"Typical heart rate over the last 15 minutes was about {_fmt(med)} bpm "
                    f"(limit {_fmt(attention_hi)}), {context}."
                ),
                observed_at=observed,
            )
        )

    if med <= th.hr_low_urgent:
        out.append(
            Finding(
                key="hr_low",
                level="urgent",
                group="live",
                metric="heart_rate",
                title="Heart rate very low",
                detail=f"Typical heart rate over the last 15 minutes was about {_fmt(med)} bpm (urgent limit {_fmt(th.hr_low_urgent)}).",
                observed_at=observed,
            )
        )
    elif med <= th.hr_low_attention and not night:
        out.append(
            Finding(
                key="hr_low",
                level="attention",
                group="live",
                metric="heart_rate",
                title="Heart rate low while awake",
                detail=f"Typical heart rate over the last 15 minutes was about {_fmt(med)} bpm (limit {_fmt(th.hr_low_attention)}).",
                observed_at=observed,
            )
        )
    return out


def _day_to_dt(day: str, tz: ZoneInfo) -> datetime:
    return datetime.fromisoformat(day[:10]).replace(tzinfo=tz, hour=12)


def evaluate_daily(inp: EvalInputs, th: Thresholds) -> list[Finding]:
    out: list[Finding] = []
    today = _local(inp.now, inp.tz).date()

    def fresh(day: str, max_age_days: int = 3) -> bool:
        try:
            return (today - datetime.fromisoformat(day[:10]).date()).days <= max_age_days
        except ValueError:
            return False

    if inp.rhr and fresh(inp.rhr[0][0]):
        day, latest = inp.rhr[0]
        observed = _day_to_dt(day, inp.tz)
        history = [v for _, v in inp.rhr[1:15]]
        base = median(history) if len(history) >= 5 else None
        base_note = f" Her usual (last 2 weeks) is about {_fmt(base)} bpm." if base is not None else ""
        if latest >= th.rhr_high_urgent:
            out.append(Finding("rhr_high", "urgent", "daily", "resting_heart_rate", "Resting heart rate very high",
                               f"Resting heart rate for {day[:10]} was {_fmt(latest)} bpm (urgent limit {_fmt(th.rhr_high_urgent)}).{base_note}",
                               observed, DAILY_HOLD_MINUTES))
        elif latest >= th.rhr_high_attention:
            out.append(Finding("rhr_high", "attention", "daily", "resting_heart_rate", "Resting heart rate above limit",
                               f"Resting heart rate for {day[:10]} was {_fmt(latest)} bpm (limit {_fmt(th.rhr_high_attention)}).{base_note}",
                               observed, DAILY_HOLD_MINUTES))
        elif base is not None and latest - base >= th.rhr_personal_rise:
            out.append(Finding("rhr_rise", "attention", "daily", "resting_heart_rate", "Resting heart rate well above her usual",
                               f"Resting heart rate for {day[:10]} was {_fmt(latest)} bpm, {_fmt(latest - base)} bpm above her usual {_fmt(base)} bpm.",
                               observed, DAILY_HOLD_MINUTES))
        if latest <= th.rhr_low_urgent:
            out.append(Finding("rhr_low", "urgent", "daily", "resting_heart_rate", "Resting heart rate very low",
                               f"Resting heart rate for {day[:10]} was {_fmt(latest)} bpm (urgent limit {_fmt(th.rhr_low_urgent)}).{base_note}",
                               observed, DAILY_HOLD_MINUTES))
        elif latest <= th.rhr_low_attention:
            out.append(Finding("rhr_low", "attention", "daily", "resting_heart_rate", "Resting heart rate low",
                               f"Resting heart rate for {day[:10]} was {_fmt(latest)} bpm (limit {_fmt(th.rhr_low_attention)}).{base_note}",
                               observed, DAILY_HOLD_MINUTES))

    if inp.hrv and fresh(inp.hrv[0][0]):
        day, latest = inp.hrv[0]
        history = [v for _, v in inp.hrv[1:15]]
        if len(history) >= 5:
            base = median(history)
            if base > 0 and latest <= base * (1 - th.hrv_drop_fraction):
                out.append(Finding("hrv_drop", "attention", "daily", "hrv_rmssd", "Heart rate variability well below her usual",
                                   f"HRV for {day[:10]} was {_fmt(latest)} ms against her usual {_fmt(base)} ms "
                                   f"(down {_fmt((1 - latest / base) * 100)}%). Illness, poor sleep or stress can lower it.",
                                   _day_to_dt(day, inp.tz), DAILY_HOLD_MINUTES))

    recent_spo2 = [(t, v) for t, v in inp.spo2 if inp.now - t <= timedelta(hours=36) and 50 <= v <= 100]
    if recent_spo2:
        t_min, low = min(recent_spo2, key=lambda x: x[1])
        if low < th.spo2_urgent:
            out.append(Finding("spo2_low", "urgent", "daily", "spo2", "Blood oxygen low",
                               f"Blood oxygen read {_fmt(low)}% ({_clock(t_min, inp.tz)}); urgent limit is below {_fmt(th.spo2_urgent)}%. "
                               "Wrist sensors can misread, so recheck with a fingertip oximeter.",
                               t_min, DAILY_HOLD_MINUTES))
        elif low < th.spo2_attention:
            out.append(Finding("spo2_low", "attention", "daily", "spo2", "Blood oxygen below target",
                               f"Blood oxygen read {_fmt(low)}% ({_clock(t_min, inp.tz)}); target is {_fmt(th.spo2_attention)}% or higher.",
                               t_min, DAILY_HOLD_MINUTES))

    local_now = _local(inp.now, inp.tz)
    if local_now.hour >= 10:
        recent_sleep = [(t, m) for t, m in inp.sleep if inp.now - t <= timedelta(hours=30) and m > 0]
        if recent_sleep:
            start, minutes = max(recent_sleep, key=lambda x: x[1])
            if minutes < th.sleep_short_minutes:
                out.append(Finding(f"sleep_short:{local_now.date().isoformat()}", "attention", "daily", "sleep",
                                   "Very little sleep last night",
                                   f"The longest sleep recorded was {int(minutes // 60)}h {int(minutes % 60):02d}m "
                                   f"(below {int(th.sleep_short_minutes // 60)}h).",
                                   start, DAILY_HOLD_MINUTES, one_shot=True))
    return out


def classify_bp(reading: BpReading, history: list[BpReading], th: Thresholds) -> tuple[Level, str] | None:
    s, d = reading.systolic, reading.diastolic
    if s >= th.bp_crisis_systolic or d >= th.bp_crisis_diastolic:
        return "urgent", "in the hypertensive-crisis range"
    if s <= th.bp_very_low_systolic or d <= th.bp_very_low_diastolic:
        return "urgent", "very low"
    if s >= th.bp_high_systolic or d >= th.bp_high_diastolic:
        return "attention", "high (stage 2)"
    if s < th.bp_low_systolic or d < th.bp_low_diastolic:
        return "attention", "low"
    if s >= th.bp_elevated_systolic or d >= th.bp_elevated_diastolic:
        earlier = [h for h in history if h.event_id != reading.event_id and h.at < reading.at][-2:]
        if any(h.systolic >= th.bp_elevated_systolic or h.diastolic >= th.bp_elevated_diastolic for h in earlier):
            return "attention", "raised again (at least 2 of the last 3 readings at or above 140/90)"
    return None


def evaluate_events(inp: EvalInputs, th: Thresholds) -> list[Finding]:
    out: list[Finding] = []
    for r in inp.bp_new:
        verdict = classify_bp(r, inp.bp_history, th)
        if not verdict:
            continue
        level, label = verdict
        pulse = f", pulse {_fmt(r.pulse)}" if r.pulse else ""
        out.append(Finding(f"bp:{r.event_id}", level, "events", "blood_pressure",
                           "Blood pressure reading needs attention" if level == "attention" else "Blood pressure reading is dangerous",
                           f"Blood pressure {_fmt(r.systolic)}/{_fmt(r.diastolic)}{pulse} ({_clock(r.at, inp.tz)}) is {label}. "
                           + ("Recheck after 5 minutes of rest and contact her doctor or emergency services if she has symptoms."
                              if level == "urgent" else "Recheck after resting."),
                           r.at, DAILY_HOLD_MINUTES, one_shot=True))
    for s in inp.symptoms_new:
        name = s.symptom.lower().strip()
        severe = s.severity is not None and s.severity >= 4
        urgent_name = name.startswith(URGENT_SYMPTOM_PREFIXES)
        if not (severe or urgent_name or (s.severity is not None and s.severity >= 3)):
            continue
        level: Level = "urgent" if (severe or urgent_name) else "attention"
        extra = []
        if s.severity:
            extra.append(f"severity {s.severity}/5")
        if s.duration_min:
            extra.append(f"{_fmt(s.duration_min)} min")
        if s.note:
            extra.append(s.note)
        suffix = f" ({', '.join(extra)})" if extra else ""
        out.append(Finding(f"symptom:{s.event_id}", level, "events", "symptom", f"Symptom logged: {s.symptom}",
                           f"{s.symptom}{suffix} was logged at {_clock(s.at, inp.tz)}."
                           + (" Chest pain or fainting needs prompt medical advice." if urgent_name else ""),
                           s.at, DAILY_HOLD_MINUTES, one_shot=True))
    return out
