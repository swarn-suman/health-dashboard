from datetime import datetime, timedelta, timezone

import pytest

from app.alerts import config as alert_config
from app.alerts import notify, runner
from app.config.settings import get_settings

NOW = datetime(2026, 12, 14, 8, 0, tzinfo=timezone.utc)


class Snap:
    def __init__(self, doc_id, data):
        self.id, self._data = doc_id, data
        self.exists = data is not None

    def to_dict(self):
        return None if self._data is None else dict(self._data)


class Query:
    def __init__(self, docs):
        self.docs = docs

    def where(self, field, op, value):
        ops = {"==": lambda a, b: a == b, ">": lambda a, b: a is not None and a > b}
        return Query([(i, d) for i, d in self.docs if ops[op](d.get(field), value)])

    def order_by(self, field, direction="ASCENDING"):
        return Query(sorted(self.docs, key=lambda x: str(x[1].get(field)), reverse=direction == "DESCENDING"))

    def limit(self, n):
        return Query(self.docs[:n])

    def stream(self):
        return [Snap(i, d) for i, d in self.docs]


class Collection(Query):
    def __init__(self, store, path):
        self.store, self.path = store, path

    @property
    def docs(self):
        prefix = self.path + "/"
        return [(p[len(prefix):], d) for p, d in self.store.items() if p.startswith(prefix) and "/" not in p[len(prefix):]]

    def document(self, doc_id):
        return Document(self.store, f"{self.path}/{doc_id}")

    def add(self, data):
        doc_id = f"auto{len(self.store)}"
        self.store[f"{self.path}/{doc_id}"] = dict(data)
        return None, Document(self.store, f"{self.path}/{doc_id}")


class Document:
    def __init__(self, store, path):
        self.store, self.path = store, path
        self.id = path.rsplit("/", 1)[-1]

    def get(self):
        return Snap(self.id, self.store.get(self.path))

    def set(self, data, merge=False):
        self.store[self.path] = {**self.store.get(self.path, {}), **data} if merge else dict(data)

    def collection(self, name):
        return Collection(self.store, f"{self.path}/{name}")


class FakeDb:
    def __init__(self):
        self.store = {}

    def collection(self, name):
        return Collection(self.store, name)


@pytest.fixture()
def env(monkeypatch):
    db = FakeDb()
    db.store["patients/primary"] = {"display_name": "Mum", "timezone": "Asia/Kolkata"}
    db.store["patients/primary/clinical/profile"] = {"date_of_birth": "1962-04-18", "targets": {}}
    monkeypatch.setattr(runner, "get_db", lambda: db)
    monkeypatch.setenv("APP_BASE_URL", "https://health.example.com")
    get_settings.cache_clear()
    sent = []
    monkeypatch.setattr(notify, "send_email", lambda to, subject, html: sent.append((to, subject)) or {"id": "x"})
    monkeypatch.setattr(notify.time, "sleep", lambda s: None)
    import app.security.members as members

    monkeypatch.setattr(members, "list_members", lambda: [
        {"email": "Saket@Example.com", "role": "owner"},
        {"email": "saurav@example.com", "role": "caregiver"},
        {"email": "viewer@example.com", "role": "viewer"},
        {"email": "muted@example.com", "role": "viewer"},
    ])
    cfg = alert_config.AlertConfig(muted_emails=("muted@example.com",))
    yield db, sent, cfg
    get_settings.cache_clear()


def test_bp_crisis_emails_everyone_once(env):
    db, sent, cfg = env
    db.store["patients/primary/clinical_events/b1"] = {
        "type": "bp", "at": (NOW - timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "systolic": 188, "diastolic": 112, "pulse": 96,
    }
    result = runner.run_for_patient("primary", now=NOW, config=cfg, live_hr=[])
    assert result["notify"][0]["level"] == "urgent"
    assert sorted(to for to, _ in sent) == ["saket@example.com", "saurav@example.com", "viewer@example.com"]
    assert all(s.startswith("[URGENT] Mum:") for _, s in sent)
    history = [d for p, d in db.store.items() if p.startswith("patients/primary/alerts/")]
    assert len(history) == 1 and history[0]["level"] == "urgent" and history[0]["key"] == "bp"

    sent.clear()
    again = runner.run_for_patient("primary", now=NOW + timedelta(minutes=5), config=cfg, live_hr=[])
    assert again["notify"] == [] and sent == []


def test_dry_run_sends_and_writes_nothing(env):
    db, sent, cfg = env
    db.store["patients/primary/clinical_events/s1"] = {
        "type": "symptom", "at": (NOW - timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "symptom": "Fainting or near-fainting", "severity": 3,
    }
    result = runner.run_for_patient("primary", now=NOW, config=cfg, dry_run=True)
    assert result["notify"] and "preview" in result
    assert sent == []
    assert "patients/primary/alert_state/current" not in db.store


def test_daily_rules_run_hourly_and_live_hr_alerts(env):
    db, sent, cfg = env
    for i, day in enumerate(range(13, 3, -1)):
        db.store[f"patients/primary/measurements/r{i}"] = {
            "metric": "resting_heart_rate", "value": 105 if i == 0 else 70, "timestamp": f"2026-12-{day:02d}T00:00:00",
        }
    live = [(NOW - timedelta(minutes=m), 140.0) for m in range(0, 16)]
    first = runner.run_for_patient("primary", now=NOW, config=cfg, live_hr=live)
    keys = {n["key"] for n in first["notify"]}
    assert keys == {"hr_high", "rhr_high"}
    assert len(sent) == 3  # one combined email per recipient
    state = db.store["patients/primary/alert_state/current"]
    assert state["profile_cache"]["name"] == "Mum" and "hr_high" in state["rules"]

    sent.clear()
    again = runner.run_for_patient("primary", now=NOW + timedelta(minutes=5), config=cfg,
                                   live_hr=[(NOW + timedelta(minutes=5 - m), 140.0) for m in range(0, 16)])
    assert again["notify"] == [] and sent == []


def test_disabled_and_daily_cap(env):
    db, sent, cfg = env
    off = alert_config.AlertConfig(enabled=False)
    assert runner.run_for_patient("primary", now=NOW, config=off)["status"] == "disabled"
    db.store["patients/primary/clinical_events/b1"] = {
        "type": "bp", "at": (NOW - timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%S.000Z"), "systolic": 190, "diastolic": 100,
    }
    capped = alert_config.AlertConfig(max_emails_per_day=2, muted_emails=cfg.muted_emails)
    runner.run_for_patient("primary", now=NOW, config=capped, live_hr=[])
    assert len(sent) == 2
