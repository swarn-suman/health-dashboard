"""FastAPI entrypoint — single worker, bounded concurrency."""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.api.analysis import router as analysis_router
from app.api.analytics import router as analytics_router
from app.api.bootstrap import router as bootstrap_router
from app.api.google_health import router as google_health_router
from app.api.health import router as health_router
from app.api.measurements import router as measurements_router
from app.api.patients import router as patients_router
from app.api.reports import router as reports_router
from app.api.settings import router as settings_router
from app.config import get_settings
from app.integrations.google_health.credentials import resolve_credentials
from app.security.firebase_auth import init_firebase

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("backend")

_BYPASS_PATHS = frozenset({"/health", "/ready"})


class ConcurrencyLimitMiddleware:
    """Bound in-flight work on e2-micro without wedging liveness probes.

    Plain ASGI (not BaseHTTPMiddleware) so streaming/cancellation stay cheap on one worker.
    """

    def __init__(self, app: ASGIApp, max_concurrency: int) -> None:
        self.app = app
        self._semaphore = asyncio.Semaphore(max_concurrency)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"].rstrip("/") or "/"
        if scope["method"] == "OPTIONS" or path in _BYPASS_PATHS:
            await self.app(scope, receive, send)
            return

        try:
            await asyncio.wait_for(self._semaphore.acquire(), timeout=2.0)
        except asyncio.TimeoutError:
            response = JSONResponse({"detail": "Server busy — try again in a moment"}, status_code=503)
            await response(scope, receive, send)
            return

        try:
            await self.app(scope, receive, send)
        finally:
            self._semaphore.release()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    logging.getLogger().setLevel(settings.log_level.upper())
    errors = settings.validate_for_startup()
    if errors and settings.app_env == "production":
        for err in errors:
            logger.error("config_error: %s", err)
        raise RuntimeError("Invalid production configuration: " + "; ".join(errors))
    if errors:
        for err in errors:
            logger.warning("config_warning: %s", err)
    init_firebase()
    try:
        google_enabled = resolve_credentials().enabled
    except Exception:
        logger.exception("google_health_credential_resolve_failed")
        google_enabled = False
    logger.info(
        "backend_started env=%s tz=%s google_health=%s workers=1",
        settings.app_env,
        settings.timezone,
        google_enabled,
    )
    yield


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Family Health Monitor API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url=None if settings.app_env == "production" else "/docs",
        redoc_url=None,
    )
    # Added first = inner. CORS must wrap the limiter so 503 "busy" replies carry CORS headers;
    # otherwise the browser reports an opaque "Failed to fetch" instead of the real status.
    app.add_middleware(ConcurrencyLimitMiddleware, max_concurrency=settings.http_max_concurrency)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    allowed_origins = set(settings.cors_origins)

    @app.exception_handler(Exception)
    async def unhandled_exception(request: Request, exc: Exception) -> JSONResponse:
        # ServerErrorMiddleware sits outside CORS, so add the headers here for allowed origins.
        logger.exception("unhandled_error path=%s", request.url.path, exc_info=exc)
        headers: dict[str, str] = {}
        origin = request.headers.get("origin")
        if origin and origin in allowed_origins:
            headers = {"access-control-allow-origin": origin, "access-control-allow-credentials": "true", "vary": "Origin"}
        return JSONResponse({"detail": "Internal server error"}, status_code=500, headers=headers)
    app.include_router(health_router)
    app.include_router(bootstrap_router)
    app.include_router(patients_router)
    app.include_router(measurements_router)
    app.include_router(analytics_router)
    app.include_router(analysis_router)
    app.include_router(reports_router)
    app.include_router(settings_router)
    app.include_router(google_health_router)

    @app.get("/api/v1/meta")
    async def meta() -> dict[str, object]:
        return {
            "service": "family-health-monitor-backend",
            "timezone": settings.timezone,
            "google_health_enabled": resolve_credentials().enabled,
            "disclaimer": "Observations and trends only. Not a medical device.",
        }

    return app


app = create_app()
