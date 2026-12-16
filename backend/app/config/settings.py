"""Runtime configuration with startup validation."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: Literal["development", "staging", "production"] = "production"
    app_base_url: str = Field(default="https://health.YOURDOMAIN.com")
    api_base_url: str = Field(default="https://api.YOURDOMAIN.com")
    timezone: str = "Asia/Kolkata"

    firebase_project_id: str = ""
    firebase_service_account_path: str = "/run/secrets/firebase-service-account.json"

    # Comma-separated Google account emails allowed to use the platform.
    # Production fails closed when empty. Owner can extend via Settings / Firestore.
    allowed_emails: str = ""

    # Optional bootstrap only — prefer Settings UI (encrypted in Firestore).
    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = ""
    google_health_enabled: bool = False

    token_encryption_key: str = ""

    resend_api_key: str = ""
    resend_from_email: str = ""

    mcp_issuer_url: str = ""
    mcp_resource_url: str = ""
    mcp_token_signing_key: str = ""
    mcp_access_token_ttl_seconds: int = 900

    report_storage_path: str = "/app/storage/reports"
    backup_path: str = "/app/storage/backups"

    cors_allowed_origins: str = "https://health.YOURDOMAIN.com"

    uvicorn_workers: int = 1
    pdf_max_concurrent: int = 1
    sync_max_concurrent: int = 1
    http_max_concurrency: int = 8

    log_level: str = "INFO"
    log_health_values: bool = False

    @field_validator("uvicorn_workers")
    @classmethod
    def single_worker(cls, value: int) -> int:
        if value != 1:
            raise ValueError("e2-micro deployments require UVICORN_WORKERS=1")
        return value

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.cors_allowed_origins.split(",") if o.strip()]

    def validate_for_startup(self) -> list[str]:
        """Return blocking configuration errors for the current environment."""
        errors: list[str] = []
        if self.app_env == "production":
            required = {
                "APP_BASE_URL": self.app_base_url,
                "API_BASE_URL": self.api_base_url,
                "FIREBASE_PROJECT_ID": self.firebase_project_id,
                "TOKEN_ENCRYPTION_KEY": self.token_encryption_key,
            }
            for name, value in required.items():
                if not value or "YOURDOMAIN" in str(value):
                    errors.append(f"Missing or placeholder production setting: {name}")
            if len(self.token_encryption_key) < 32:
                errors.append("TOKEN_ENCRYPTION_KEY must be at least 32 characters")
            # MCP was removed from production runtime (memory). Keys are optional leftovers.
            if not self.allowed_emails.strip():
                errors.append("ALLOWED_EMAILS must list at least one authorized Google email")
            if self.google_health_enabled:
                for name, value in {
                    "GOOGLE_CLIENT_ID": self.google_client_id,
                    "GOOGLE_CLIENT_SECRET": self.google_client_secret,
                    "GOOGLE_REDIRECT_URI": self.google_redirect_uri,
                }.items():
                    if not value:
                        errors.append(f"GOOGLE_HEALTH_ENABLED requires {name}")
        return errors


@lru_cache
def get_settings() -> Settings:
    return Settings()
