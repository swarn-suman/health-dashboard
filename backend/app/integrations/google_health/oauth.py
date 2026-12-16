"""Google Health OAuth (separate from MCP OAuth). Credentials from Settings UI or env."""

from __future__ import annotations

import base64
import hashlib
import logging
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode

import httpx

from app.integrations.google_health.credentials import resolve_credentials
from app.security.encryption import decrypt_secret, encrypt_secret

logger = logging.getLogger(__name__)

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"

# Google Health scopes must not be mixed with other Google scopes (e.g. drive.file).
# Do not set include_granted_scopes=true — prior grants get unioned and OAuth returns
# "scopes that cannot be requested together".
READ_SCOPES = [
    "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
    "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
    "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
]


def google_health_enabled(patient_id: str | None = None) -> bool:
    return resolve_credentials(patient_id).enabled


def new_oauth_state() -> str:
    return secrets.token_urlsafe(24)


def new_pkce_pair() -> tuple[str, str]:
    """Return (code_verifier, code_challenge) for S256 PKCE."""
    verifier = secrets.token_urlsafe(64)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def build_authorization_url(
    *,
    patient_id: str,
    redirect_uri: str | None = None,
    state: str,
    code_challenge: str,
) -> str:
    creds = resolve_credentials(patient_id)
    if not creds.client_id or not creds.client_secret:
        raise RuntimeError("Google Health OAuth client credentials are not configured for this member")
    params = {
        "client_id": creds.client_id,
        "redirect_uri": redirect_uri or creds.redirect_uri,
        "response_type": "code",
        "access_type": "offline",
        # Fresh consent each connect so we get a refresh token without inheriting
        # unrelated prior scopes from this OAuth client.
        "prompt": "consent",
        "scope": " ".join(READ_SCOPES),
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
    }
    return f"{AUTH_URL}?{urlencode(params)}"


async def exchange_authorization_code(
    *,
    patient_id: str,
    code: str,
    code_verifier: str,
    redirect_uri: str | None = None,
) -> dict[str, Any]:
    creds = resolve_credentials(patient_id)
    if not creds.client_id or not creds.client_secret:
        raise RuntimeError("Google Health OAuth client credentials are incomplete")
    data = {
        "grant_type": "authorization_code",
        "code": code,
        "client_id": creds.client_id,
        "client_secret": creds.client_secret,
        "redirect_uri": redirect_uri or creds.redirect_uri,
        "code_verifier": code_verifier,
    }
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.post(TOKEN_URL, data=data)
        if res.status_code >= 400:
            logger.warning("google_token_exchange_failed status=%s body=%s", res.status_code, res.text[:300])
            raise RuntimeError(f"Token exchange failed ({res.status_code})")
        return res.json()


async def refresh_access_token(*, patient_id: str, refresh_token: str) -> dict[str, Any]:
    creds = resolve_credentials(patient_id)
    if not creds.client_id or not creds.client_secret:
        raise RuntimeError("Google Health OAuth client credentials are incomplete")
    data = {
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
        "client_id": creds.client_id,
        "client_secret": creds.client_secret,
    }
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.post(TOKEN_URL, data=data)
        if res.status_code >= 400:
            logger.warning("google_token_refresh_failed status=%s body=%s", res.status_code, res.text[:300])
            raise RuntimeError(f"Token refresh failed ({res.status_code})")
        return res.json()


def token_expiry_iso(expires_in: int | None) -> str:
    seconds = int(expires_in or 3600) - 60
    return (datetime.now(timezone.utc) + timedelta(seconds=max(seconds, 60))).isoformat()


def encrypt_token(value: str) -> str:
    return encrypt_secret(value)


def decrypt_token(value: str) -> str:
    return decrypt_secret(value)
