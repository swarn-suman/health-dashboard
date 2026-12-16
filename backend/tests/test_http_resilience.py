import asyncio

import httpx
import pytest
from fastapi import APIRouter

from app.main import ConcurrencyLimitMiddleware, create_app

ORIGIN = "https://health.saketsuman.com"


def _app(monkeypatch):
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", ORIGIN)
    from app.config import get_settings

    get_settings.cache_clear()
    app = create_app()
    router = APIRouter()

    @router.get("/boom")
    async def boom():
        raise RuntimeError("kaboom")

    app.include_router(router)
    return app


@pytest.mark.asyncio
async def test_unhandled_error_carries_cors_headers(monkeypatch):
    app = _app(monkeypatch)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as client:
        res = await client.get("/boom", headers={"Origin": ORIGIN})
    assert res.status_code == 500
    assert res.headers["access-control-allow-origin"] == ORIGIN


@pytest.mark.asyncio
async def test_busy_response_carries_cors_headers(monkeypatch):
    app = _app(monkeypatch)
    # Exhaust the limiter by holding every slot.
    limiter = app.middleware_stack = app.build_middleware_stack()
    while not isinstance(limiter, ConcurrencyLimitMiddleware):
        limiter = limiter.app
    for _ in range(limiter._semaphore._value):
        await limiter._semaphore.acquire()

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as client:
        res = await asyncio.wait_for(client.get("/api/v1/meta", headers={"Origin": ORIGIN}), 10)
        health = await client.get("/health")
    assert res.status_code == 503
    assert res.headers["access-control-allow-origin"] == ORIGIN
    assert health.status_code == 200
