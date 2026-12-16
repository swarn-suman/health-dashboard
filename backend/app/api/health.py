"""Liveness and readiness endpoints."""

from __future__ import annotations

from fastapi import APIRouter

from app.config import get_settings

router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "backend"}


@router.get("/ready")
def ready() -> dict[str, object]:
    from app.integrations.google_health.credentials import resolve_credentials

    settings = get_settings()
    errors = settings.validate_for_startup()
    # In non-production, readiness is soft so local Compose can start without secrets.
    ready_ok = settings.app_env != "production" or not errors
    return {
        "status": "ready" if ready_ok else "not_ready",
        "app_env": settings.app_env,
        "timezone": settings.timezone,
        "google_health_enabled": resolve_credentials().enabled,
        "config_errors": errors if settings.app_env == "production" else [],
    }
