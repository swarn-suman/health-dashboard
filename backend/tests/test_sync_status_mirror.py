from types import SimpleNamespace

from app.integrations.google_health import tokens


class _Ref:
    def __init__(self, store, key):
        self._store, self._key = store, key

    def set(self, payload, merge=False):
        self._store[self._key] = payload

    def collection(self, name):
        return SimpleNamespace(document=lambda doc_id: _Ref(self._store, f"{self._key}/{name}/{doc_id}"))


class _Db:
    def __init__(self):
        self.store = {}

    def collection(self, name):
        return SimpleNamespace(document=lambda doc_id: _Ref(self.store, f"{name}/{doc_id}"))


def test_record_sync_result_mirrors_public_status_without_secrets(monkeypatch):
    db = _Db()
    integration = _Ref(db.store, "patients/p1/integrations/google_health")
    monkeypatch.setattr(tokens, "_patient_integration_ref", lambda _pid: integration)
    monkeypatch.setattr(tokens, "get_db", lambda: db)

    tokens.record_sync_result("p1", status="ok", counts={"steps": 3})

    mirror = db.store["patients/p1"]["sync_status"]
    assert mirror["last_sync_status"] == "ok"
    assert mirror["last_sync_counts"] == {"steps": 3}
    assert not any("token" in key or "secret" in key for key in mirror)
