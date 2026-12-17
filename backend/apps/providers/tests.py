"""Labs and pharmacies, Step 1 (owner request 2026-11-30): sign-up, connection, profile, employees, roles."""

import pytest
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from rest_framework.test import APIClient

from apps.chatbot import roles
from apps.hospitals.models import Hospital
from apps.notifications.models import Notification

from .models import Provider, ProviderAccount, ProviderConnectionRequest, ProviderStaff

User = get_user_model()
STRONG = "Blue-Tiger-42!"
SIGNUP = "/api/auth/register-provider/"


def signup(**overrides):
    body = {"kind": "lab", "email": "Desk@CityLab.example", "password": STRONG, "name": "  City   Diagnostics ",
            "city": "chennai", "phone": "044 2222"}
    return APIClient().post(SIGNUP, {**body, **overrides}, format="json")


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def make(kind="lab", name="City Diagnostics", email=None):
    email = email or f"{kind}.{name.split()[0].lower()}@example.com"
    p = Provider.objects.create(kind=kind, name=name, city="Chennai", email=email)
    user = User.objects.create_user(email, "pw", role=kind, first_name=name)
    ProviderAccount.objects.create(user=user, provider=p)
    return p, user


def staff_body(**overrides):
    return {"kind": "lab_technician", "full_name": "Priya", "join_date": "2026-01-05", "monthly_salary": "22000",
            **overrides}


@pytest.mark.django_db
@pytest.mark.parametrize("kind", ["lab", "pharmacy"])
def test_a_lab_or_pharmacy_signs_up_and_gets_a_private_workspace(kind):
    r = signup(kind=kind)
    assert r.status_code == 201, r.json()
    assert r.json()["role"] == kind

    user = User.objects.get(email="desk@citylab.example")
    p = user.provider_account.provider
    assert (user.role, user.is_superuser, user.is_staff, user.first_name) == (kind, False, False, "City Diagnostics")
    assert (p.kind, p.name, p.city, p.phone, p.is_approved, p.approved_at) == (kind, "City Diagnostics", "Chennai",
                                                                              "044 2222", False, None)
    assert p.location is None and not p.location_verified  # never an invented pin

    c = APIClient()
    token = c.post("/api/auth/login/", {"email": "desk@citylab.example", "password": STRONG}, format="json").json()["access"]
    c.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    me = c.get("/api/auth/me/").json()
    assert me["provider"] == {"id": p.id, "kind": kind, "name": "City Diagnostics", "is_approved": False}
    assert me["admin_hospital"] is None and me["patient_id"] is None
    assert c.get("/api/provider/overview/").json()["connected"] is False


@pytest.mark.django_db
def test_signup_checks_its_input():
    assert signup(kind="hospital").status_code == 400  # hospitals have their own form
    assert signup(name="ab").status_code == 400
    assert signup(password="123").status_code == 400
    assert signup().status_code == 201
    assert signup(email="desk@citylab.example").json() == {"email": ["An account with this email already exists."]}
    # The normal sign-up never hands out these roles.
    r = APIClient().post("/api/auth/register/", {"email": "x@example.com", "password": STRONG, "first_name": "X",
                                                "role": "lab"}, format="json")
    assert r.status_code == 400


@pytest.mark.django_db
def test_only_lab_and_pharmacy_accounts_reach_the_provider_pages():
    lab, lab_user = make("lab")
    patient = User.objects.create_user("pat@example.com", "pw")
    hospital_user = User.objects.create_user("h@example.com", "pw", role="hospital")
    boss = User.objects.create_superuser("boss@example.com", "pw")
    for who in (patient, hospital_user, boss):
        assert client_for(who).get("/api/provider/overview/").status_code == 403
    assert APIClient().get("/api/provider/overview/").status_code == 401
    assert client_for(lab_user).get("/api/provider/overview/").status_code == 200
    # A lab login whose link points at a pharmacy (bad data) gets nothing.
    pharmacy = Provider.objects.create(kind="pharmacy", name="Odd Pharmacy", city="Chennai", email="odd@example.com")
    odd = User.objects.create_user("odd@example.com", "pw", role="lab")
    ProviderAccount.objects.create(user=odd, provider=pharmacy)
    assert client_for(odd).get("/api/provider/overview/").status_code == 403
    # Lab and pharmacy accounts can't open hospital or platform pages, or patient records.
    assert client_for(lab_user).get("/api/hospital-admin/overview/").status_code == 403
    assert client_for(lab_user).get("/api/platform/overview/").status_code == 403
    assert client_for(lab_user).get("/api/records/patients/P123456/").status_code == 403


@pytest.mark.django_db
def test_connection_request_approve_and_disconnect(django_capture_on_commit_callbacks):
    from apps.verification.testing import give_documents

    lab, lab_user = make("lab")
    give_documents(lab)  # the documents a request needs (2026-12-04)
    boss = User.objects.create_superuser("boss@example.com", "pw")
    c, admin = client_for(lab_user), client_for(boss)

    assert c.post("/api/provider/connection/", {"address": "x", "phone": ""}, format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post("/api/provider/connection/", {"address": "4 Lake Road, Anna Nagar", "phone": "044 1234",
                                                 "message": "NABL accredited"}, format="json")
    assert r.status_code == 201, r.json()
    assert Notification.objects.filter(user=boss, kind="provider_connect_request").count() == 1
    assert c.post("/api/provider/connection/", {"address": "4 Lake Road", "phone": "044"}, format="json").json() == \
        {"detail": "Your request is already waiting for MediConnect."}

    listed = admin.get("/api/platform/provider-requests/?status=pending&kind=lab").json()
    assert [(x["provider_name"], x["provider_kind"], x["message"]) for x in listed] == \
        [("City Diagnostics", "lab", "NABL accredited")]
    assert admin.get("/api/platform/provider-requests/?kind=pharmacy").json() == []
    # The hospital list doesn't mix them in.
    assert admin.get("/api/platform/connection-requests/").json() == []

    rid = listed[0]["id"]
    assert client_for(lab_user).post(f"/api/platform/provider-requests/{rid}/approve/").status_code == 403
    with django_capture_on_commit_callbacks(execute=True):
        assert admin.post(f"/api/platform/provider-requests/{rid}/approve/", {}, format="json").status_code == 200
    lab.refresh_from_db()
    assert lab.is_approved and lab.approved_at is not None
    assert Notification.objects.filter(user=lab_user, kind="provider_approved", link="/lab").exists()
    assert admin.post(f"/api/platform/provider-requests/{rid}/decline/", {"note": "x"}, format="json").status_code == 400

    connected = admin.get("/api/platform/connected-providers/?kind=lab").json()
    assert [(x["name"], x["account_emails"]) for x in connected] == [("City Diagnostics", [lab_user.email])]

    assert admin.post(f"/api/platform/connected-providers/{lab.id}/disconnect/", {}, format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        r = admin.post(f"/api/platform/connected-providers/{lab.id}/disconnect/", {"note": "Licence expired"}, format="json")
    assert r.status_code == 200
    lab.refresh_from_db()
    assert not lab.is_approved and lab.approved_at is None
    assert c.get("/api/provider/connection/").json()["request"]["status"] == "disconnected"


@pytest.mark.django_db
def test_decline_needs_a_note():
    pharmacy, user = make("pharmacy", "Lake Pharmacy")
    boss = User.objects.create_superuser("boss@example.com", "pw")
    req = ProviderConnectionRequest.objects.create(provider=pharmacy, requested_by=user)
    admin = client_for(boss)
    assert admin.post(f"/api/platform/provider-requests/{req.id}/decline/", {}, format="json").status_code == 400
    r = admin.post(f"/api/platform/provider-requests/{req.id}/decline/", {"note": "Add your drug licence number"}, format="json")
    assert r.json()["status"] == "declined"
    pharmacy.refresh_from_db()
    assert not pharmacy.is_approved


@pytest.mark.django_db
def test_one_pending_request_per_provider_in_the_database():
    lab, user = make("lab")
    ProviderConnectionRequest.objects.create(provider=lab)
    with pytest.raises(IntegrityError), transaction.atomic():
        ProviderConnectionRequest.objects.create(provider=lab)


@pytest.mark.django_db
def test_profile_edit_rules(django_capture_on_commit_callbacks):
    lab, user = make("lab")
    other = Hospital.objects.create(name="Private Hospital", city="Chennai", source="account", is_approved=False)
    connected = Hospital.objects.create(name="Lake Hospital", city="Chennai", is_approved=True)
    c = client_for(user)

    r = c.patch("/api/provider/profile/", {"name": "City  Diagnostics Lab", "hospital": connected.id}, format="json")
    assert r.status_code == 200, r.json()
    assert (r.json()["name"], r.json()["hospital_name"]) == ("City Diagnostics Lab", "Lake Hospital")
    user.refresh_from_db()
    assert user.first_name == "City Diagnostics Lab"
    assert c.patch("/api/provider/profile/", {"hospital": other.id}, format="json").status_code == 400  # not connected
    # kind, email and approval can't be changed here
    c.patch("/api/provider/profile/", {"kind": "pharmacy", "is_approved": True, "email": "x@y.z"}, format="json")
    lab.refresh_from_db()
    assert (lab.kind, lab.is_approved, lab.email) == ("lab", False, "lab.city@example.com")

    lab.is_approved, lab.address, lab.phone = True, "4 Lake Road", "044"
    lab.save()
    boss = User.objects.create_superuser("boss@example.com", "pw")
    assert c.patch("/api/provider/profile/", {"phone": " "}, format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        c.patch("/api/provider/profile/", {"city": "Madurai"}, format="json")
    assert Notification.objects.filter(user=boss, kind="provider_renamed").exists()


@pytest.mark.django_db
def test_employees_are_private_to_their_business():
    lab, lab_user = make("lab")
    other, other_user = make("lab", "Other Lab")
    pharmacy, pharmacy_user = make("pharmacy", "Lake Pharmacy")
    c = client_for(lab_user)

    r = c.post("/api/provider/staff/", staff_body(), format="json")
    assert r.status_code == 201, r.json()
    sid = r.json()["id"]
    assert [x["full_name"] for x in c.get("/api/provider/staff/").json()] == ["Priya"]
    assert client_for(other_user).get("/api/provider/staff/").json() == []
    assert client_for(other_user).get(f"/api/provider/staff/{sid}/").status_code == 404
    assert client_for(other_user).delete(f"/api/provider/staff/{sid}/").status_code == 404

    # Kinds must suit the business.
    assert c.post("/api/provider/staff/", staff_body(kind="cashier"), format="json").status_code == 400
    p = client_for(pharmacy_user)
    assert p.post("/api/provider/staff/", staff_body(kind="pathologist"), format="json").status_code == 400
    assert p.post("/api/provider/staff/", staff_body(kind="pharmacist", registration_no="TN-12345"),
                  format="json").status_code == 201
    assert [k["value"] for k in p.get("/api/provider/staff/kinds/").json()][:3] == \
        ["pharmacist", "pharmacy_assistant", "cashier"]

    # Other needs a job title; leaving can't be before joining; salary sane.
    assert c.post("/api/provider/staff/", staff_body(kind="other"), format="json").status_code == 400
    assert c.post("/api/provider/staff/", staff_body(left_on="2025-01-01"), format="json").status_code == 400
    assert c.post("/api/provider/staff/", staff_body(monthly_salary="-1"), format="json").status_code == 400

    # Marking someone as left keeps the record but drops them from the active count.
    assert c.patch(f"/api/provider/staff/{sid}/", {"left_on": "2026-02-01"}, format="json").status_code == 200
    overview = c.get("/api/provider/overview/").json()
    assert (overview["staff"]["active"], overview["staff"]["left"]) == (0, 1)
    assert [x["full_name"] for x in c.get("/api/provider/staff/?status=left").json()] == ["Priya"]


@pytest.mark.django_db
def test_overview_counts_real_employees():
    lab, user = make("lab")
    ProviderStaff.objects.create(provider=lab, kind="lab_technician", full_name="A", join_date="2026-01-01",
                                 monthly_salary=20000)
    ProviderStaff.objects.create(provider=lab, kind="pathologist", full_name="B", join_date="2026-01-01",
                                 monthly_salary=90000)
    data = client_for(user).get("/api/provider/overview/").json()["staff"]
    assert (data["active"], data["monthly_salary"]) == (2, 110000.0)
    assert {k["kind"]: k["count"] for k in data["by_kind"]}["pathologist"] == 1


@pytest.mark.django_db
def test_database_checks_on_employees():
    lab, _ = make("lab")
    with pytest.raises(IntegrityError), transaction.atomic():
        ProviderStaff.objects.create(provider=lab, kind="lab_technician", full_name="A", join_date="2026-01-05",
                                     monthly_salary=-5)
    with pytest.raises(IntegrityError), transaction.atomic():
        ProviderStaff.objects.create(provider=lab, kind="lab_technician", full_name="A", join_date="2026-01-05",
                                     left_on="2026-01-01", monthly_salary=5)


@pytest.mark.django_db
def test_chatbot_gives_labs_and_pharmacies_their_own_role_and_tools():
    _, lab_user = make("lab")
    _, pharmacy_user = make("pharmacy", "Lake Pharmacy")
    assert (roles.role_of(lab_user), roles.role_of(pharmacy_user)) == ("lab", "pharmacy")
    # Their own read-only tools since Step 10, never the patient's.
    assert all(t.startswith("lab_") for t in roles.tools_for("lab"))
    assert "find_on_shelf" in roles.tools_for("pharmacy") and "search_doctors" not in roles.tools_for("pharmacy")


@pytest.mark.django_db
def test_e2e_cleanup_removes_test_labs_and_pharmacies_only(settings):
    from django.core.management import call_command

    settings.DEBUG = True
    real, real_user = make("lab", "City Diagnostics")
    test_lab, test_user = make("lab", "E2E Lab", email="e2e.lab@mediconnect.dev")
    by_account, by_account_user = make("pharmacy", "Lake Pharmacy", email="e2e.pharmacy@mediconnect.dev")
    ProviderStaff.objects.create(provider=test_lab, kind="lab_technician", full_name="A", join_date="2026-01-01",
                                 monthly_salary=1)
    # A test lab with an order for a REAL patient: the order goes, the patient stays.
    from apps.labs.models import LabOrder

    real_patient = User.objects.create_user("real.patient@example.com", "pw")
    LabOrder.objects.create(lab=test_lab, patient=real_patient, source="lab")
    boss = User.objects.create_superuser("boss@example.com", "pw")
    Notification.objects.create(user=boss, kind="provider_connect_request", title="t", message="E2E Lab, Chennai asked")
    call_command("e2e_cleanup", stdout=__import__("io").StringIO())
    assert list(Provider.objects.values_list("name", flat=True)) == ["City Diagnostics"]
    assert User.objects.filter(pk=real_user.pk).exists() and not User.objects.filter(pk=test_user.pk).exists()
    assert not ProviderStaff.objects.exists() and not Notification.objects.exists()
    assert not LabOrder.objects.exists() and User.objects.filter(pk=real_patient.pk).exists()


@pytest.mark.django_db
def test_one_place_for_each_fact_business_name_and_phone_live_on_the_profile(django_capture_on_commit_callbacks):
    """Owner decision 2026-11-30: Settings is account-only for hospitals, labs and pharmacies."""
    from apps.hospitals.models import Hospital
    from apps.staff.models import HospitalAdmin

    lab, lab_user = make("lab")
    c = client_for(lab_user)
    # The account API refuses a second name or phone...
    r = c.patch("/api/auth/me/", {"phone": "99999 00000"}, format="json")
    assert r.status_code == 400 and "Lab Profile" in str(r.json())
    assert c.patch("/api/auth/me/", {"first_name": "Something else"}, format="json").status_code == 400
    # ...(sending the same values back is harmless)...
    assert c.patch("/api/auth/me/", {"first_name": lab_user.first_name}, format="json").status_code == 200
    # ...and the profile copies its name and phone onto the account.
    c.patch("/api/provider/profile/", {"name": "City Diagnostics Lab", "phone": "044 4000 4000"}, format="json")
    lab_user.refresh_from_db()
    assert (lab_user.first_name, lab_user.phone) == ("City Diagnostics Lab", "044 4000 4000")

    # The same for hospital accounts.
    h = Hospital.objects.create(name="ABC Hospital", city="Chennai", phone="044 1", source="account", is_approved=False)
    hu = User.objects.create_user("abc@x.com", "pw", role="hospital", first_name="ABC Hospital")
    HospitalAdmin.objects.create(user=hu, hospital=h)
    hc = client_for(hu)
    assert "Hospital Profile" in str(hc.patch("/api/auth/me/", {"phone": "1"}, format="json").json())
    hc.patch("/api/hospital-admin/profile/", {"phone": "044 2222 3333"}, format="json")
    hu.refresh_from_db()
    assert hu.phone == "044 2222 3333"

    # Patients and doctors still edit their own name and phone in Settings.
    patient = User.objects.create_user("p@x.com", "pw", first_name="Nila")
    r = client_for(patient).patch("/api/auth/me/", {"first_name": "Nila R", "phone": "98400 12345"}, format="json")
    assert r.status_code == 200 and r.json()["phone"] == "98400 12345"


@pytest.mark.django_db
def test_the_platform_admin_opens_a_connected_lab_and_pharmacy():
    """Owner request 2026-11-30: Connected Labs / Connected Pharmacies, each with its own details page."""
    from datetime import timedelta

    from django.contrib.gis.geos import Point
    from django.utils import timezone

    from apps.labs.models import LabOrder, LabTest
    from apps.pharmacy.models import Medicine, StockBatch

    boss = User.objects.create_superuser("boss@example.com", "pw")
    admin = client_for(boss)
    lab, lab_user = make("lab")
    lab.is_approved, lab.location, lab.location_verified, lab.phone = True, Point(80.215, 13.092, srid=4326), True, "044 1"
    lab.save()
    ProviderStaff.objects.create(provider=lab, kind="pathologist", full_name="Dr. Rao", join_date="2026-01-01", monthly_salary=90000)
    ProviderStaff.objects.create(provider=lab, kind="lab_technician", full_name="Priya", join_date="2026-01-01", monthly_salary=20000)
    LabTest.objects.create(lab=lab, name="CBC", price=400)
    patient = User.objects.create_user("p@x.com", "pw")
    LabOrder.objects.create(lab=lab, patient=patient, source="lab")

    d = admin.get(f"/api/platform/connected-providers/{lab.id}/").json()
    assert (d["kind"], d["name"], d["phone"], d["latitude"], d["longitude"]) == ("lab", "City Diagnostics", "044 1", 13.092, 80.215)
    assert d["employees"]["total"] == 2 and {r["role"] for r in d["employees"]["by_role"]} == {"Pathologist", "Lab technician"}
    assert d["work"] == {"tests_offered": 1, "orders_to_do": 1, "orders_this_month": 1, "reports_this_month": 0,
                         "home_collection": False, "patients_served": 1}
    assert "90000" not in str(d) and "salary" not in str(d)

    shop, shop_user = make("pharmacy", "Lake Pharmacy")
    shop.is_approved = True
    shop.save()
    m = Medicine.objects.create(pharmacy=shop, brand_name="Dolo", sale_price=2, reorder_level=10)
    StockBatch.objects.create(medicine=m, batch_no="B", expiry_date=timezone.localdate() + timedelta(days=10), quantity=5,
                              received_quantity=5, received_on=timezone.localdate())
    d = admin.get(f"/api/platform/connected-providers/{shop.id}/").json()
    assert (d["kind"], d["work"]["medicines_stocked"], d["work"]["low_stock"], d["work"]["expiring_in_30_days"]) == ("pharmacy", 1, 1, 1)
    assert d["latitude"] is None  # no pin yet: never invented

    # Lists can be filtered by kind (Connected Labs / Connected Pharmacies pages).
    assert [x["name"] for x in admin.get("/api/platform/connected-providers/?kind=lab").json()] == ["City Diagnostics"]
    assert [x["name"] for x in admin.get("/api/platform/connected-providers/?kind=pharmacy").json()] == ["Lake Pharmacy"]
    # Only the platform admin; only connected ones.
    assert client_for(lab_user).get(f"/api/platform/connected-providers/{lab.id}/").status_code == 403
    hidden, _ = make("lab", "Hidden Lab")
    assert admin.get(f"/api/platform/connected-providers/{hidden.id}/").status_code == 404


@pytest.mark.django_db
def test_from_settings_a_lab_withdraws_its_request_and_can_leave_mediconnect(django_capture_on_commit_callbacks):
    """Owner request 2026-12-17: request, withdraw and leave from Settings."""
    from apps.verification.testing import give_documents

    lab, lab_user = make("lab")
    give_documents(lab)
    boss = User.objects.create_superuser("boss@example.com", "pw")
    c, admin = client_for(lab_user), client_for(boss)
    body = {"address": "4 Lake Road, Anna Nagar", "phone": "044 1234"}
    c.post("/api/provider/connection/", body, format="json")
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post("/api/provider/connection/withdraw/")
    assert r.status_code == 200 and r.json()["status"] == "withdrawn"
    assert Notification.objects.filter(user=boss, kind="provider_connect_withdrawn").exists()

    req = c.post("/api/provider/connection/", body, format="json").json()
    admin.post(f"/api/platform/provider-requests/{req['id']}/approve/", {}, format="json")
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post("/api/provider/connection/leave/", {"reason": "Closing this branch"}, format="json")
    assert r.status_code == 200 and r.json()["status"] == "left"
    lab.refresh_from_db()
    assert not lab.is_approved
    assert Notification.objects.filter(user=boss, kind="provider_left").exists()
    assert c.post("/api/provider/connection/leave/", {"reason": "again"}, format="json").status_code == 400


@pytest.mark.django_db
def test_the_platform_admin_views_a_waiting_lab_and_its_documents_before_approving():
    """Owner request 2026-12-17: View details (with the documents) works for a request, before approving."""
    from apps.verification.testing import give_documents

    lab, lab_user = make("lab")
    give_documents(lab)
    boss = client_for(User.objects.create_superuser("boss@example.com", "pw"))
    detail = f"/api/platform/connected-providers/{lab.id}/"
    assert boss.get(detail).status_code == 404
    client_for(lab_user).post("/api/provider/connection/", {"address": "4 Lake Road", "phone": "044 1234"}, format="json")
    d = boss.get(detail).json()
    assert d["connected"] is False and d["request_status"] == "pending" and d["documents"]
