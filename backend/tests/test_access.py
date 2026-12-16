from app.security.access import is_email_allowed, parse_email_list
from app.config.settings import Settings
from app.config import get_settings


def test_parse_email_list_normalizes():
    assert parse_email_list("A@Ex.com, b@ex.com ;C@EX.COM") == {"a@ex.com", "b@ex.com", "c@ex.com"}


def test_is_email_allowed_uses_settings(monkeypatch):
    get_settings.cache_clear()
    monkeypatch.setenv("ALLOWED_EMAILS", "saket.suman96@gmail.com")
    monkeypatch.setenv("APP_ENV", "development")
    get_settings.cache_clear()
    # Rebuild settings from env via Settings directly for unit isolation
    s = Settings(app_env="development", allowed_emails="saket.suman96@gmail.com")

    def _settings():
        return s

    monkeypatch.setattr("app.security.access.get_settings", _settings)
    monkeypatch.setattr("app.security.access.load_stored_allowed_emails", lambda: set())
    assert is_email_allowed("Saket.Suman96@gmail.com") is True
    assert is_email_allowed("stranger@gmail.com") is False
    get_settings.cache_clear()
