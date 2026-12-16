"""Authenticated Settings API — Google Health credentials can be added later in-app."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from app.integrations.google_health import credentials as gh_creds
from app.notifications import resend_settings as resend_creds
from app.security import members as family_members
from app.security.access import allowed_emails, save_allowed_emails
from app.security.authorization import require_owner
from app.security.firebase_auth import AuthenticatedUser

router = APIRouter(prefix="/api/v1/settings", tags=["settings"])


class GoogleHealthSettingsUpdate(BaseModel):
    patient_id: str = Field(min_length=1, max_length=120)
    client_id: str = Field(min_length=8, max_length=256)
    client_secret: str | None = Field(default=None, max_length=256)
    redirect_uri: str | None = Field(default=None, max_length=512)
    enabled: bool | None = None


class GoogleHealthClear(BaseModel):
    patient_id: str = Field(min_length=1, max_length=120)


class AccessEmailsUpdate(BaseModel):
    emails: list[str] = Field(min_length=1, max_length=50)


class MemberCreate(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    role: str = Field(default="caregiver", pattern="^(caregiver|viewer)$")


class MemberDelete(BaseModel):
    email: str = Field(min_length=3, max_length=320)


class ResendSettingsUpdate(BaseModel):
    api_key: str | None = Field(default=None, max_length=256)
    from_email: str = Field(min_length=3, max_length=320)
    enabled: bool | None = None


@router.get("/access")
def get_access_settings(
    _user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    return {"emails": sorted(allowed_emails())}


@router.put("/access")
def put_access_settings(
    body: AccessEmailsUpdate,
    _user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    try:
        emails = save_allowed_emails(body.emails)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return {"emails": emails}


@router.get("/members")
def get_members(
    _user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    try:
        return {"members": family_members.list_members()}
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.post("/members")
def post_member(
    body: MemberCreate,
    _user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    try:
        member = family_members.add_member(body.email, role=body.role)  # type: ignore[arg-type]
        return {"member": member, "members": family_members.list_members()}
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.delete("/members")
def delete_member(
    body: MemberDelete,
    _user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    try:
        result = family_members.remove_member(body.email)
        return {**result, "members": family_members.list_members()}
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.get("/integrations/google-health")
def get_google_health_settings(
    patient_id: str,
    _user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    return gh_creds.public_status(patient_id)


@router.put("/integrations/google-health")
def put_google_health_settings(
    body: GoogleHealthSettingsUpdate,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    try:
        return gh_creds.save_credentials(
            patient_id=body.patient_id,
            client_id=body.client_id,
            client_secret=body.client_secret,
            redirect_uri=body.redirect_uri,
            enabled=body.enabled,
            updated_by=user.uid,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.delete("/integrations/google-health")
def delete_google_health_settings(
    body: GoogleHealthClear,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    try:
        return gh_creds.clear_credentials(patient_id=body.patient_id, updated_by=user.uid)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.get("/integrations/resend")
def get_resend_settings(
    _user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    return resend_creds.public_status()


@router.put("/integrations/resend")
def put_resend_settings(
    body: ResendSettingsUpdate,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    try:
        return resend_creds.save_credentials(
            api_key=body.api_key,
            from_email=body.from_email,
            enabled=body.enabled,
            updated_by=user.uid,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.delete("/integrations/resend")
def delete_resend_settings(
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    try:
        return resend_creds.clear_credentials(updated_by=user.uid)
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


class AlertSettingsUpdate(BaseModel):
    enabled: bool | None = None
    min_level: str | None = Field(default=None, pattern="^(attention|urgent)$")
    include_values: bool | None = None
    muted_emails: list[str] | None = Field(default=None, max_length=50)


def _alert_settings_view() -> dict:
    from app.alerts.config import load_config, recipients

    cfg = load_config()
    return {
        **cfg.public(),
        "recipients": recipients(cfg),
        "email_ready": resend_creds.public_status()["enabled"],
    }


@router.get("/alerts")
def get_alert_settings(
    _user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    return _alert_settings_view()


@router.put("/alerts")
def put_alert_settings(
    body: AlertSettingsUpdate,
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    from app.alerts.config import save_config

    try:
        save_config(
            enabled=body.enabled,
            min_level=body.min_level,
            include_values=body.include_values,
            muted_emails=body.muted_emails,
            updated_by=user.uid,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return _alert_settings_view()


@router.post("/alerts/test")
def post_alert_test(
    user: AuthenticatedUser = Depends(require_owner),
) -> dict:
    """Send a sample alert to the signed-in owner only, to confirm Resend works."""
    from datetime import datetime, timezone

    from app.alerts.engine import Finding
    from app.alerts.config import load_config
    from app.alerts.notify import build_message, send_to_recipients
    from app.alerts.state import Decision
    from app.config import get_settings

    if not user.email:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Your account has no email address")
    if not resend_creds.public_status()["enabled"]:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Resend is not configured and enabled")
    sample = Finding(
        key="test", level="attention", group="live", metric="test",
        title="Test alert", detail="This is a test. Real alerts list the reading, the limit and the time.",
        observed_at=datetime.now(timezone.utc),
    )
    msg = build_message(
        patient_name="Test (no real data)", patient_id="primary", decisions=[Decision(sample, "new")],
        app_base_url=get_settings().app_base_url, include_values=load_config().include_values,
    )
    return {"result": send_to_recipients(msg, [user.email])}
