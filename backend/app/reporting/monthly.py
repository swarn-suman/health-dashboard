"""Monthly report generation entrypoint (cron or on-demand)."""

from __future__ import annotations

from typing import Any

from app.reporting.service import generate_report


async def generate_monthly_report(patient_id: str, *, created_by: str | None = None) -> dict[str, Any]:
    return await generate_report(
        patient_id,
        report_type="monthly",
        created_by=created_by,
        source="scheduled",
    )
