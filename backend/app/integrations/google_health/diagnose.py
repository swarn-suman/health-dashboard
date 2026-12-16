"""Explain why a metric is empty: what Google returns, what parses, and what is stored.

Usage (on the e2):
  docker compose -f infrastructure/docker-compose.yml exec -T backend \
    python -m app.integrations.google_health.diagnose [patient_id|all] [days]

With no patient id (or "all") it runs for every connected member.

Prints counts, field names and dates only. Health values are never printed.
"""

from __future__ import annotations

import asyncio
import sys
from datetime import datetime, timedelta, timezone

from app.database.firestore import list_measurements
from app.integrations.google_health import client as gh_client
from app.integrations.google_health.sync import _METRIC_SPECS, _extract_value_and_time
from app.integrations.google_health.tokens import get_valid_access_token


def _iso(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")


async def diagnose(patient_id: str, days: int = 7) -> None:
    token = await get_valid_access_token(patient_id)
    end = datetime.now(timezone.utc)
    start = end - timedelta(days=max(1, min(days, 14)))
    print(f"Window: {_iso(start)} .. {_iso(end)} ({days} days)\n")
    for data_type, metric, _unit, payload_key, kind, mode in _METRIC_SPECS:
        if mode == "daily_rollup":
            print(f"{data_type:34} skipped (daily rollup, not a list call)")
            continue
        try:
            points = await gh_client.list_data_points(
                token, data_type, start_time=_iso(start), end_time=_iso(end), kind=kind  # type: ignore[arg-type]
            )
        except Exception as exc:
            print(f"{data_type:34} ERROR {str(exc)[:160]}")
            continue
        parsed = [p for p in (_extract_value_and_time(pt, payload_key, metric) for pt in points) if p[0] is not None and p[1]]
        keys = sorted((points[0].get(payload_key) or {}).keys()) if points else []
        days_seen = sorted({str(p[1])[:10] for p in parsed})
        print(
            f"{data_type:34} google_points={len(points):4} parsed_ok={len(parsed):4} "
            f"days={days_seen[0] + '..' + days_seen[-1] if days_seen else '-'} fields={keys}"
        )
    print("\nStored in Firestore (most recent 120 per metric):")
    for metric in ("resting_heart_rate", "heart_rate", "hrv_rmssd", "spo2", "sleep", "steps"):
        rows = await asyncio.to_thread(list_measurements, patient_id, metric=metric, limit=120)
        stamps = sorted(str(r.get("timestamp"))[:10] for r in rows)
        print(f"{metric:22} stored={len(rows):4} newest={stamps[-1] if stamps else '-'} oldest={stamps[0] if stamps else '-'}")


async def _main(args: list[str]) -> None:
    from app.integrations.google_health.sync import list_syncable_patient_ids

    target = args[0] if args else "all"
    days = int(args[1]) if len(args) > 1 else 7
    ids = await asyncio.to_thread(list_syncable_patient_ids) if target == "all" else [target]
    if not ids:
        print("No connected members found (Google Health must be connected and enabled in Settings).")
    for patient_id in ids:
        print(f"===== patient {patient_id} =====")
        await diagnose(patient_id, days)
        print()


if __name__ == "__main__":
    asyncio.run(_main(sys.argv[1:]))
