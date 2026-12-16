"""Idempotent notification dispatcher."""

from __future__ import annotations

import logging
from pathlib import Path

from app.config import get_settings
from app.notifications.resend_client import send_email
from app.notifications.templates import daily_summary_email

logger = logging.getLogger(__name__)


def dispatch_once(idempotency_key: str, *, to: str, patient_label: str) -> dict:
    settings = get_settings()
    marker = Path(settings.backup_path) / "idempotency" / f"email-{idempotency_key}"
    marker.parent.mkdir(parents=True, exist_ok=True)
    if marker.exists():
        return {"status": "already_sent"}
    subject, html = daily_summary_email(patient_label=patient_label, report_ready=True)
    result = send_email(to=to, subject=subject, html=html)
    marker.write_text("sent\n")
    logger.info("email_dispatched key=%s", idempotency_key)
    return {"status": "sent", "provider": result}
