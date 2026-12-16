"""Alert emails through Resend. One email per recipient so addresses are never shared."""

from __future__ import annotations

import html
import logging
import time
from dataclasses import dataclass
from typing import Iterable

from app.alerts.state import Decision
from app.notifications.resend_client import send_email

logger = logging.getLogger(__name__)

LEVEL_LABEL = {"urgent": "URGENT", "attention": "Needs attention"}
LEVEL_COLOR = {"urgent": "#c5221f", "attention": "#b06000"}
_RESEND_MIN_INTERVAL_S = 0.6


@dataclass(frozen=True)
class AlertMessage:
    subject: str
    html: str
    text: str


def report_url(app_base_url: str, patient_id: str) -> str:
    base = app_base_url.rstrip("/")
    return f"{base}/reports/?patient={patient_id}&alert=1"


def build_message(
    *,
    patient_name: str,
    patient_id: str,
    decisions: list[Decision],
    app_base_url: str,
    include_values: bool,
) -> AlertMessage:
    top = "urgent" if any(d.finding.level == "urgent" for d in decisions) else "attention"
    headline = decisions[0].finding.title if len(decisions) == 1 else f"{len(decisions)} readings outside her normal range"
    if not include_values:
        headline = "Readings outside her normal range" if len(decisions) > 1 else "A reading is outside her normal range"
    subject = f"[{LEVEL_LABEL[top]}] {patient_name}: {headline}"
    url = report_url(app_base_url, patient_id)

    rows_html = []
    rows_text = []
    for d in sorted(decisions, key=lambda x: x.finding.level != "urgent"):
        f = d.finding
        tag = LEVEL_LABEL[f.level] + (" - still ongoing" if d.reason == "reminder" else "")
        title = f.title
        detail = f.detail if include_values else "Open the app to see the details."
        rows_html.append(
            f'<tr><td style="padding:10px 12px;border-top:1px solid #e3e8ef;">'
            f'<div style="font-size:12px;font-weight:700;color:{LEVEL_COLOR[f.level]};text-transform:uppercase;">{html.escape(tag)}</div>'
            f'<div style="font-size:15px;font-weight:600;margin:2px 0;">{html.escape(title)}</div>'
            f'<div style="font-size:14px;color:#41505f;">{html.escape(detail)}</div></td></tr>'
        )
        rows_text.append(f"- {tag}: {title}\n  {detail}")

    body = f"""<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:auto;color:#18222d;">
<div style="background:{LEVEL_COLOR[top]};color:#fff;padding:14px 16px;border-radius:10px 10px 0 0;">
<div style="font-size:12px;letter-spacing:.04em;text-transform:uppercase;">Family Health alert</div>
<div style="font-size:20px;font-weight:700;">{html.escape(patient_name)}</div></div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e3e8ef;border-top:0;">{''.join(rows_html)}</table>
<p style="margin:18px 0 10px;"><a href="{html.escape(url)}" style="background:#1a73e8;color:#fff;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700;display:inline-block;">Open the doctor report</a></p>
<p style="font-size:13px;color:#41505f;">The link opens the app (sign in with your Google account) and builds the latest 7-day doctor report straight from Firebase.</p>
<p style="font-size:12px;color:#6b7785;">Automatic check against general healthy-adult limits and her own recent history. It is not a diagnosis. For chest pain, fainting or severe breathlessness call your local emergency number.</p>
</div>"""
    text = (
        f"Family Health alert for {patient_name}\n\n" + "\n".join(rows_text)
        + f"\n\nOpen the doctor report: {url}\n\nNot a diagnosis. For chest pain, fainting or severe breathlessness call your local emergency number.\n"
    )
    return AlertMessage(subject=subject, html=body, text=text)


def send_to_recipients(message: AlertMessage, recipients: Iterable[str]) -> dict[str, int]:
    sent = failed = skipped = 0
    for i, to in enumerate(recipients):
        if i:
            time.sleep(_RESEND_MIN_INTERVAL_S)
        try:
            result = send_email(to=to, subject=message.subject, html=message.html)
        except Exception:
            logger.exception("alert_email_failed")
            failed += 1
            continue
        if isinstance(result, dict) and result.get("status") == "skipped":
            skipped += 1
        else:
            sent += 1
    return {"sent": sent, "failed": failed, "skipped": skipped}
