from app.config.settings import get_settings
from app.notifications import resend_settings as rs
from app.security.encryption import encrypt_secret


def setup_function():
    get_settings.cache_clear()


def test_public_status_from_env(monkeypatch):
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", "x" * 32)
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    monkeypatch.setenv("RESEND_FROM_EMAIL", "Family Health <alerts@example.com>")
    get_settings.cache_clear()
    monkeypatch.setattr(rs, "load_stored_config", lambda: None)

    status = rs.public_status()
    assert status["configured"] is True
    assert status["source"] == "env"
    assert status["api_key_configured"] is True
    assert "api_key" not in status

    creds = rs.resolve_credentials()
    assert creds.enabled is True
    assert creds.api_key == "re_test_key"


def test_resolve_prefers_settings_store(monkeypatch):
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", "resend-store-key-32chars-minimum!!!")
    monkeypatch.setenv("RESEND_API_KEY", "env-key")
    monkeypatch.setenv("RESEND_FROM_EMAIL", "env@example.com")
    get_settings.cache_clear()
    enc = encrypt_secret("re_ui_secret")
    monkeypatch.setattr(
        rs,
        "load_stored_config",
        lambda: {
            "api_key_enc": enc,
            "from_email": "Family <ui@example.com>",
            "enabled": True,
        },
    )
    creds = rs.resolve_credentials()
    assert creds.api_key == "re_ui_secret"
    assert creds.from_email.startswith("Family")
    assert creds.source == "settings"
    assert creds.enabled is True
