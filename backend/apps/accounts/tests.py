import pytest
from rest_framework.test import APIClient

# What a patient must give at sign-up (owner request 2026-12-22): phone, date of birth, gender.
PATIENT_SIGNUP = {"phone": "98765 43210", "patient": {"date_of_birth": "1995-05-01", "gender": "female"}}


@pytest.mark.django_db
def test_register_login_me():
    client = APIClient()
    res = client.post(
        "/api/auth/register/",
        {"email": "p@example.com", "password": "StrongPass!123", "first_name": "Pat", **PATIENT_SIGNUP},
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
    c.post("/api/auth/register/", {"email": "p@example.com", "password": "StrongPass!123", "first_name": "Pat",
                                   **PATIENT_SIGNUP}, format="json")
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


@pytest.mark.django_db
def test_a_patient_gives_their_profile_details_at_sign_up():
    """Owner request 2026-12-22: sign-up fills My Profile; phone, date of birth and gender are required."""
    from apps.accounts.models import PatientProfile, User

    c = APIClient()
    sign_up = lambda email, **data: c.post("/api/auth/register/", {"email": email, "password": "StrongPass!123",  # noqa: E731
                                                                   "first_name": "Nila", **data}, format="json")
    r = sign_up("n@example.com", phone="98765 43210", patient={
        "date_of_birth": "1990-02-03", "gender": "female", "address": "  Anna   Nagar, Chennai ", "blood_group": "O+",
        "height_cm": 160, "weight_kg": "55.5", "no_known_allergies": True, "conditions": ["diabetes"],
        "current_medicines": "Metformin 500", "emergency_contact_name": "Ravi", "emergency_contact_phone": "044 2345 6789"})
    assert r.status_code == 201, r.data
    p = PatientProfile.objects.get(user__email="n@example.com")
    assert (str(p.date_of_birth), p.gender, p.address, p.blood_group, p.height_cm) == ("1990-02-03", "female", "Anna Nagar, Chennai", "O+", 160)
    assert p.no_known_allergies and p.conditions == ["diabetes"] and p.emergency_contact_name == "Ravi"
    assert p.weight_updated_on is not None and p.user.phone == "98765 43210"

    # Only the required ones is enough.
    assert sign_up("m@example.com", phone="9876543210", patient={"date_of_birth": "1990-02-03", "gender": "male"}).status_code == 201
    # Missing or wrong: refused, and no account is made.
    r = sign_up("x@example.com")
    assert r.status_code == 400 and {"phone", "date_of_birth", "gender"} <= set(r.data)
    assert set(sign_up("x@example.com", phone="12", patient={"date_of_birth": "2999-01-01", "gender": "male"}).data) == {"phone", "date_of_birth"}
    assert "height_cm" in sign_up("x@example.com", **{**PATIENT_SIGNUP, "patient": {**PATIENT_SIGNUP["patient"], "height_cm": 5}}).data
    assert not User.objects.filter(email="x@example.com").exists()
    # Doctors don't answer patient questions.
    assert sign_up("d@example.com", role="doctor").status_code == 201
