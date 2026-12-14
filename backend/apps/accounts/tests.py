import pytest
from rest_framework.test import APIClient


@pytest.mark.django_db
def test_register_login_me():
    client = APIClient()
    res = client.post(
        "/api/auth/register/",
        {"email": "p@example.com", "password": "StrongPass!123", "first_name": "Pat"},
        format="json",
    )
    assert res.status_code == 201
    assert res.data["role"] == "patient"

    res = client.post(
        "/api/auth/login/", {"email": "p@example.com", "password": "StrongPass!123"}, format="json"
    )
    assert res.status_code == 200
    assert res.data["user"]["role"] == "patient"

    client.credentials(HTTP_AUTHORIZATION=f"Bearer {res.data['access']}")
    res = client.get("/api/auth/me/")
    assert res.status_code == 200
    assert res.data["email"] == "p@example.com"


@pytest.mark.django_db
def test_login_with_the_wrong_role_looks_like_a_wrong_password():
    """Owner request 2026-12-14: the login answer never reveals what kind of account an email belongs to."""
    c = APIClient()
    c.post("/api/auth/register/", {"email": "p@example.com", "password": "StrongPass!123", "first_name": "Pat"},
           format="json")
    login = lambda **extra: c.post("/api/auth/login/", {"email": "p@example.com", **extra}, format="json")

    wrong_role = login(password="StrongPass!123", role="doctor")
    wrong_password = login(password="not-the-password", role="patient")
    assert wrong_role.status_code == wrong_password.status_code == 401
    assert wrong_role.data == wrong_password.data  # the same words, no role, no tokens
    assert "patient" not in str(wrong_role.data) and "access" not in wrong_role.data

    ok = login(password="StrongPass!123", role="patient")
    assert ok.status_code == 200 and ok.data["user"]["role"] == "patient"
    assert login(password="StrongPass!123").status_code == 200  # no role given (sign-up, scripts): as before


@pytest.mark.django_db
@pytest.mark.parametrize("role", ["admin", "hospital"])  # hospitals sign up through register-hospital only
def test_cannot_register_as_admin(role):
    res = APIClient().post(
        "/api/auth/register/",
        {"email": "a@example.com", "password": "StrongPass!123", "role": role},
        format="json",
    )
    assert res.status_code == 400
