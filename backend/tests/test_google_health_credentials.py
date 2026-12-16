from app.config.settings import get_settings
from app.integrations.google_health import credentials as gh
from app.security.encryption import encrypt_secret


def setup_function():
    get_settings.cache_clear()


def test_public_status_from_env(monkeypatch):
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", "x" * 32)
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "env-client.apps.googleusercontent.com")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "env-secret")
    monkeypatch.setenv("GOOGLE_HEALTH_ENABLED", "true")
    monkeypatch.setenv("API_BASE_URL", "https://api.example.com")
    get_settings.cache_clear()
    monkeypatch.setattr(gh, "load_stored_config", lambda patient_id=None: None)

    status = gh.public_status()
    assert status["configured"] is True
    assert status["source"] == "env"
    assert status["client_id"].startswith("env-client")
    assert "client_secret" not in status
    assert status["client_secret_configured"] is True

    creds = gh.resolve_credentials()
    assert creds.enabled is True
    assert creds.client_secret == "env-secret"


def test_resolve_prefers_settings_store(monkeypatch):
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", "settings-store-key-32chars-minimum!!")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "env-client")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "env-secret")
    monkeypatch.setenv("GOOGLE_HEALTH_ENABLED", "false")
    monkeypatch.setenv("API_BASE_URL", "https://api.example.com")
    get_settings.cache_clear()

    enc = encrypt_secret("ui-secret")
    monkeypatch.setattr(
        gh,
        "load_stored_config",
        lambda patient_id=None: {
            "client_id": "ui-client.apps.googleusercontent.com",
            "client_secret_enc": enc,
            "redirect_uri": "https://api.example.com/callback",
            "enabled": True,
        },
    )

    creds = gh.resolve_credentials()
    assert creds.client_id.startswith("ui-client")
    assert creds.client_secret == "ui-secret"
    assert creds.enabled is True
    assert creds.source == "settings"


def test_disabled_when_incomplete(monkeypatch):
    monkeypatch.setenv("TOKEN_ENCRYPTION_KEY", "x" * 32)
    monkeypatch.setenv("GOOGLE_HEALTH_ENABLED", "true")
    get_settings.cache_clear()
    monkeypatch.setattr(
        gh,
        "load_stored_config",
        lambda patient_id=None: {"enabled": True, "client_id": ""},
    )

    creds = gh.resolve_credentials()
    assert creds.enabled is False
    assert creds.source == "none"
