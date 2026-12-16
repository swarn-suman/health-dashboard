"""Incremental sync orchestration. Bounded concurrency; CSV fallback when disabled."""

from __future__ import annotations

import asyncio
import fcntl
import hashlib
import logging
import os
import tempfile
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from app.database.firestore import get_db
from app.database.tile_snapshot import update_tile_snapshot_from_docs
from app.integrations.google_health import client as gh_client
from app.integrations.google_health.credentials import INTEGRATION_ID, resolve_credentials
from app.integrations.google_health.normalizer import normalize_measurement
from app.integrations.google_health.tokens import get_valid_access_token, record_sync_result
from app.security.family import FAMILY_ID

logger = logging.getLogger(__name__)

# Global lock — e2-micro cannot run overlapping Google Health syncs.
_SYNC_LOCK = asyncio.Lock()
_FILE_LOCK_PATH = Path(tempfile.gettempdir()) / "fhm-sync.lock"


@contextmanager
def _cross_process_lock() -> Iterator[bool]:
    """Serialise syncs across the API process and `docker compose exec` cron jobs."""
    fd = os.open(_FILE_LOCK_PATH, os.O_CREAT | os.O_RDWR, 0o600)
    acquired = False
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            acquired = True
        except OSError:
            acquired = False
        yield acquired
    finally:
        if acquired:
            fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)

# High-volume sample streams — only on longer manual sync windows.
_HEAVY_SAMPLE_TYPES = frozenset({"heart-rate", "heart-rate-variability", "oxygen-saturation"})

# (dataType, metric_name, unit, payload_key, filter_kind, fetch_mode)
# fetch_mode: list | daily_rollup
_METRIC_SPECS: list[tuple[str, str, str, str, str, str]] = [
    ("heart-rate", "heart_rate", "bpm", "heartRate", "sample", "list"),
    ("daily-resting-heart-rate", "resting_heart_rate", "bpm", "dailyRestingHeartRate", "daily", "list"),
    ("daily-heart-rate-variability", "hrv_rmssd", "ms", "dailyHeartRateVariability", "daily", "list"),
    ("heart-rate-variability", "hrv_rmssd", "ms", "heartRateVariability", "sample", "list"),
    ("daily-oxygen-saturation", "spo2", "%", "dailyOxygenSaturation", "daily", "list"),
    ("oxygen-saturation", "spo2", "%", "oxygenSaturation", "sample", "list"),
    ("sleep", "sleep", "minutes", "sleep", "sleep", "list"),
    # Prefer civil-day rollup so Vitals shows a day total, not a 1-minute fragment.
    ("steps", "steps", "steps", "steps", "interval", "daily_rollup"),
]

_MAX_POINTS_PER_METRIC = 400


def _measurement_id(source_id: str | None, metric: str, timestamp: str) -> str:
    raw = f"{source_id or ''}|{metric}|{timestamp}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:40]


def _civil_date_iso(value: Any) -> str | None:
    """Normalize Google civil date / datetime structures to an ISO date or timestamp."""
    if value is None:
        return None
    if isinstance(value, str):
        return value
    if not isinstance(value, dict):
        return None
    if value.get("physicalTime"):
        return str(value.get("physicalTime"))
    # Daily summaries carry a bare Date ({year, month, day}); civil datetimes nest it under "date".
    date = value.get("date") or (value if value.get("year") else {})
    if isinstance(date, dict) and date.get("year"):
        y, m, d = int(date["year"]), int(date["month"]), int(date["day"])
        time = value.get("time") or {}
        if isinstance(time, dict) and time:
            hh = int(time.get("hours") or 0)
            mm = int(time.get("minutes") or 0)
            ss = int(time.get("seconds") or 0)
            return f"{y:04d}-{m:02d}-{d:02d}T{hh:02d}:{mm:02d}:{ss:02d}"
        return f"{y:04d}-{m:02d}-{d:02d}T00:00:00"
    return None


def _first_present(payload: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        value = payload.get(key)
        if value is not None and value != "":
            return value
    return None


def _extract_value_and_time(point: dict[str, Any], payload_key: str, metric: str) -> tuple[Any, str | None, str | None]:
    payload = point.get(payload_key) or {}
    # Reconcile responses use dataPointName; list responses use name.
    source_id = point.get("name") or point.get("dataPointName")

    if metric == "heart_rate":
        ts = ((payload.get("sampleTime") or {}).get("physicalTime")) or None
        return payload.get("beatsPerMinute"), ts, source_id
    if metric == "resting_heart_rate":
        ts = ((payload.get("date") or payload.get("sampleTime") or {}).get("physicalTime")) or payload.get("date")
        if isinstance(ts, dict):
            ts = ts.get("physicalTime") or _civil_date_iso(ts)
        return payload.get("beatsPerMinute") or payload.get("value"), ts, source_id
    if metric == "hrv_rmssd":
        ts = ((payload.get("sampleTime") or {}).get("physicalTime")) or payload.get("date")
        if isinstance(ts, dict):
            ts = ts.get("physicalTime") or _civil_date_iso(ts)
        value = _first_present(
            payload,
            "averageHeartRateVariabilityMilliseconds",
            "rootMeanSquareOfSuccessiveDifferencesMilliseconds",
            "rmssd",
            "value",
        )
        return value, ts, source_id
    if metric == "spo2":
        ts = ((payload.get("sampleTime") or {}).get("physicalTime")) or payload.get("date")
        if isinstance(ts, dict):
            ts = ts.get("physicalTime") or _civil_date_iso(ts)
        return _first_present(payload, "averagePercentage", "percentage", "value"), ts, source_id
    if metric == "sleep":
        interval = payload.get("interval") or {}
        start_raw = interval.get("startTime")
        end_raw = interval.get("endTime")
        ts = _civil_date_iso(start_raw) if not isinstance(start_raw, str) else start_raw
        summary = payload.get("summary") or payload.get("sleepSummary") or {}
        minutes = (
            payload.get("minutesAsleep")
            or summary.get("minutesAsleep")
            or summary.get("minutesInSleepPeriod")
        )
        meta = payload.get("metadata") or {}
        # Skip naps when Google marks them as non-main and summary is empty.
        is_main = meta.get("mainSleep")
        if is_main is None:
            is_main = meta.get("main")
        if is_main is False and meta.get("nap") is True and minutes is None:
            return None, None, source_id
        if minutes is None:
            # Prefer stage sums (excludes AWAKE) over raw session span.
            stages = payload.get("stages") or []
            total = 0
            for stage in stages:
                if not isinstance(stage, dict):
                    continue
                if str(stage.get("type") or "").upper() in {"AWAKE", "RESTLESS"}:
                    continue
                s = stage.get("startTime")
                e = stage.get("endTime")
                if isinstance(s, str) and isinstance(e, str):
                    try:
                        total += max(
                            0,
                            int(
                                (
                                    datetime.fromisoformat(e.replace("Z", "+00:00"))
                                    - datetime.fromisoformat(s.replace("Z", "+00:00"))
                                ).total_seconds()
                                // 60
                            ),
                        )
                    except Exception:
                        continue
            if total:
                minutes = total
        if minutes is None:
            start_s = ts
            end_s = _civil_date_iso(end_raw) if not isinstance(end_raw, str) else end_raw
            if isinstance(start_s, str) and isinstance(end_s, str):
                try:
                    start_dt = datetime.fromisoformat(start_s.replace("Z", "+00:00"))
                    end_dt = datetime.fromisoformat(end_s.replace("Z", "+00:00"))
                    minutes = max(0, int((end_dt - start_dt).total_seconds() // 60))
                except Exception:
                    minutes = None
        return minutes, ts, source_id
    if metric == "steps":
        # dailyRollUp returns countSum + civilStartTime on the outer point.
        if payload_key == "steps" and point.get("steps") and "countSum" in (point.get("steps") or {}):
            payload = point.get("steps") or {}
        interval = payload.get("interval") or {}
        start_raw = (
            interval.get("startTime")
            or point.get("civilStartTime")
            or point.get("startTime")
        )
        ts = _civil_date_iso(start_raw) if not isinstance(start_raw, str) else start_raw
        return (
            payload.get("countSum")
            or payload.get("count")
            or payload.get("value")
            or point.get("countSum"),
            ts,
            source_id,
        )
    return None, None, source_id


def _store_measurements_batch(patient_id: str, docs: list[dict[str, Any]]) -> int:
    """Blocking Firestore batch write — must run via asyncio.to_thread."""
    db = get_db()
    if db is None or not docs:
        return 0
    written = 0
    # Firestore batch max 500 ops.
    for i in range(0, len(docs), 400):
        chunk = docs[i : i + 400]
        batch = db.batch()
        coll = db.collection("patients").document(patient_id).collection("measurements")
        for doc in chunk:
            mid = _measurement_id(doc.get("original_source_id"), str(doc["metric"]), str(doc["timestamp"]))
            ref = coll.document(mid)
            batch.set(
                ref,
                {**doc, "id": mid, "ingested_at": datetime.now(timezone.utc).isoformat()},
                merge=True,
            )
            written += 1
        batch.commit()
    return written


async def sync_patient(patient_id: str, *, days: int = 7) -> dict[str, object]:
    if _SYNC_LOCK.locked():
        return {
            "status": "busy",
            "patient_id": patient_id,
            "message": "Another sync is already running — try again in a minute",
        }

    async with _SYNC_LOCK:
        with _cross_process_lock() as acquired:
            if not acquired:
                return {
                    "status": "busy",
                    "patient_id": patient_id,
                    "message": "Another sync is already running — try again in a minute",
                }
            # Clear stale error immediately so UI does not keep showing the previous failure.
            await asyncio.to_thread(record_sync_result, patient_id, status="running", error=None, counts={})
            try:
                return await _sync_patient_locked(patient_id, days=days)
            except Exception as exc:
                await asyncio.to_thread(
                    record_sync_result,
                    patient_id,
                    status="error",
                    error=str(exc),
                )
                raise


async def _sync_patient_locked(patient_id: str, *, days: int) -> dict[str, object]:
    creds = await asyncio.to_thread(resolve_credentials, patient_id)
    if not creds.enabled:
        logger.info(
            "sync_skipped patient=%s member=%s reason=google_health_disabled",
            patient_id,
            creds.member_name,
        )
        return {
            "status": "skipped",
            "reason": "google_health_disabled",
            "fallback": "csv_import",
            "member_name": creds.member_name,
        }

    try:
        access_token = await get_valid_access_token(patient_id)
    except Exception as exc:
        await asyncio.to_thread(record_sync_result, patient_id, status="error", error=str(exc))
        return {
            "status": "error",
            "reason": "not_connected",
            "message": str(exc),
            "member_name": creds.member_name,
        }

    end = datetime.now(timezone.utc)
    start = end - timedelta(days=max(1, min(days, 30)))
    start_iso = start.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    end_iso = end.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    include_heavy = days > 2

    try:
        identity = await gh_client.get_identity(access_token)
        account_status = identity.get("accountStatus") or identity.get("status")
        if account_status == "ACCOUNT_NOT_LINKED":
            await asyncio.to_thread(
                record_sync_result,
                patient_id,
                status="error",
                error="Google Health account is not linked. Open the Google Health app and link Fitbit/Google Health.",
            )
            return {
                "status": "error",
                "reason": "account_not_linked",
                "message": "Google Health account is not linked for this Google user.",
                "member_name": creds.member_name,
            }
    except Exception as exc:
        logger.warning("identity_probe_failed patient=%s err=%s", patient_id, exc)

    counts: dict[str, int] = {}
    errors: list[str] = []
    written = 0
    pending_docs: list[dict[str, Any]] = []
    snapshot_docs: list[dict[str, Any]] = []

    for data_type, metric, unit, payload_key, filter_kind, fetch_mode in _METRIC_SPECS:
        if not include_heavy and data_type in _HEAVY_SAMPLE_TYPES:
            continue
        # Daily summaries are published late (after sleep ends), so always look a few days back.
        spec_start_iso = start_iso
        if filter_kind == "daily":
            spec_start = min(start, end - timedelta(days=3))
            spec_start_iso = spec_start.replace(microsecond=0).isoformat().replace("+00:00", "Z")
        try:
            if fetch_mode == "daily_rollup":
                points = await gh_client.daily_rollup(
                    access_token,
                    data_type,
                    start_time=start_iso,
                    end_time=end_iso,
                )
                if not points:
                    # Fallback to raw interval points when rollup is unavailable.
                    points = await gh_client.list_data_points(
                        access_token,
                        data_type,
                        start_time=start_iso,
                        end_time=end_iso,
                        kind=filter_kind,  # type: ignore[arg-type]
                    )
            else:
                points = await gh_client.list_data_points(
                    access_token,
                    data_type,
                    start_time=spec_start_iso,
                    end_time=end_iso,
                    kind=filter_kind,  # type: ignore[arg-type]
                )
        except Exception as exc:
            errors.append(f"{data_type}: {exc}")
            continue

        metric_written = 0
        for point in points[:_MAX_POINTS_PER_METRIC]:
            value, ts, source_id = _extract_value_and_time(point, payload_key, metric)
            if value is None or not ts:
                continue
            try:
                if isinstance(value, str) and value.strip() != "":
                    if value.replace(".", "", 1).isdigit():
                        value = float(value) if "." in value else int(value)
            except Exception:
                pass
            doc = normalize_measurement(
                {
                    "metric": metric,
                    "value": value,
                    "unit": unit,
                    "timestamp": ts,
                    "original_source_id": source_id,
                    "device": ((point.get("dataSource") or {}).get("device") or {}).get("displayName"),
                    "data_quality": "google_health",
                },
                source="google_health",
            )
            if not doc:
                continue
            pending_docs.append(doc)
            snapshot_docs.append(doc)
            metric_written += 1
        counts[metric] = counts.get(metric, 0) + metric_written

        # Flush periodically so one metric cannot balloon memory.
        if len(pending_docs) >= 200:
            written += await asyncio.to_thread(_store_measurements_batch, patient_id, pending_docs)
            pending_docs = []

    if pending_docs:
        written += await asyncio.to_thread(_store_measurements_batch, patient_id, pending_docs)

    status = "ok" if not errors else ("partial" if written else "error")
    await asyncio.to_thread(
        record_sync_result,
        patient_id,
        status=status,
        counts=counts,
        error="; ".join(errors) if errors else None,
    )

    def _touch_patient() -> None:
        db = get_db()
        if db is None:
            return
        if snapshot_docs:
            update_tile_snapshot_from_docs(patient_id, snapshot_docs)
        db.collection("patients").document(patient_id).set(
            {
                "last_google_health_sync_at": datetime.now(timezone.utc).isoformat(),
                "last_google_health_sync_written": written,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
            merge=True,
        )

    await asyncio.to_thread(_touch_patient)
    if status != "error":
        await _evaluate_alerts(patient_id, access_token)

    return {
        "status": status,
        "patient_id": patient_id,
        "member_name": creds.member_name,
        "window_start": start_iso,
        "window_end": end_iso,
        "written": written,
        "counts": counts,
        "errors": errors,
        "message": (
            f"Synced {written} measurement(s) for {creds.member_name or patient_id}."
            if written
            else "Sync finished with no new measurements (account linked but empty window, or already imported)."
        ),
    }


async def _live_heart_rate_window(access_token: str, end: datetime) -> list[tuple[datetime, float]] | None:
    """Last ~40 minutes of heart-rate samples, kept in memory only for alert evaluation."""
    start = end - timedelta(minutes=40)
    try:
        points = await gh_client.list_data_points(
            access_token,
            "heart-rate",
            start_time=start.replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            end_time=end.replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            kind="sample",
            page_size=100,
        )
    except Exception as exc:
        logger.info("live_hr_unavailable err=%s", exc)
        return None
    samples: list[tuple[datetime, float]] = []
    for point in points[:200]:
        value, ts, _ = _extract_value_and_time(point, "heartRate", "heart_rate")
        if value is None or not ts:
            continue
        try:
            when = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
            samples.append((when if when.tzinfo else when.replace(tzinfo=timezone.utc), float(value)))
        except (TypeError, ValueError):
            continue
    return samples


async def _evaluate_alerts(patient_id: str, access_token: str) -> None:
    """Alert failures must never break syncing."""
    try:
        from app.alerts.runner import run_for_patient

        live = await _live_heart_rate_window(access_token, datetime.now(timezone.utc))
        await asyncio.to_thread(run_for_patient, patient_id, live_hr=live)
    except Exception:
        logger.exception("alert_evaluation_failed patient=%s", patient_id)


def list_syncable_patient_ids() -> list[str]:
    """Patients with Enable on and a stored refresh token."""
    db = get_db()
    if db is None:
        return []
    ids: list[str] = []
    try:
        for doc in db.collection("patients").where("family_id", "==", FAMILY_ID).stream():
            integ = (
                db.collection("patients")
                .document(doc.id)
                .collection("integrations")
                .document(INTEGRATION_ID)
                .get()
            )
            data = integ.to_dict() or {} if integ.exists else {}
            if data.get("enabled") and data.get("refresh_token_enc") and data.get("oauth_connected"):
                ids.append(doc.id)
    except Exception:
        logger.exception("list_syncable_patient_ids_failed")
    return ids


async def sync_all_connected(*, days: int = 2) -> dict[str, object]:
    """Sync every enabled + connected family member (used by Sync all / 5-min cron)."""
    if _SYNC_LOCK.locked():
        return {
            "status": "busy",
            "synced": 0,
            "members": 0,
            "written": 0,
            "results": [],
            "message": "Another sync is already running — try again shortly",
        }

    patient_ids = await asyncio.to_thread(list_syncable_patient_ids)
    results: list[dict[str, object]] = []
    written_total = 0
    for patient_id in patient_ids:
        try:
            result = await sync_patient(patient_id, days=days)
        except Exception as exc:
            result = {
                "status": "error",
                "patient_id": patient_id,
                "message": str(exc),
            }
        results.append(result)
        written_total += int(result.get("written") or 0)

    ok = sum(1 for r in results if r.get("status") in {"ok", "partial"})
    return {
        "status": "ok" if patient_ids else "idle",
        "synced": ok,
        "members": len(patient_ids),
        "written": written_total,
        "results": results,
        "message": (
            f"Synced {ok}/{len(patient_ids)} member(s), {written_total} measurement(s)."
            if patient_ids
            else "No connected members with sync enabled."
        ),
    }
