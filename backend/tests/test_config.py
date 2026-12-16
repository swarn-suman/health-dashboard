from app.config.settings import Settings


def test_single_worker_enforced():
    s = Settings(uvicorn_workers=1, app_env="development")
    assert s.uvicorn_workers == 1


def test_production_requires_secrets():
    s = Settings(
        app_env="production",
        app_base_url="https://health.example.com",
        api_base_url="https://api.example.com",
        firebase_project_id="demo",
        token_encryption_key="x" * 32,
        allowed_emails="owner@example.com",
    )
    assert s.validate_for_startup() == []


def test_production_requires_allowed_emails():
    s = Settings(
        app_env="production",
        app_base_url="https://health.example.com",
        api_base_url="https://api.example.com",
        firebase_project_id="demo",
        token_encryption_key="x" * 32,
        allowed_emails="",
    )
    assert any("ALLOWED_EMAILS" in e for e in s.validate_for_startup())


def test_production_does_not_require_mcp():
    s = Settings(
        app_env="production",
        app_base_url="https://health.example.com",
        api_base_url="https://api.example.com",
        firebase_project_id="demo",
        token_encryption_key="x" * 32,
        allowed_emails="owner@example.com",
        mcp_token_signing_key="",
        mcp_issuer_url="",
        mcp_resource_url="",
    )
    assert s.validate_for_startup() == []
