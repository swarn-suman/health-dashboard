from datetime import date, datetime, timezone
from unittest.mock import patch

from app.reporting.builder import build_report_lines, period_window


def test_period_window_weekly_key():
    start, end, key, label = period_window("weekly", as_of=date(2026, 12, 10))
    assert key.startswith("2026-W")
    assert end > start
    assert "Week of" in label


def test_build_report_lines_no_invention():
    rows = [
        {
            "metric": "resting_heart_rate",
            "value": 84,
            "unit": "bpm",
            "timestamp": "2026-12-10T12:00:00+00:00",
        },
        {
            "metric": "sleep",
            "value": 390,
            "unit": "min",
            "timestamp": "2026-12-10T06:00:00+00:00",
        },
    ]
    with patch("app.reporting.builder.list_measurements", return_value=rows):
        built = build_report_lines(
            "patient-1",
            report_type="weekly",
            patient_label="saket",
            as_of=date(2026, 12, 10),
        )
    assert built["observation_count"] == 2
    text = "\n".join(built["lines"])
    assert "Resting heart rate" in text
    assert "6h 30m" in text
    assert "never invented" in text.lower()


def test_build_report_lines_empty_period():
    with patch(
        "app.reporting.builder.list_measurements",
        return_value=[
            {
                "metric": "heart_rate",
                "value": 70,
                "unit": "bpm",
                "timestamp": datetime(2020, 1, 1, tzinfo=timezone.utc).isoformat(),
            }
        ],
    ):
        built = build_report_lines(
            "patient-1",
            report_type="daily",
            patient_label="saket",
            as_of=date(2026, 12, 10),
        )
    assert built["observation_count"] == 0
    assert any("No stored measurements" in line for line in built["lines"])
