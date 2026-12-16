"""Authorization helpers for admin/owner-only routes."""

from __future__ import annotations

from fastapi import Depends, HTTPException, status

from app.security.firebase_auth import AuthenticatedUser, require_user


def is_family_owner(user: AuthenticatedUser) -> bool:
    if user.claims.get("admin") is True:
        return True
    patients = user.claims.get("patients")
    if isinstance(patients, dict):
        return any(role == "owner" for role in patients.values())
    # Development synthetic user is treated as owner for local settings flows.
    return user.uid == "dev-user"


def require_owner(user: AuthenticatedUser = Depends(require_user)) -> AuthenticatedUser:
    if not is_family_owner(user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Owner access required to manage integrations",
        )
    return user
