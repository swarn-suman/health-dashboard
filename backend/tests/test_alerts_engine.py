from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from app.alerts.baselines import HEALTHY_ADULT, thresholds_for
from app.alerts.engine import (
    BpReading,
    EvalInputs,
    SymptomEvent,
    classify_bp,
    evaluate_daily,
    evaluate_events,
    evaluate_live_hr,
)
from app.alerts.notify import build_message
from app.alerts.state import decide

TZ = ZoneInfo("Asia/Kolkata")
NOW = datetime(2026, 12, 14, 8, 0, tzinfo=timezone.utc)  # 13:30 IST, daytime


def hr_samples(value, minutes=15, step=1, now=NOW):
    return [(now - timedelta(minutes=m), float(value)) for m in range(0, minutes + 1, step)]


def inp(**kw):
    return EvalInputs(now=kw.pop("now", NOW), tz=TZ, **kw)


def test_live_hr_normal_has_no_findings():
    assert evaluate_live_hr(inp(live_hr=hr_samples(78)), HEALTHY_ADULT) == []


def test_live_hr_sustained_high_attention_and_urgent():
    att = evaluate_live_hr(inp(live_hr=hr_samples(124), age=64), HEALTHY_ADULT)
    assert [f.level for f in att] == ["attention"] and att[0].key == "hr_high"
    urg = evaluate_live_hr(inp(live_hr=hr_samples(138), age=64), HEALTHY_ADULT)
    assert urg[0].level == "urgent"


def test_live_hr_needs_enough_recent_samples():
    assert evaluate_live_hr(inp(live_hr=hr_samples(150, minutes=3)), HEALTHY_ADULT) == []
    stale = hr_samples(150, now=NOW - timedelta(hours=1))
    assert evaluate_live_hr(inp(live_hr=stale), HEALTHY_ADULT) == []
    assert evaluate_live_hr(inp(live_hr=None), HEALTHY_ADULT) == []


def test_live_hr_night_uses_lower_limit_and_ignores_sleeping_lows():
    night = datetime(2026, 12, 14, 21, 0, tzinfo=timezone.utc)  # 02:30 IST
    high = evaluate_live_hr(inp(now=night, live_hr=hr_samples(105, now=night)), HEALTHY_ADULT)
    assert high and high[0].level == "attention"
    assert evaluate_live_hr(inp(now=night, live_hr=hr_samples(43, now=night)), HEALTHY_ADULT) == []
    assert evaluate_live_hr(inp(now=night, live_hr=hr_samples(38, now=night)), HEALTHY_ADULT)[0].level == "urgent"


def test_live_hr_low_while_awake():
    f = evaluate_live_hr(inp(live_hr=hr_samples(43)), HEALTHY_ADULT)
    assert f and f[0].key == "hr_low" and f[0].level == "attention"


def test_rhr_limits_and_personal_baseline():
    base = [("2026-12-13", 72.0)] + [(f"2026-12-{d:02d}", 70.0) for d in range(12, 2, -1)]
    assert evaluate_daily(inp(rhr=base), HEALTHY_ADULT) == []
    rise = [("2026-12-14", 83.0)] + base[1:]
    keys = [f.key for f in evaluate_daily(inp(rhr=rise), HEALTHY_ADULT)]
    assert keys == ["rhr_rise"]
    high = [("2026-12-14", 104.0)] + base[1:]
    f = evaluate_daily(inp(rhr=high), HEALTHY_ADULT)
    assert [(x.key, x.level) for x in f] == [("rhr_high", "attention")]
    assert evaluate_daily(inp(rhr=[("2026-12-14", 125.0)] + base[1:]), HEALTHY_ADULT)[0].level == "urgent"


def test_rhr_ignores_old_data():
    assert evaluate_daily(inp(rhr=[("2026-11-01", 130.0)]), HEALTHY_ADULT) == []


def test_doctor_targets_replace_defaults():
    th = thresholds_for({"resting_hr_max": 90, "spo2_min": 95})
    assert th.rhr_high_attention == 90 and th.spo2_attention == 95
    f = evaluate_daily(inp(rhr=[("2026-12-14", 92.0)]), th)
    assert f and f[0].key == "rhr_high"
    assert thresholds_for({"resting_hr_max": 5}).rhr_high_attention == 100  # nonsense ignored


def test_hrv_drop_vs_own_median():
    hist = [(f"2026-12-{d:02d}", 40.0) for d in range(13, 3, -1)]
    f = evaluate_daily(inp(hrv=[("2026-12-14", 24.0)] + hist), HEALTHY_ADULT)
    assert f and f[0].key == "hrv_drop"
    assert evaluate_daily(inp(hrv=[("2026-12-14", 33.0)] + hist), HEALTHY_ADULT) == []


def test_spo2_levels():
    t = NOW - timedelta(hours=3)
    assert evaluate_daily(inp(spo2=[(t, 96.0)]), HEALTHY_ADULT) == []
    assert evaluate_daily(inp(spo2=[(t, 92.0)]), HEALTHY_ADULT)[0].level == "attention"
    assert evaluate_daily(inp(spo2=[(t, 88.0)]), HEALTHY_ADULT)[0].level == "urgent"
    assert evaluate_daily(inp(spo2=[(NOW - timedelta(days=3), 80.0)]), HEALTHY_ADULT) == []


def test_short_sleep_only_after_morning():
    start = NOW - timedelta(hours=9)
    f = evaluate_daily(inp(sleep=[(start, 200.0), (start, 90.0)]), HEALTHY_ADULT)
    assert f and f[0].one_shot and f[0].key.startswith("sleep_short:")
    early = datetime(2026, 12, 14, 1, 0, tzinfo=timezone.utc)  # 06:30 IST
    assert evaluate_daily(inp(now=early, sleep=[(early - timedelta(hours=3), 120.0)]), HEALTHY_ADULT) == []
    assert evaluate_daily(inp(sleep=[(start, 400.0)]), HEALTHY_ADULT) == []


def bp(i, s, d, mins=0):
    return BpReading(f"e{i}", NOW - timedelta(minutes=mins), s, d)


def test_bp_classification():
    th = HEALTHY_ADULT
    assert classify_bp(bp(1, 118, 76), [], th) is None
    assert classify_bp(bp(1, 142, 88), [], th) is None  # single mild reading is not an alert
    assert classify_bp(bp(1, 185, 100), [], th)[0] == "urgent"
    assert classify_bp(bp(1, 130, 121), [], th)[0] == "urgent"
    assert classify_bp(bp(1, 165, 95), [], th)[0] == "attention"
    assert classify_bp(bp(1, 86, 55), [], th)[0] == "attention"
    assert classify_bp(bp(1, 78, 55), [], th)[0] == "urgent"
    earlier = [bp(0, 145, 85, mins=600)]
    assert classify_bp(bp(1, 142, 88), earlier, th)[0] == "attention"


def test_symptoms():
    def sym(i, name, sev):
        return SymptomEvent(f"s{i}", NOW, name, sev)

    f = evaluate_events(inp(symptoms_new=[sym(1, "Chest pain or pressure", 1), sym(2, "Unusual fatigue", 2),
                                          sym(3, "Palpitations", 3), sym(4, "Palpitations", 4)]), HEALTHY_ADULT)
    assert {x.key: x.level for x in f} == {"symptom:s1": "urgent", "symptom:s3": "attention", "symptom:s4": "urgent"}


def test_state_dedupes_and_escalates():
    th = HEALTHY_ADULT
    hi = evaluate_live_hr(inp(live_hr=hr_samples(124), age=64), th)
    state: dict = {}
    assert [d.reason for d in decide(state, hi, {"live"}, NOW)] == ["new"]
    later = NOW + timedelta(minutes=5)
    assert decide(state, hi, {"live"}, later) == []
    worse = evaluate_live_hr(inp(live_hr=hr_samples(140), age=64), th)
    assert [d.reason for d in decide(state, worse, {"live"}, later + timedelta(minutes=5))] == ["escalated"]
    # urgent reminder after cooldown
    assert [d.reason for d in decide(state, worse, {"live"}, later + timedelta(hours=4))] == ["reminder"]


def test_state_live_rule_lingers_then_clears():
    hi = evaluate_live_hr(inp(live_hr=hr_samples(124), age=64), HEALTHY_ADULT)
    state: dict = {}
    decide(state, hi, {"live"}, NOW)
    decide(state, [], {"live"}, NOW + timedelta(minutes=20))
    assert "hr_high" in state["rules"]  # hovering around the limit must not re-trigger
    decide(state, [], {"live"}, NOW + timedelta(minutes=90))
    assert "hr_high" not in state["rules"]
    assert [d.reason for d in decide(state, hi, {"live"}, NOW + timedelta(minutes=95))] == ["new"]


def test_state_group_not_evaluated_keeps_rule():
    f = evaluate_daily(inp(spo2=[(NOW - timedelta(hours=1), 92.0)]), HEALTHY_ADULT)
    state: dict = {}
    decide(state, f, {"daily"}, NOW)
    decide(state, [], {"live"}, NOW + timedelta(minutes=5))
    assert "spo2_low" in state["rules"]
    decide(state, [], {"daily"}, NOW + timedelta(hours=1))
    assert "spo2_low" not in state["rules"]


def test_one_shot_events_notify_once_and_min_level():
    f = evaluate_events(inp(bp_new=[bp(1, 186, 110)]), HEALTHY_ADULT)
    state: dict = {}
    assert len(decide(state, f, {"events"}, NOW)) == 1
    assert decide(state, f, {"events"}, NOW + timedelta(minutes=5)) == []
    att = evaluate_events(inp(bp_new=[bp(2, 165, 95)]), HEALTHY_ADULT)
    assert decide({}, att, {"events"}, NOW, min_level="urgent") == []


def test_message_respects_include_values_and_escapes():
    f = evaluate_events(inp(symptoms_new=[SymptomEvent("s9", NOW, "Chest pain or pressure", 4, note="<b>stairs</b>")]), HEALTHY_ADULT)
    state: dict = {}
    decisions = decide(state, f, {"events"}, NOW)
    full = build_message(patient_name="Mum", patient_id="primary", decisions=decisions,
                         app_base_url="https://health.example.com/", include_values=True)
    assert full.subject.startswith("[URGENT] Mum:")
    assert "&lt;b&gt;stairs" in full.html and "<b>stairs" not in full.html
    assert "https://health.example.com/reports/?patient=primary&amp;alert=1" in full.html
    private = build_message(patient_name="Mum", patient_id="primary", decisions=decisions,
                            app_base_url="https://health.example.com", include_values=False)
    assert "stairs" not in private.html and "severity" not in private.html
