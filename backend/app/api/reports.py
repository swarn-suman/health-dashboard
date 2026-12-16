"""On-demand PDF report generation and download."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.reporting.service import (
    generate_report,
    get_report_metadata,
    list_report_metadata,
    resolve_report_pdf_path,
)
from app.security.firebase_auth import AuthenticatedUser, require_user
from app.security.permissions import assert_patient_access

router = APIRouter(prefix="/api/v1/patients/{patient_id}/reports", tags=["reports"])


class ReportGenerateRequest(BaseModel):
    report_type: Literal["daily", "weekly", "monthly"] = Field(default="weekly")


@router.get("")
def list_reports(
    patient_id: str,
    limit: int = Query(default=30, ge=1, le=100),
    user: AuthenticatedUser = Depends(require_user),
) -> dict[str, Any]:
    assert_patient_access(user, patient_id, role="viewer")
    reports = list_report_metadata(patient_id, limit=limit)
    return {"patient_id": patient_id, "reports": reports, "count": len(reports)}


@router.post("")
async def create_report(
    patient_id: str,
    body: ReportGenerateRequest,
    user: AuthenticatedUser = Depends(require_user),
) -> dict[str, Any]:
    assert_patient_access(user, patient_id, role="caregiver")
    try:
        report = await generate_report(
            patient_id,
            report_type=body.report_type,
            created_by=user.email or user.uid,
            source="on_demand",
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Report generation failed: {exc}",
        ) from exc
    return {"patient_id": patient_id, "report": report, "message": "Report ready to download."}


@router.get("/{report_id}")
def get_report(
    patient_id: str,
    report_id: str,
    user: AuthenticatedUser = Depends(require_user),
) -> dict[str, Any]:
    assert_patient_access(user, patient_id, role="viewer")
    meta = get_report_metadata(patient_id, report_id)
    if meta is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")
    # Never expose absolute storage paths to the client
    meta.pop("storage_path", None)
    meta.pop("sha256", None)
    return {"patient_id": patient_id, "report": meta}


@router.get("/{report_id}/download")
def download_report(
    patient_id: str,
    report_id: str,
    user: AuthenticatedUser = Depends(require_user),
) -> FileResponse:
    assert_patient_access(user, patient_id, role="viewer")
    meta = get_report_metadata(patient_id, report_id)
    if meta is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")
    path = resolve_report_pdf_path(meta)
    if path is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report file missing on server")
    filename = str(meta.get("filename") or path.name)
    return FileResponse(
        path=path,
        media_type="application/pdf",
        filename=filename,
        content_disposition_type="attachment",
    )
