from app.integrations.google_health.client import build_list_filter
from app.integrations.google_health.oauth import new_pkce_pair
from app.integrations.google_health.sync import _extract_value_and_time, _measurement_id


def test_pkce_pair_shape():
    verifier, challenge = new_pkce_pair()
    assert len(verifier) > 40
    assert len(challenge) > 20
    assert "=" not in challenge


def test_measurement_id_stable():
    a = _measurement_id("src-1", "heart_rate", "2026-01-01T00:00:00Z")
    b = _measurement_id("src-1", "heart_rate", "2026-01-01T00:00:00Z")
    assert a == b
    assert a != _measurement_id("src-2", "heart_rate", "2026-01-01T00:00:00Z")


def test_extract_heart_rate():
    point = {
        "name": "users/me/dataTypes/heart-rate/dataPoints/1",
        "heartRate": {
            "sampleTime": {"physicalTime": "2026-04-20T08:00:00Z"},
            "beatsPerMinute": "72",
        },
    }
    value, ts, source = _extract_value_and_time(point, "heartRate", "heart_rate")
    assert value == "72"
    assert ts == "2026-04-20T08:00:00Z"
    assert "heart-rate" in (source or "")


def test_list_filter_sample_uses_snake_case():
    filt = build_list_filter(
        "heart-rate",
        start_time="2026-04-01T00:00:00Z",
        end_time="2026-04-08T00:00:00Z",
        kind="sample",
    )
    assert "heart_rate.sample_time.physical_time" in filt
    assert "AND" in filt
    assert ">=" in filt and "<" in filt


def test_list_filter_daily_uses_date():
    filt = build_list_filter(
        "daily-resting-heart-rate",
        start_time="2026-04-01T00:00:00Z",
        end_time="2026-04-08T00:00:00Z",
        kind="daily",
    )
    assert "daily_resting_heart_rate.date" in filt
    assert '"2026-04-01"' in filt
    # exclusive upper bound is day after end date so the end day is included
    assert '"2026-04-09"' in filt


def test_list_filter_lower_only():
    filt = build_list_filter(
        "steps",
        start_time="2026-04-01T00:00:00Z",
        end_time="2026-04-08T00:00:00Z",
        kind="interval",
        lower_only=True,
    )
    assert "steps.interval.civil_start_time" in filt
    assert "AND" not in filt


def test_extract_sleep_summary_minutes():
    point = {
        "name": "users/me/dataTypes/sleep/dataPoints/1",
        "sleep": {
            "interval": {
                "startTime": "2026-04-20T22:30:00Z",
                "endTime": "2026-04-21T06:30:00Z",
            },
            "summary": {"minutesAsleep": "455"},
            "metadata": {"mainSleep": True},
        },
    }
    value, ts, source = _extract_value_and_time(point, "sleep", "sleep")
    assert value == "455"
    assert ts == "2026-04-20T22:30:00Z"
    assert source and "sleep" in source


def test_extract_sleep_from_stages_when_summary_missing():
    point = {
        "dataPointName": "users/me/dataTypes/sleep/dataPoints/2",
        "sleep": {
            "interval": {
                "startTime": "2026-04-20T22:00:00Z",
                "endTime": "2026-04-21T06:00:00Z",
            },
            "metadata": {"mainSleep": True},
            "stages": [
                {"startTime": "2026-04-20T22:00:00Z", "endTime": "2026-04-21T02:00:00Z", "type": "LIGHT"},
                {"startTime": "2026-04-21T02:00:00Z", "endTime": "2026-04-21T03:00:00Z", "type": "AWAKE"},
                {"startTime": "2026-04-21T03:00:00Z", "endTime": "2026-04-21T06:00:00Z", "type": "DEEP"},
            ],
        },
    }
    value, ts, source = _extract_value_and_time(point, "sleep", "sleep")
    assert value == 420  # 4h light + 3h deep
    assert ts == "2026-04-20T22:00:00Z"
    assert source and "sleep" in source


def test_extract_daily_steps_rollup():
    point = {
        "civilStartTime": {"date": {"year": 2026, "month": 4, "day": 20}, "time": {}},
        "steps": {"countSum": "8421"},
    }
    value, ts, source = _extract_value_and_time(point, "steps", "steps")
    assert value == "8421"
    assert ts and ts.startswith("2026-04-20")
