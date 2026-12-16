"""Evaluate one patient and email the family when something is not normal.

Cost model (Firestore Spark quota): a normal 5-minute cycle reads the single state document and
one empty events query. Heavier history reads (about 60 documents) run at most once an hour.
Live heart rate comes from the Google Health window the sync already holds a token for and is
never written to Firestore.
"""

from __future__ import annotations

import argparse
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from app.alerts.baselines import thresholds_for
from app.alerts.config import AlertConfig, load_config, recipients
from app.alerts.engine import (
    BpReading,
    EvalInputs,
    Finding,
    SymptomEvent,
    evaluate_daily,
    evaluate_events,
    evaluate_live_hr,
)
from app.alerts.notify import build_message, send_to_recipients
from app.alerts.state import Decision, decide
from app.config import get_settings
from app.database.firestore import get_db

logger = logging.getLogger(__name__)

DAILY_EVAL_INTERVAL = timedelta(minutes=55)
PROFILE_REFRESH = timedelta(hours=6)
STATE_DOC = ("alert_state", "current")


def _parse_ts(value: Any, tz: ZoneInfo) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    if "T" not in text and len(text) >= 10:
        text = text[:10] + "T00:00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=tz)


def _age(dob: Any, today: datetime) -> int | None:
    if not isinstance(dob, str) or len(dob) < 10:
        return None
    try:
        born = datetime.fromisoformat(dob[:10])
    except ValueError:
        return None
    age = today.year - born.year - ((today.month, today.day) < (born.month, born.day))
    return age if 0 <= age < 130 else None


def _iso_z(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _measurement_rows(db: Any, patient_id: str, metric: str, limit: int) -> list[dict[str, Any]]:
    query = (
        db.collection("patients").document(patient_id).collection("measurements")
        .where("metric", "==", metric)
        .order_by("timestamp", direction="DESCENDING")
        .limit(limit)
    )
    return [d.to_dict() or {} for d in query.stream()]


def _daily_series(rows: list[dict[str, Any]]) -> list[tuple[str, float]]:
    by_day: dict[str, float] = {}
    for row in rows:
        ts, val = row.get("timestamp"), row.get("value")
        if not isinstance(ts, str) or not isinstance(val, (int, float)) or isinstance(val, bool):
            continue
        by_day.setdefault(ts[:10], float(val))
    return sorted(by_day.items(), key=lambda kv: kv[0], reverse=True)


def _timed_series(rows: list[dict[str, Any]], tz: ZoneInfo) -> list[tuple[datetime, float]]:
    out: list[tuple[datetime, float]] = []
    for row in rows:
        t = _parse_ts(row.get("timestamp"), tz)
        val = row.get("value")
        if t is not None and isinstance(val, (int, float)) and not isinstance(val, bool):
            out.append((t, float(val)))
    return out


def _refresh_profile(db: Any, patient_id: str, state: dict[str, Any], now: datetime) -> None:
    cache = state.get("profile_cache") or {}
    refreshed = cache.get("refreshed_at")
    if refreshed:
        try:
            if now - datetime.fromisoformat(refreshed) < PROFILE_REFRESH:
                return
        except ValueError:
            pass
    patient = (db.collection("patients").document(patient_id).get().to_dict()) or {}
    profile = (db.collection("patients").document(patient_id).collection("clinical").document("profile").get().to_dict()) or {}
    state["profile_cache"] = {
        "name": str(patient.get("display_name") or patient_id),
        "tz": str(patient.get("timezone") or get_settings().timezone),
        "dob": profile.get("date_of_birth") if isinstance(profile.get("date_of_birth"), str) else None,
        "targets": profile.get("targets") if isinstance(profile.get("targets"), dict) else {},
        "refreshed_at": now.isoformat(),
    }


def _new_events(db: Any, patient_id: str, state: dict[str, Any], now: datetime, tz: ZoneInfo) -> tuple[list[BpReading], list[SymptomEvent]]:
    since = state.get("last_event_at") or _iso_z(now - timedelta(hours=6))
    query = (
        db.collection("patients").document(patient_id).collection("clinical_events")
        .where("at", ">", since).order_by("at").limit(50)
    )
    bps: list[BpReading] = []
    symptoms: list[SymptomEvent] = []
    newest = since
    for snap in query.stream():
        d = snap.to_dict() or {}
        at = _parse_ts(d.get("at"), tz)
        if at is None:
            continue
        newest = max(newest, str(d.get("at")))
        if d.get("type") == "bp" and isinstance(d.get("systolic"), (int, float)) and isinstance(d.get("diastolic"), (int, float)):
            pulse = d.get("pulse")
            bps.append(BpReading(snap.id, at, float(d["systolic"]), float(d["diastolic"]), float(pulse) if isinstance(pulse, (int, float)) else None))
        elif d.get("type") == "symptom" and d.get("symptom"):
            sev = d.get("severity")
            dur = d.get("duration_min")
            symptoms.append(SymptomEvent(snap.id, at, str(d["symptom"]), int(sev) if isinstance(sev, (int, float)) else None,
                                         float(dur) if isinstance(dur, (int, float)) else None, d.get("text") if isinstance(d.get("text"), str) else None))
    state["last_event_at"] = newest
    return bps, symptoms


def _bp_history(state: dict[str, Any], tz: ZoneInfo) -> list[BpReading]:
    out = []
    for r in state.get("recent_bp") or []:
        at = _parse_ts(r.get("at"), tz)
        if at is not None:
            out.append(BpReading(str(r.get("id")), at, float(r["sys"]), float(r["dia"]), None))
    return out


def run_for_patient(
    patient_id: str,
    *,
    live_hr: list[tuple[datetime, float]] | None = None,
    now: datetime | None = None,
    dry_run: bool = False,
    force_daily: bool = False,
    config: AlertConfig | None = None,
) -> dict[str, Any]:
    config = config or load_config()
    if not config.enabled:
        return {"status": "disabled"}
    db = get_db()
    if db is None:
        return {"status": "skipped", "reason": "firestore_unavailable"}
    now = now or datetime.now(timezone.utc)

    state_ref = db.collection("patients").document(patient_id).collection(STATE_DOC[0]).document(STATE_DOC[1])
    snap = state_ref.get()
    state: dict[str, Any] = (snap.to_dict() or {}) if snap.exists else {}
    before = json.dumps(state, sort_keys=True, default=str)

    _refresh_profile(db, patient_id, state, now)
    cache = state["profile_cache"]
    try:
        tz = ZoneInfo(cache["tz"])
    except Exception:
        tz = ZoneInfo(get_settings().timezone)
    th = thresholds_for(cache.get("targets"))
    inp = EvalInputs(now=now, tz=tz, age=_age(cache.get("dob"), now.astimezone(tz)), live_hr=live_hr)

    evaluated: set[str] = set()
    findings: list[Finding] = []

    if live_hr is not None:
        evaluated.add("live")
        findings += evaluate_live_hr(inp, th)

    last_daily = state.get("last_daily_eval_at")
    daily_due = force_daily or not last_daily
    if last_daily and not daily_due:
        try:
            daily_due = now - datetime.fromisoformat(last_daily) >= DAILY_EVAL_INTERVAL
        except ValueError:
            daily_due = True
    if daily_due:
        evaluated.add("daily")
        inp.rhr = _daily_series(_measurement_rows(db, patient_id, "resting_heart_rate", 16))
        inp.hrv = _daily_series(_measurement_rows(db, patient_id, "hrv_rmssd", 16))
        inp.spo2 = _timed_series(_measurement_rows(db, patient_id, "spo2", 12), tz)
        inp.sleep = _timed_series(_measurement_rows(db, patient_id, "sleep", 6), tz)
        findings += evaluate_daily(inp, th)
        state["last_daily_eval_at"] = now.isoformat()

    evaluated.add("events")
    inp.bp_history = _bp_history(state, tz)
    inp.bp_new, inp.symptoms_new = _new_events(db, patient_id, state, now, tz)
    inp.bp_history = (inp.bp_history + inp.bp_new)[-6:]
    findings += evaluate_events(inp, th)
    state["recent_bp"] = [
        {"id": r.event_id, "at": r.at.isoformat(), "sys": r.systolic, "dia": r.diastolic} for r in inp.bp_history[-3:]
    ]

    decisions = decide(state, findings, evaluated, now, min_level=config.min_level)
    result: dict[str, Any] = {
        "status": "ok",
        "patient_id": patient_id,
        "findings": [f.key for f in findings],
        "notify": [{"key": d.finding.key, "level": d.finding.level, "reason": d.reason} for d in decisions],
        "emails": {"sent": 0, "failed": 0, "skipped": 0},
    }
    name = cache["name"]

    if decisions and not dry_run:
        _notify(db, patient_id, name, decisions, state, config, now, result)
    elif decisions and dry_run:
        msg = build_message(patient_name=name, patient_id=patient_id, decisions=decisions,
                            app_base_url=get_settings().app_base_url, include_values=config.include_values)
        result["preview"] = {"subject": msg.subject, "text": msg.text}

    if not dry_run and json.dumps(state, sort_keys=True, default=str) != before:
        state["updated_at"] = now.isoformat()
        state_ref.set(state)
    return result


def _notify(db: Any, patient_id: str, name: str, decisions: list[Decision], state: dict[str, Any],
            config: AlertConfig, now: datetime, result: dict[str, Any]) -> None:
    today = now.date().isoformat()
    if state.get("email_day") != today:
        state["email_day"], state["email_count"] = today, 0
    emails = recipients(config)
    room = max(0, config.max_emails_per_day - int(state.get("email_count") or 0))
    batch = emails[:room]
    if len(batch) < len(emails):
        logger.warning("alert_email_daily_cap_reached patient=%s", patient_id)
    if batch:
        msg = build_message(patient_name=name, patient_id=patient_id, decisions=decisions,
                            app_base_url=get_settings().app_base_url, include_values=config.include_values)
        result["emails"] = send_to_recipients(msg, batch)
        state["email_count"] = int(state.get("email_count") or 0) + result["emails"]["sent"]
    history = db.collection("patients").document(patient_id).collection("alerts")
    for d in decisions:
        f = d.finding
        history.add({
            "at": now.isoformat(),
            "observed_at": f.observed_at.isoformat(),
            "level": f.level,
            "key": f.key.split(":")[0],
            "metric": f.metric,
            "title": f.title,
            "detail": f.detail,
            "reason": d.reason,
            "emailed": result["emails"]["sent"],
        })
    logger.info("alerts_notified patient=%s count=%d sent=%d", patient_id, len(decisions), result["emails"]["sent"])


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate health alerts for one patient")
    parser.add_argument("patient_id")
    parser.add_argument("--dry-run", action="store_true", help="evaluate and print, do not email or write state")
    parser.add_argument("--force-daily", action="store_true")
    args = parser.parse_args()
    print(json.dumps(run_for_patient(args.patient_id, dry_run=args.dry_run, force_daily=args.force_daily), indent=2, default=str))


if __name__ == "__main__":
    main()
