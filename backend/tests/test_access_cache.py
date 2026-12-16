from types import SimpleNamespace

from app.security import access


class _Doc:
    def __init__(self, calls):
        self._calls = calls

    def get(self):
        self._calls.append(1)
        return SimpleNamespace(exists=True, to_dict=lambda: {"emails": ["A@ex.com"]})


class _Db:
    def __init__(self):
        self.calls = []

    def collection(self, _name):
        return SimpleNamespace(document=lambda _id: _Doc(self.calls))


def test_allowlist_is_cached_and_invalidated(monkeypatch):
    db = _Db()
    monkeypatch.setattr(access, "get_db", lambda: db)
    access.invalidate_allowlist_cache()
    assert access.load_stored_allowed_emails() == {"a@ex.com"}
    assert access.load_stored_allowed_emails() == {"a@ex.com"}
    assert len(db.calls) == 1
    access.invalidate_allowlist_cache()
    access.load_stored_allowed_emails()
    assert len(db.calls) == 2
    access.invalidate_allowlist_cache()
