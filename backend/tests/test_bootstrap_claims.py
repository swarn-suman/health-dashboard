from app.security.authorization import is_family_owner
from app.security.firebase_auth import AuthenticatedUser


def test_owner_claim_detected():
    user = AuthenticatedUser(
        uid="u1",
        email="owner@example.com",
        claims={"patients": {"primary": "owner"}},
    )
    assert is_family_owner(user) is True


def test_viewer_not_owner():
    user = AuthenticatedUser(
        uid="u2",
        email="viewer@example.com",
        claims={"patients": {"primary": "viewer"}},
    )
    assert is_family_owner(user) is False


def test_admin_claim_is_owner():
    user = AuthenticatedUser(uid="u3", email="a@example.com", claims={"admin": True})
    assert is_family_owner(user) is True
