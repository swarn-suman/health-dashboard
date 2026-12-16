"""Append-only audit events. Never log raw health measurement values."""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

logger = logging.getLogger("audit")


def audit_event(
    action: str,
    *,
    actor_uid: str | None = None,
    patient_id: str | None = None,
    resource: str | None = None,
    outcome: str = "success",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    event = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "action": action,
        "actor_uid": actor_uid,
        "patient_id": patient_id,
        "resource": resource,
        "outcome": outcome,
        "metadata": metadata or {},
    }
    # Structured log without PHI values
    logger.info(
        "audit action=%s outcome=%s actor=%s patient=%s resource=%s",
        action,
        outcome,
        actor_uid,
        patient_id,
        resource,
    )
    return event
