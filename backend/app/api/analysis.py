"""Export observation prompts for external ChatGPT analysis (no MCP)."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status

from app.database.firestore import get_db
from app.reporting.chatgpt_prompt import build_chatgpt_analysis_prompt
from app.security.firebase_auth import AuthenticatedUser, require_user
from app.security.permissions import assert_patient_access

router = APIRouter(prefix="/api/v1/patients/{patient_id}/analysis", tags=["analysis"])


def _patient_label(patient_id: str) -> str:
    db = get_db()
    if db is None:
        return patient_id
    snap = db.collection("patients").document(patient_id).get()
    if not snap.exists:
        return patient_id
    data = snap.to_dict() or {}
    return str(data.get("display_name") or patient_id)


@router.get("/chatgpt-prompt")
async def chatgpt_analysis_prompt(
    patient_id: str,
    user: AuthenticatedUser = Depends(require_user),
) -> dict[str, Any]:
    """Return a copy-paste ChatGPT prompt built from stored observations only."""
    assert_patient_access(user, patient_id, role="viewer")
    try:
        label = await asyncio.to_thread(_patient_label, patient_id)
        return await asyncio.to_thread(
            build_chatgpt_analysis_prompt,
            patient_id,
            patient_label=label,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Could not build analysis prompt: {exc}",
        ) from exc
