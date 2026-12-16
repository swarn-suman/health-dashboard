from app.integrations.google_health.sync import _extract_value_and_time


def test_daily_hrv_uses_average_field():
    point = {"dailyHeartRateVariability": {"date": {"year": 2026, "month": 12, "day": 14},
                                           "averageHeartRateVariabilityMilliseconds": 42.5}}
    assert _extract_value_and_time(point, "dailyHeartRateVariability", "hrv_rmssd")[:2] == (42.5, "2026-12-14T00:00:00")


def test_sample_hrv_uses_rmssd_field():
    point = {"heartRateVariability": {"sampleTime": {"physicalTime": "2026-12-14T02:00:00Z"},
                                      "rootMeanSquareOfSuccessiveDifferencesMilliseconds": 38.0}}
    assert _extract_value_and_time(point, "heartRateVariability", "hrv_rmssd")[:2] == (38.0, "2026-12-14T02:00:00Z")


def test_daily_spo2_uses_average_percentage():
    point = {"dailyOxygenSaturation": {"date": {"year": 2026, "month": 12, "day": 14}, "averagePercentage": 96.2,
                                       "lowerBoundPercentage": 93.0, "upperBoundPercentage": 98.0}}
    assert _extract_value_and_time(point, "dailyOxygenSaturation", "spo2")[:2] == (96.2, "2026-12-14T00:00:00")


def test_sample_spo2_and_resting_hr():
    spo2 = {"oxygenSaturation": {"sampleTime": {"physicalTime": "2026-12-14T02:00:00Z"}, "percentage": 95}}
    assert _extract_value_and_time(spo2, "oxygenSaturation", "spo2")[0] == 95
    rhr = {"dailyRestingHeartRate": {"date": {"year": 2026, "month": 12, "day": 14}, "beatsPerMinute": "63"}}
    assert _extract_value_and_time(rhr, "dailyRestingHeartRate", "resting_heart_rate")[:2] == ("63", "2026-12-14T00:00:00")
