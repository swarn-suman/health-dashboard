from unittest.mock import patch

from app.analytics.series import build_analytics


def test_analytics_daily_aggregation_no_invention():
    def _list(patient_id, metric=None, limit=200):
        if metric == "resting_heart_rate":
            return [
                {"value": 82, "unit": "bpm", "timestamp": "2026-12-10T08:00:00+00:00"},
                {"value": 78, "unit": "bpm", "timestamp": "2026-12-09T08:00:00+00:00"},
            ]
        if metric == "sleep":
            return [{"value": 420, "unit": "minutes", "timestamp": "2026-12-10T06:00:00+00:00"}]
        return []

    with patch("app.analytics.series.list_measurements", side_effect=_list):
        data = build_analytics("p1", days=14)

    assert "resting_heart_rate" in data["available"]
    assert "sleep" in data["available"]
    assert "steps" not in data["available"]
    assert data["stats"]["sleep"]["latest"] == 420
    assert len(data["series"]["resting_heart_rate"]) == 2
    assert data["series"]["steps"] == []
