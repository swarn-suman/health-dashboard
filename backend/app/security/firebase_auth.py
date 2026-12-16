"""Firebase ID token verification."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.config import get_settings

logger = logging.getLogger(__name__)
_bearer = HTTPBearer(auto_error=False)
_firebase_ready = False


@dataclass(frozen=True)
class AuthenticatedUser:
    uid: str
    email: str | None
    claims: dict[str, Any]


def init_firebase() -> None:
    global _firebase_ready
    settings = get_settings()
    if not settings.firebase_project_id:
        logger.warning("Firebase project id not configured; auth verification disabled")
        return
    try:
        import firebase_admin
        from firebase_admin import credentials

        if firebase_admin._apps:
            _firebase_ready = True
            return
        path = settings.firebase_service_account_path
        cred = credentials.Certificate(path)
        firebase_admin.initialize_app(cred, {"projectId": settings.firebase_project_id})
        _firebase_ready = True
        logger.info("Firebase Admin initialized for project %s", settings.firebase_project_id)
    except FileNotFoundError:
        logger.warning(
            "Firebase service account file missing at %s",
            settings.firebase_service_account_path,
        )
    except PermissionError:
        logger.error(
            "Firebase service account at %s is not readable by this process "
            "(seed with scripts/seed-firebase-secret.sh so mode is 0444)",
            settings.firebase_service_account_path,
        )
    except Exception:
        logger.exception("Firebase Admin initialization failed")


def require_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> AuthenticatedUser:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing bearer token")
    if not _firebase_ready:
        # Local/dev without credentials: reject in production, allow synthetic only in development
        settings = get_settings()
        if settings.app_env == "production":
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Auth unavailable")
        return AuthenticatedUser(uid="dev-user", email="dev@example.com", claims={})
    try:
        from firebase_admin import auth

        decoded = auth.verify_id_token(credentials.credentials)
    except Exception as exc:
        logger.info("Firebase token verification failed: %s", type(exc).__name__)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token") from exc

    from app.security.access import is_email_allowed

    email = decoded.get("email")
    if not is_email_allowed(email):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This Google account is not authorized for Family Health",
        )
    return AuthenticatedUser(
        uid=decoded["uid"],
        email=email,
        claims=decoded,
    )
