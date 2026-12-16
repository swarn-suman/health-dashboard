"""Resend API client wrapper. No SMTP."""

from __future__ import annotations

import logging

from app.notifications.resend_settings import resolve_credentials

logger = logging.getLogger(__name__)


def send_email(*, to: str, subject: str, html: str) -> dict:
    creds = resolve_credentials()
    if not creds.enabled:
        logger.info("email_skipped reason=resend_disabled_or_incomplete source=%s", creds.source)
        return {"status": "skipped", "source": creds.source}
    import resend

    resend.api_key = creds.api_key
    return resend.Emails.send(
        {
            "from": creds.from_email,
            "to": [to],
            "subject": subject,
            "html": html,
        }
    )
