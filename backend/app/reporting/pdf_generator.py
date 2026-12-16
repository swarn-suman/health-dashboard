"""Sequential PDF generation for e2-micro memory safety."""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

from app.config import get_settings

logger = logging.getLogger(__name__)
_pdf_lock = asyncio.Lock()


async def generate_simple_report_pdf(
    *,
    report_id: str,
    title: str,
    period_label: str,
    patient_label: str,
    lines: list[str],
) -> Path:
    """Write one PDF at a time. Never log measurement values."""
    settings = get_settings()
    out_dir = Path(settings.report_storage_path)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{report_id}.pdf"

    async with _pdf_lock:
        await asyncio.to_thread(_write_pdf, out_path, title, period_label, patient_label, lines)
        logger.info("pdf_generated report_id=%s path=%s", report_id, out_path.name)
        return out_path


def _write_pdf(
    path: Path,
    title: str,
    period_label: str,
    patient_label: str,
    lines: list[str],
) -> None:
    c = canvas.Canvas(str(path), pagesize=letter)
    width, height = letter
    y = height - 72
    c.setFont("Helvetica-Bold", 14)
    c.drawString(72, y, title)
    y -= 24
    c.setFont("Helvetica", 10)
    c.drawString(72, y, f"Patient: {patient_label}")
    y -= 16
    c.drawString(72, y, f"Period: {period_label}")
    y -= 16
    c.drawString(72, y, "Non-diagnostic wellness observations only. Not medical advice.")
    y -= 28
    for line in lines:
        if y < 72:
            c.showPage()
            y = height - 72
            c.setFont("Helvetica", 10)
        c.drawString(72, y, line[:110])
        y -= 14
    c.save()
