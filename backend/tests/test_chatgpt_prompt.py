from unittest.mock import patch

from app.reporting.chatgpt_prompt import build_chatgpt_analysis_prompt


def test_chatgpt_prompt_never_invents_missing_metrics():
    rows = {
        "resting_heart_rate": [
            {"value": 80, "unit": "bpm", "timestamp": "2026-12-10T12:00:00+00:00"}
        ],
        "heart_rate": [],
        "hrv_rmssd": [],
        "sleep": [{"value": 420, "unit": "minutes", "timestamp": "2026-12-10T06:00:00+00:00"}],
        "spo2": [],
        "steps": [],
    }

    def _latest(_patient_id, metrics, per_metric_limit=14):
        return {m: rows.get(m, []) for m in metrics}

    with (
        patch("app.reporting.chatgpt_prompt.latest_measurements_by_metric", side_effect=_latest),
        patch("app.reporting.chatgpt_prompt.list_measurements", return_value=[]),
    ):
        built = build_chatgpt_analysis_prompt("p1", patient_label="saket")

    prompt = built["prompt"]
    assert "saket" in prompt
    assert "80" in prompt
    assert "7h 00m" in prompt or "420" in prompt
    assert "unavailable" in prompt.lower()
    assert "do not invent" in prompt.lower()
    assert built["chatgpt_url"] == "https://chatgpt.com/"
