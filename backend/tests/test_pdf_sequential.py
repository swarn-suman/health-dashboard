import asyncio
from pathlib import Path

import pytest

from app.reporting.pdf_generator import generate_simple_report_pdf


@pytest.mark.asyncio
async def test_pdf_generation(tmp_path, monkeypatch):
    monkeypatch.setenv("REPORT_STORAGE_PATH", str(tmp_path))
    from app.config.settings import get_settings

    get_settings.cache_clear()
    path = await generate_simple_report_pdf(
        report_id="r1",
        title="Daily summary",
        period_label="2026-12-10",
        patient_label="patient-1",
        lines=["Data completeness: pending sync", "Non-diagnostic disclaimer applies."],
    )
    assert Path(path).exists()
    assert Path(path).stat().st_size > 0
    get_settings.cache_clear()
