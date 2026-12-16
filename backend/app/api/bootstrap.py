"""One-time family owner bootstrap after first Firebase sign-in."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from app.database.firestore import get_db
from app.security.family import FAMILY_ID, PRIMARY_PATIENT_ID
from app.security.firebase_auth import AuthenticatedUser, require_user

router = APIRouter(prefix="/api/v1/bootstrap", tags=["bootstrap"])

BOOTSTRAP_DOC = ("app_config", "bootstrap")


class BootstrapOwnerResponse(BaseModel):
    already_bootstrapped: bool
    owner_uid: str
    patient_id: str = PRIMARY_PATIENT_ID
    claims: dict[str, object]
    message: str


def _bootstrap_ref():
    db = get_db()
    if db is None:
        return None
    return db.collection(BOOTSTRAP_DOC[0]).document(BOOTSTRAP_DOC[1])


@router.get("/status")
def bootstrap_status(_user: AuthenticatedUser = Depends(require_user)) -> dict:
    ref = _bootstrap_ref()
    if ref is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Firestore unavailable")
    snap = ref.get()
    data = snap.to_dict() if snap.exists else {}
    return {
        "bootstrapped": bool(data.get("owner_uid")),
        "owner_uid": data.get("owner_uid"),
        "patient_id": data.get("patient_id", PRIMARY_PATIENT_ID),
        "caller_is_owner": bool(
            _user.claims.get("admin") is True
            or (isinstance(_user.claims.get("patients"), dict) and "owner" in _user.claims["patients"].values())
        ),
    }


def _owner_claims() -> dict[str, object]:
    return {
        "admin": True,
        "patients": {PRIMARY_PATIENT_ID: "owner"},
    }


@router.post("/owner", response_model=BootstrapOwnerResponse)
def bootstrap_owner(user: AuthenticatedUser = Depends(require_user)) -> BootstrapOwnerResponse:
    """First allowlisted signed-in user becomes family owner for patient `primary`.

    Sets Firebase custom claims so subsequent ID tokens authorize Settings and patient APIs.
    """
    ref = _bootstrap_ref()
    db = get_db()
    if ref is None or db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Firestore unavailable")

    existing = ref.get()
    if existing.exists and existing.to_dict().get("owner_uid"):
        owner_uid = existing.to_dict()["owner_uid"]
        if owner_uid != user.uid:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Family already bootstrapped by another account",
            )
        claims = _owner_claims()
        return BootstrapOwnerResponse(
            already_bootstrapped=True,
            owner_uid=owner_uid,
            claims=claims,
            message="Already owner — refresh your ID token if claims are missing",
        )

    try:
        from firebase_admin import auth

        claims = _owner_claims()
        auth.set_custom_user_claims(user.uid, claims)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Failed to set custom claims: {type(exc).__name__}",
        ) from exc

    now = datetime.now(timezone.utc).isoformat()
    db.collection("patients").document(PRIMARY_PATIENT_ID).set(
        {
            "display_name": "Primary patient",
            "relationship": "self",
            "timezone": "Asia/Kolkata",
            "family_id": FAMILY_ID,
            "created_at": now,
            "created_by": user.uid,
        },
        merge=True,
    )
    db.collection("users").document(user.uid).set(
        {
            "email": user.email,
            "role": "owner",
            "patients": {PRIMARY_PATIENT_ID: "owner"},
            "updated_at": now,
        },
        merge=True,
    )
    ref.set(
        {
            "owner_uid": user.uid,
            "owner_email": user.email,
            "patient_id": PRIMARY_PATIENT_ID,
            "bootstrapped_at": now,
        },
        merge=True,
    )
    if user.email:
        try:
            from app.security.members import upsert_owner_member

            upsert_owner_member(user.email, user.uid)
        except Exception:
            pass

    return BootstrapOwnerResponse(
        already_bootstrapped=False,
        owner_uid=user.uid,
        claims=claims,
        message="Owner bootstrap complete — sign out/in or force-refresh the ID token",
    )


@router.post("/session")
async def ensure_session(user: AuthenticatedUser = Depends(require_user)) -> dict:
    """Login handshake: allowlisted users only; auto-claims owner on first use."""
    ref = _bootstrap_ref()
    if ref is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Firestore unavailable")

    snap = ref.get()
    data = snap.to_dict() if snap.exists else {}
    bootstrapped = bool(data.get("owner_uid"))
    if not bootstrapped:
        result = await bootstrap_owner(user)
        return {
            "authorized": True,
            "bootstrapped": True,
            "owner_uid": result.owner_uid,
            "caller_is_owner": True,
            "message": result.message,
            "needs_token_refresh": True,
        }

    owner_uid = data.get("owner_uid")
    caller_is_owner = owner_uid == user.uid or bool(
        user.claims.get("admin") is True
        or (isinstance(user.claims.get("patients"), dict) and "owner" in user.claims["patients"].values())
    )

    # Apply pending caregiver/viewer invite for allowlisted members.
    if not caller_is_owner:
        from app.security.members import apply_pending_invite

        applied = apply_pending_invite(user.email, user.uid)
        if applied and applied.get("needs_token_refresh"):
            return {
                "authorized": True,
                "bootstrapped": True,
                "owner_uid": owner_uid,
                "caller_is_owner": False,
                "message": f"Joined as {applied.get('role')}",
                "needs_token_refresh": True,
            }

    # Re-assert owner claims if this is the recorded owner but claims are missing.
    if owner_uid == user.uid and not caller_is_owner:
        try:
            from firebase_admin import auth

            auth.set_custom_user_claims(user.uid, _owner_claims())
            caller_is_owner = True
            return {
                "authorized": True,
                "bootstrapped": True,
                "owner_uid": owner_uid,
                "caller_is_owner": True,
                "message": "Owner claims restored — refresh your session",
                "needs_token_refresh": True,
            }
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=f"Failed to restore claims: {type(exc).__name__}",
            ) from exc

    return {
        "authorized": True,
        "bootstrapped": True,
        "owner_uid": owner_uid,
        "caller_is_owner": caller_is_owner,
        "message": "Signed in",
        "needs_token_refresh": False,
    }


class CaregiverInvite(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    role: str = Field(default="caregiver", pattern="^(caregiver|viewer)$")


@router.post("/caregiver")
def invite_caregiver(
    body: CaregiverInvite,
    user: AuthenticatedUser = Depends(require_user),
) -> dict:
    """Attach caregiver/viewer claims for an existing Firebase user by email (owner only)."""
    patients = user.claims.get("patients") or {}
    if user.claims.get("admin") is not True and (
        not isinstance(patients, dict) or "owner" not in patients.values()
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Owner required")

    email = body.email.strip().lower()
    try:
        from firebase_admin import auth

        from app.security.access import allowed_emails, save_allowed_emails

        target = auth.get_user_by_email(email)
        existing = dict(target.custom_claims or {})
        patient_map = dict(existing.get("patients") or {})
        patient_map[PRIMARY_PATIENT_ID] = body.role
        existing["patients"] = patient_map
        auth.set_custom_user_claims(target.uid, existing)
        save_allowed_emails(allowed_emails() | {email})
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Could not update caregiver: {type(exc).__name__}",
        ) from exc

    return {"uid": target.uid, "email": target.email, "patients": patient_map}
