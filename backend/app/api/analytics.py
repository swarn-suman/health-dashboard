"""Patient analytics series for chart UI."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, Query

from app.analytics.series import build_analytics
from app.security.firebase_auth import AuthenticatedUser, require_user
from app.security.permissions import assert_patient_access

router = APIRouter(prefix="/api/v1/patients/{patient_id}/analytics", tags=["analytics"])


@router.get("")
async def get_analytics(
    patient_id: str,
    days: int = Query(default=14, ge=1, le=90),
    user: AuthenticatedUser = Depends(require_user),
) -> dict[str, Any]:
    assert_patient_access(user, patient_id, role="viewer")
    # Firestore queries are blocking — keep the event loop free for /health and other requests.
    return await asyncio.to_thread(build_analytics, patient_id, days=days)
