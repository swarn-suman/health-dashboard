"""On-demand and scheduled report generation with Firestore metadata."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.database.firestore import get_db
from app.reporting.builder import build_report_lines
from app.reporting.pdf_generator import generate_simple_report_pdf

logger = logging.getLogger(__name__)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _patient_label(patient_id: str) -> str:
    db = get_db()
    if db is None:
        return patient_id
    snap = db.collection("patients").document(patient_id).get()
    if not snap.exists:
        return patient_id
    data = snap.to_dict() or {}
    return str(data.get("display_name") or patient_id)


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def list_report_metadata(patient_id: str, *, limit: int = 50) -> list[dict[str, Any]]:
    db = get_db()
    if db is None:
        return []
    limit = max(1, min(limit, 100))
    query = (
        db.collection("patients")
        .document(patient_id)
        .collection("reports")
        .order_by("created_at", direction="DESCENDING")
        .limit(limit)
    )
    out: list[dict[str, Any]] = []
    for doc in query.stream():
        data = doc.to_dict() or {}
        out.append(
            {
                "id": doc.id,
                "report_type": data.get("report_type"),
                "period_key": data.get("period_key"),
                "period_label": data.get("period_label"),
                "title": data.get("title"),
                "created_at": data.get("created_at"),
                "created_by": data.get("created_by"),
                "source": data.get("source"),
                "observation_count": data.get("observation_count", 0),
                "filename": data.get("filename"),
                "byte_size": data.get("byte_size"),
                "status": data.get("status") or "ready",
            }
        )
    return out


def get_report_metadata(patient_id: str, report_id: str) -> dict[str, Any] | None:
    db = get_db()
    if db is None:
        return None
    snap = db.collection("patients").document(patient_id).collection("reports").document(report_id).get()
    if not snap.exists:
        return None
    data = snap.to_dict() or {}
    return {
        "id": snap.id,
        "report_type": data.get("report_type"),
        "period_key": data.get("period_key"),
        "period_label": data.get("period_label"),
        "title": data.get("title"),
        "created_at": data.get("created_at"),
        "created_by": data.get("created_by"),
        "source": data.get("source"),
        "observation_count": data.get("observation_count", 0),
        "filename": data.get("filename"),
        "byte_size": data.get("byte_size"),
        "storage_path": data.get("storage_path"),
        "sha256": data.get("sha256"),
        "window_start": data.get("window_start"),
        "window_end": data.get("window_end"),
        "status": data.get("status") or "ready",
    }


def resolve_report_pdf_path(meta: dict[str, Any]) -> Path | None:
    storage = meta.get("storage_path")
    if not storage:
        return None
    path = Path(str(storage))
    if path.is_file():
        return path
    # Fall back to filename under configured storage when metadata path is stale
    from app.config import get_settings

    name = meta.get("filename") or path.name
    alt = Path(get_settings().report_storage_path) / str(name)
    return alt if alt.is_file() else None


async def generate_report(
    patient_id: str,
    *,
    report_type: str = "weekly",
    created_by: str | None = None,
    source: str = "on_demand",
) -> dict[str, Any]:
    label = await asyncio.to_thread(_patient_label, patient_id)
    built = await asyncio.to_thread(
        build_report_lines, patient_id, report_type=report_type, patient_label=label
    )
    report_id = f"{built['report_type']}-{built['period_key']}-{uuid.uuid4().hex[:8]}"
    path = await generate_simple_report_pdf(
        report_id=report_id,
        title=str(built["title"]),
        period_label=str(built["period_label"]),
        patient_label=label,
        lines=list(built["lines"]),
    )
    digest = await asyncio.to_thread(_file_sha256, path)
    meta = {
        "report_type": built["report_type"],
        "period_key": built["period_key"],
        "period_label": built["period_label"],
        "title": built["title"],
        "window_start": built["window_start"],
        "window_end": built["window_end"],
        "observation_count": built["observation_count"],
        "filename": path.name,
        "storage_path": str(path),
        "byte_size": path.stat().st_size,
        "sha256": digest,
        "created_at": _now(),
        "created_by": created_by,
        "source": source,
        "status": "ready",
        "patient_id": patient_id,
    }
    db = get_db()
    if db is not None:
        await asyncio.to_thread(
            db.collection("patients").document(patient_id).collection("reports").document(report_id).set,
            meta,
        )
        logger.info(
            "report_saved patient_id=%s report_id=%s type=%s source=%s",
            patient_id,
            report_id,
            built["report_type"],
            source,
        )
    else:
        logger.warning("report_metadata_skipped_no_firestore report_id=%s", report_id)

    return {
        "id": report_id,
        "report_type": meta["report_type"],
        "period_key": meta["period_key"],
        "period_label": meta["period_label"],
        "title": meta["title"],
        "created_at": meta["created_at"],
        "created_by": created_by,
        "source": source,
        "observation_count": meta["observation_count"],
        "filename": meta["filename"],
        "byte_size": meta["byte_size"],
        "status": "ready",
        "download_path": f"/api/v1/patients/{patient_id}/reports/{report_id}/download",
    }
