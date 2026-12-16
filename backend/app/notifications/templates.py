"""Email templates — never include sensitive health measurement values."""


def daily_summary_email(*, patient_label: str, report_ready: bool) -> tuple[str, str]:
    subject = "Family Health Monitor daily summary ready"
    body = f"<p>A daily summary for {patient_label} is available in the app.</p>"
    if report_ready:
        body += "<p>Open the dashboard to download the report.</p>"
    body += "<p>This message contains no clinical measurements.</p>"
    return subject, body
