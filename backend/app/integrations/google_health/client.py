"""Google Health API HTTP client. Never fabricate measurements."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

import httpx

from app.integrations.google_health.credentials import resolve_credentials

logger = logging.getLogger(__name__)
BASE = "https://health.googleapis.com/v4"

FilterKind = Literal["sample", "interval", "daily", "sleep"]


def _headers(access_token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {access_token}",
        "Accept": "application/json",
    }


def _snake(data_type: str) -> str:
    """Endpoint uses kebab-case; filters require snake_case."""
    return data_type.replace("-", "_")


def _as_utc(iso: str) -> datetime:
    value = iso.replace("Z", "+00:00")
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def build_list_filter(
    data_type: str,
    *,
    start_time: str,
    end_time: str,
    kind: FilterKind,
    lower_only: bool = False,
) -> str:
    """Build an AIP-160 filter. Only >= and < are allowed; AND only."""
    snake = _snake(data_type)
    start = _as_utc(start_time)
    end = _as_utc(end_time)
    start_rfc = start.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    end_rfc = end.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    start_date = start.date().isoformat()
    # Exclusive upper civil/date bound must be day-after-end so "today" is included.
    end_date_exclusive = (end.date() + timedelta(days=1)).isoformat()

    if kind == "sample":
        field = f"{snake}.sample_time.physical_time"
        if lower_only:
            return f'{field} >= "{start_rfc}"'
        return f'{field} >= "{start_rfc}" AND {field} < "{end_rfc}"'
    if kind == "interval":
        field = f"{snake}.interval.civil_start_time"
        start_civil = start.replace(tzinfo=None, microsecond=0).isoformat()
        end_civil = end.replace(tzinfo=None, microsecond=0).isoformat()
        if lower_only:
            return f'{field} >= "{start_civil}"'
        return f'{field} >= "{start_civil}" AND {field} < "{end_civil}"'
    if kind == "daily":
        field = f"{snake}.date"
        if lower_only:
            return f'{field} >= "{start_date}"'
        return f'{field} >= "{start_date}" AND {field} < "{end_date_exclusive}"'
    if kind == "sleep":
        # Docs accept date or civil datetime; prefer midnight civil datetimes.
        field = f"{snake}.interval.civil_end_time"
        start_civil = f"{start_date}T00:00:00"
        end_civil = f"{end_date_exclusive}T00:00:00"
        if lower_only:
            return f'{field} >= "{start_civil}"'
        return f'{field} >= "{start_civil}" AND {field} < "{end_civil}"'
    raise ValueError(f"Unknown filter kind: {kind}")


def _error_snippet(res: httpx.Response) -> str:
    text = (res.text or "")[:240]
    try:
        body = res.json()
        err = body.get("error") if isinstance(body, dict) else None
        if isinstance(err, dict):
            reason = err.get("status") or err.get("reason") or ""
            message = err.get("message") or ""
            return f"{reason} {message}".strip() or text
    except Exception:
        pass
    return text


async def get_identity(access_token: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.get(
            f"{BASE}/users/me/identity",
            headers=_headers(access_token),
        )
        if res.status_code >= 400:
            logger.warning("google_identity_failed status=%s body=%s", res.status_code, res.text[:400])
            raise RuntimeError(f"Google Health identity failed ({res.status_code}): {_error_snippet(res)}")
        return res.json()


async def _fetch_data_points(
    access_token: str,
    data_type: str,
    *,
    start_time: str,
    end_time: str,
    kind: FilterKind,
    page_size: int,
    use_reconcile: bool,
) -> list[dict[str, Any]]:
    points: list[dict[str, Any]] = []
    page_token: str | None = None
    filt = build_list_filter(data_type, start_time=start_time, end_time=end_time, kind=kind)
    max_page = 25 if data_type in {"sleep", "exercise"} else min(page_size, 1000)
    used_lower_only = False
    path_suffix = "dataPoints:reconcile" if use_reconcile else "dataPoints"

    async with httpx.AsyncClient(timeout=60.0) as client:
        while True:
            params: dict[str, Any] = {"filter": filt, "pageSize": max_page}
            if page_token:
                params["pageToken"] = page_token
            if use_reconcile:
                params["dataSourceFamily"] = "users/me/dataSourceFamilies/google-wearables"
            res = await client.get(
                f"{BASE}/users/me/dataTypes/{data_type}/{path_suffix}",
                headers=_headers(access_token),
                params=params,
            )
            if res.status_code == 400 and not used_lower_only and page_token is None:
                used_lower_only = True
                filt = build_list_filter(
                    data_type,
                    start_time=start_time,
                    end_time=end_time,
                    kind=kind,
                    lower_only=True,
                )
                logger.info(
                    "google_list_retry_lower_only type=%s reconcile=%s filter=%s",
                    data_type,
                    use_reconcile,
                    filt,
                )
                continue
            if res.status_code in (403, 404):
                logger.info(
                    "google_list_skipped type=%s reconcile=%s status=%s",
                    data_type,
                    use_reconcile,
                    res.status_code,
                )
                return points
            if res.status_code >= 400:
                logger.warning(
                    "google_list_failed type=%s reconcile=%s status=%s filter=%s body=%s",
                    data_type,
                    use_reconcile,
                    res.status_code,
                    filt,
                    res.text[:400],
                )
                raise RuntimeError(
                    f"Google Health list failed for {data_type} ({res.status_code}): {_error_snippet(res)}"
                )
            body = res.json()
            batch = body.get("dataPoints") or []
            points.extend(batch)
            page_token = body.get("nextPageToken")
            if not page_token:
                break
            if len(points) >= 5000:
                break
    return points


async def list_data_points(
    access_token: str,
    data_type: str,
    *,
    start_time: str,
    end_time: str,
    kind: FilterKind,
    page_size: int = 200,
) -> list[dict[str, Any]]:
    """Fetch dataPoints. Sleep uses reconcile (deduped main sleep) per Google guidance."""
    use_reconcile = data_type == "sleep"
    try:
        return await _fetch_data_points(
            access_token,
            data_type,
            start_time=start_time,
            end_time=end_time,
            kind=kind,
            page_size=page_size,
            use_reconcile=use_reconcile,
        )
    except RuntimeError:
        if not use_reconcile:
            raise
        # Fall back to plain list if reconcile is unavailable for this account/client.
        logger.info("google_sleep_reconcile_failed_fallback_list")
        return await _fetch_data_points(
            access_token,
            data_type,
            start_time=start_time,
            end_time=end_time,
            kind=kind,
            page_size=page_size,
            use_reconcile=False,
        )


def _civil_range(start_time: str, end_time: str) -> dict[str, Any]:
    start = _as_utc(start_time).date()
    end = _as_utc(end_time).date()
    # Closed-open civil range: include the end day by advancing exclusive upper bound.
    end_exclusive = end + timedelta(days=1)

    def _civil(d):
        return {
            "date": {"year": d.year, "month": d.month, "day": d.day},
            "time": {"hours": 0, "minutes": 0, "seconds": 0, "nanos": 0},
        }

    return {"start": _civil(start), "end": _civil(end_exclusive)}


async def daily_rollup(
    access_token: str,
    data_type: str,
    *,
    start_time: str,
    end_time: str,
) -> list[dict[str, Any]]:
    """Civil-day rollup (correct body). Used for daily step totals."""
    body = {
        "range": _civil_range(start_time, end_time),
        "windowSizeDays": 1,
        "dataSourceFamily": "users/me/dataSourceFamilies/google-wearables",
    }
    async with httpx.AsyncClient(timeout=60.0) as client:
        res = await client.post(
            f"{BASE}/users/me/dataTypes/{data_type}/dataPoints:dailyRollUp",
            headers={**_headers(access_token), "Content-Type": "application/json"},
            json=body,
        )
        if res.status_code in (403, 404):
            logger.info("google_rollup_skipped type=%s status=%s", data_type, res.status_code)
            return []
        if res.status_code >= 400:
            logger.warning(
                "google_rollup_failed type=%s status=%s body=%s",
                data_type,
                res.status_code,
                res.text[:300],
            )
            return []
        payload = res.json()
        return payload.get("rollupDataPoints") or payload.get("dataPoints") or payload.get("buckets") or []


def assert_integration_ready(patient_id: str) -> None:
    if not resolve_credentials(patient_id).client_id:
        raise RuntimeError("Google Health client credentials are not configured")
