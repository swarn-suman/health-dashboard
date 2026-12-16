"""Google Health OAuth connect + sync endpoints."""

from __future__ import annotations

import asyncio
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from app.config import get_settings
from app.integrations.google_health import client as gh_client
from app.integrations.google_health import oauth as gh_oauth
from app.integrations.google_health import sync as gh_sync
from app.integrations.google_health import tokens as gh_tokens
from app.integrations.google_health.credentials import resolve_credentials
from app.security.authorization import require_owner
from app.security.firebase_auth import AuthenticatedUser, require_user
from app.security.permissions import assert_patient_access

router = APIRouter(prefix="/api/v1/integrations/google-health", tags=["google-health"])


class ConnectBody(BaseModel):
    patient_id: str = Field(min_length=1, max_length=120)


class SyncBody(BaseModel):
    patient_id: str = Field(min_length=1, max_length=120)
    days: int = Field(default=7, ge=1, le=30)


@router.get("/status")
async def connection_status(
    patient_id: str = Query(min_length=1, max_length=120),
    user: AuthenticatedUser = Depends(require_user),
) -> dict:
    assert_patient_access(user, patient_id, role="viewer")
    return await asyncio.to_thread(gh_tokens.public_connection_status, patient_id)


@router.post("/connect")
def start_connect(
    body: ConnectBody,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    """Start OAuth for a family member's Google Health / Fitbit account."""
    creds = resolve_credentials(body.patient_id)
    if not creds.client_id or not creds.client_secret:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Save Google OAuth Client ID and secret for this member in Settings first",
        )
    state = gh_oauth.new_oauth_state()
    verifier, challenge = gh_oauth.new_pkce_pair()
    redirect_uri = creds.redirect_uri
    try:
        gh_tokens.save_pending_oauth(
            patient_id=body.patient_id,
            state=state,
            code_verifier=verifier,
            redirect_uri=redirect_uri,
            requested_by=user.uid,
        )
        url = gh_oauth.build_authorization_url(
            patient_id=body.patient_id,
            redirect_uri=redirect_uri,
            state=state,
            code_challenge=challenge,
        )
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return {
        "authorization_url": url,
        "patient_id": body.patient_id,
        "member_name": creds.member_name,
        "message": "Open the authorization URL, sign in as the member's Google Health account, and approve access.",
    }


@router.get("/callback")
async def oauth_callback(
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    """OAuth redirect target — exchanges code and returns user to Settings."""
    settings = get_settings()
    base = settings.app_base_url.rstrip("/")
    dest = f"{base}/settings/"

    def _redirect(**params: str) -> RedirectResponse:
        qs = urlencode(params)
        return RedirectResponse(url=f"{dest}?{qs}", status_code=302)

    if error:
        return _redirect(gh="error", message=error)
    if not code or not state:
        return _redirect(gh="error", message="Missing OAuth code or state")

    pending = gh_tokens.consume_pending_oauth(state)
    if not pending:
        return _redirect(gh="error", message="OAuth state expired or invalid — try Connect again")

    patient_id = pending["patient_id"]
    try:
        token = await gh_oauth.exchange_authorization_code(
            patient_id=patient_id,
            code=code,
            code_verifier=pending["code_verifier"],
            redirect_uri=pending.get("redirect_uri"),
        )
        access = token.get("access_token")
        if not access:
            return _redirect(gh="error", message="No access token from Google", patient_id=patient_id)
        identity = None
        try:
            identity = await gh_client.get_identity(access)
        except Exception:
            identity = None
        gh_tokens.save_user_tokens(
            patient_id=patient_id,
            access_token=access,
            refresh_token=token.get("refresh_token"),
            expires_in=token.get("expires_in"),
            scope=token.get("scope"),
            identity=identity,
        )
    except Exception as exc:
        return _redirect(gh="error", message=str(exc)[:240], patient_id=patient_id)

    return _redirect(gh="connected", patient_id=patient_id)


@router.post("/sync")
async def sync_now(
    body: SyncBody,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    assert_patient_access(user, body.patient_id, role="owner")
    result = await gh_sync.sync_patient(body.patient_id, days=body.days)
    if result.get("status") == "error" and result.get("reason") in {"not_connected", "account_not_linked"}:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=result.get("message") or "Sync failed")
    if result.get("status") == "skipped":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Enable Google Health sync for this member in Settings first",
        )
    return result


class SyncAllBody(BaseModel):
    days: int = Field(default=2, ge=1, le=30)


@router.post("/sync-all")
async def sync_all_now(
    body: SyncAllBody | None = None,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    """Owner-triggered sync for every enabled + connected family member."""
    days = body.days if body else 2
    return await gh_sync.sync_all_connected(days=days)
