"""Connecting a signed-up hospital with MediConnect (owner request 2026-11-18)."""

import pytest
from django.contrib.auth import get_user_model
from rest_framework.test import APIClient

from apps.hospitals.models import ConnectionRequest, Hospital
from apps.notifications.models import Notification
from apps.staff.models import HospitalAdmin

User = get_user_model()
URL = "/api/hospital-admin/connection/"
PLATFORM = "/api/platform/connection-requests/"


def client_for(user=None):
    c = APIClient()
    if user:
        c.force_authenticate(user)
    return c


@pytest.fixture
def world():
    hospital = Hospital.objects.create(name="Sunrise Clinic", city="Chennai", source="account", is_approved=False)
    manager = User.objects.create_user("manager@sunrise.example", "pw", role="hospital")
    HospitalAdmin.objects.create(user=manager, hospital=hospital)
    boss = User.objects.create_superuser("owner@example.com", "pw")
    from apps.verification.testing import give_documents

    give_documents(hospital)  # the licence and registrations a request needs (2026-12-04)
    return {"hospital": hospital, "manager": manager, "boss": boss}


def ask(c, **overrides):
    return c.post(URL, {"address": "12 Lake Road, Anna Nagar", "phone": "044 1234 5678",
                        "message": "We have 3 doctors", **overrides}, format="json")


@pytest.mark.django_db
def test_a_hospital_asks_to_connect_and_the_platform_admin_approves(world, django_capture_on_commit_callbacks):
    c = client_for(world["manager"])
    assert c.get(URL).json()["connected"] is False and c.get(URL).json()["request"] is None

    with django_capture_on_commit_callbacks(execute=True):
        r = ask(c)
    assert r.status_code == 201, r.json()
    assert (r.json()["status"], r.json()["message"]) == ("pending", "We have 3 doctors")
    world["hospital"].refresh_from_db()
    assert (world["hospital"].address, world["hospital"].phone) == ("12 Lake Road, Anna Nagar", "044 1234 5678")
    assert Notification.objects.filter(user=world["boss"], kind="connection_requested").exists()

    # Asking twice while waiting is refused (one pending request per hospital).
    assert "already waiting" in str(ask(c).json())

    boss = client_for(world["boss"])
    pending = boss.get(f"{PLATFORM}?status=pending").json()
    assert [p["hospital_name"] for p in pending] == ["Sunrise Clinic"]
    with django_capture_on_commit_callbacks(execute=True):
        r = boss.post(f"{PLATFORM}{pending[0]['id']}/approve/", {}, format="json")
    assert r.status_code == 200 and r.json()["status"] == "approved"

    world["hospital"].refresh_from_db()
    assert world["hospital"].is_approved and world["hospital"].approved_at is not None
    assert Notification.objects.filter(user=world["manager"], kind="connection_approved").exists()
    assert c.get(URL).json()["connected"] is True
    assert "already connected" in str(ask(c).json())
    # Now patients see it.
    assert world["hospital"].id in [h["id"] for h in APIClient().get("/api/hospitals/").json()]


@pytest.mark.django_db
def test_a_decline_needs_a_reason_and_the_hospital_can_ask_again(world, django_capture_on_commit_callbacks):
    c, boss = client_for(world["manager"]), client_for(world["boss"])
    req_id = ask(c).json()["id"]
    assert "note" in boss.post(f"{PLATFORM}{req_id}/decline/", {}, format="json").json()

    with django_capture_on_commit_callbacks(execute=True):
        r = boss.post(f"{PLATFORM}{req_id}/decline/", {"note": "Please add a hospital phone we can verify."}, format="json")
    assert r.json()["status"] == "declined"
    note = Notification.objects.get(user=world["manager"], kind="connection_declined")
    assert "phone we can verify" in note.message
    world["hospital"].refresh_from_db()
    assert not world["hospital"].is_approved

    latest = c.get(URL).json()["request"]
    assert (latest["status"], latest["admin_note"]) == ("declined", "Please add a hospital phone we can verify.")
    assert ask(c).status_code == 201  # asking again is allowed after a decline
    assert "already declined" in str(boss.post(f"{PLATFORM}{req_id}/approve/", {}, format="json").json())


@pytest.mark.django_db
@pytest.mark.parametrize("overrides, field", [({"address": ""}, "address"), ({"phone": ""}, "phone")])
def test_a_request_needs_an_address_and_phone(world, overrides, field):
    r = ask(client_for(world["manager"]), **overrides)
    assert r.status_code == 400 and field in r.json()
    assert not ConnectionRequest.objects.exists()


@pytest.mark.django_db
def test_only_the_right_people_use_each_side(world):
    other_admin = User.objects.create_user("other@example.com", "pw", role="hospital")
    HospitalAdmin.objects.create(user=other_admin, hospital=Hospital.objects.create(name="Other", city="Chennai"))
    req_id = ask(client_for(world["manager"])).json()["id"]
    patient = User.objects.create_user("asha@example.com", "pw")

    # Hospital admins and patients can't approve; patients can't ask.
    for user in (world["manager"], other_admin, patient):
        assert client_for(user).post(f"{PLATFORM}{req_id}/approve/", {}, format="json").status_code == 403
        assert client_for(user).get(PLATFORM).status_code == 403
    assert client_for(patient).post(URL, {}, format="json").status_code == 403
    # Another hospital's admin only sees their own hospital.
    assert client_for(other_admin).get(URL).json()["request"] is None


# ---- Connected Hospitals + Disconnect (owner request 2026-11-20) ----------------------------------------------

CONNECTED = "/api/platform/connected-hospitals/"


@pytest.fixture
def connected(db):
    from apps.doctors.models import DoctorProfile

    h = Hospital.objects.create(name="Lotus Hospital", city="Chennai", is_approved=True, source="account")
    account = User.objects.create_user("desk@lotus.example", "pw", role="hospital", first_name="Lotus Hospital")
    HospitalAdmin.objects.create(user=account, hospital=h)
    doc = User.objects.create_user("dr@lotus.example", "pw", role="doctor")
    DoctorProfile.objects.filter(user=doc).update(hospital=h)
    Hospital.objects.create(name="Private Clinic", city="Madurai", is_approved=False, source="account")
    platform = User.objects.create_superuser("boss@example.com", "pw", role="admin")
    return {"h": h, "account": account, "platform": platform}


def test_lists_only_connected_hospitals_with_account_and_doctors(connected):
    c = client_for(connected["platform"])
    rows = c.get(CONNECTED).json()
    assert [r["name"] for r in rows] == ["Lotus Hospital"]  # the unconnected one isn't listed
    assert rows[0]["account_emails"] == ["desk@lotus.example"]
    assert rows[0]["doctor_count"] == 1 and rows[0]["has_pin"] is False and rows[0]["approved_at"]
    assert c.get(CONNECTED, {"q": "chenn"}).json()[0]["name"] == "Lotus Hospital"
    assert c.get(CONNECTED, {"q": "madurai"}).json() == []


def test_disconnect_needs_a_reason_hides_the_hospital_and_tells_it(connected, django_capture_on_commit_callbacks):
    c, h = client_for(connected["platform"]), connected["h"]
    assert c.post(f"{CONNECTED}{h.id}/disconnect/", {"note": " "}, format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post(f"{CONNECTED}{h.id}/disconnect/", {"note": "Licence expired."}, format="json")
    assert r.status_code == 200
    h.refresh_from_db()
    assert h.is_approved is False and h.approved_at is None
    n = Notification.objects.get(user=connected["account"])
    assert n.kind == "connection_disconnected" and "Licence expired." in n.message
    # The hospital's own dashboard shows why, and it can ask again.
    own = client_for(connected["account"]).get("/api/hospital-admin/connection/").json()
    assert own["connected"] is False
    assert own["request"]["status"] == "disconnected" and own["request"]["admin_note"] == "Licence expired."
    # Asking again needs the documents (2026-12-04): this hospital was connected before documents existed.
    assert "Upload these documents first" in str(ask(client_for(connected["account"])).json())
    from apps.verification.testing import give_documents

    give_documents(h)
    assert ask(client_for(connected["account"])).status_code == 201
    # Already disconnected: a second disconnect is refused.
    assert c.post(f"{CONNECTED}{h.id}/disconnect/", {"note": "again"}, format="json").status_code == 400


def test_only_the_platform_admin(connected):
    h = connected["h"]
    assert client_for(connected["account"]).get(CONNECTED).status_code == 403
    assert client_for(connected["account"]).post(f"{CONNECTED}{h.id}/disconnect/", {"note": "x"}, format="json").status_code == 403
    assert client_for().get(CONNECTED).status_code == 401


@pytest.mark.django_db
def test_the_platform_admin_opens_a_connected_hospitals_profile(world):
    """Owner request 2026-11-30: details, real staff counts and the exact pin the hospital registered."""
    from datetime import date

    from django.contrib.gis.geos import Point

    from apps.doctors.models import DoctorProfile
    from apps.providers.models import Provider
    from apps.staff.models import HospitalPatient, StaffMember

    h = world["hospital"]
    h.is_approved, h.phone, h.address, h.email = True, "044 1234 5678", "12 Lake Road, Anna Nagar", "abc@hospital.example"
    h.location, h.location_verified = Point(80.215, 13.092, srid=4326), True
    h.save()
    for kind, name in (("doctor", "Dr. Shiva"), ("nurse", "Meena"), ("nurse", "Kala"), ("pharmacist", "Ravi"),
                       ("receptionist", "Uma")):
        StaffMember.objects.create(hospital=h, kind=kind, full_name=name, join_date=date(2026, 1, 1), monthly_salary=12345)
    StaffMember.objects.create(hospital=h, kind="nurse", full_name="Left", join_date=date(2025, 1, 1),
                               left_on=date(2025, 6, 1), monthly_salary=1)  # has left: not counted
    doc_user = User.objects.create_user("doc@x.com", "pw", role="doctor", first_name="Asha")
    doc = DoctorProfile.objects.get(user=doc_user)
    doc.hospital = h
    doc.save()
    patient = User.objects.create_user("p@x.com", "pw")
    HospitalPatient.objects.create(hospital=h, patient=patient)
    Provider.objects.create(kind="pharmacy", name="ABC Hospital Pharmacy", city="Chennai", email="ph@x.com", hospital=h)

    r = client_for(world["boss"]).get(f"/api/platform/connected-hospitals/{h.id}/")
    assert r.status_code == 200, r.json()
    d = r.json()
    assert (d["name"], d["phone"], d["email"], d["address"]) == ("Sunrise Clinic", "044 1234 5678", "abc@hospital.example",
                                                                 "12 Lake Road, Anna Nagar")
    assert (d["latitude"], d["longitude"], d["location_verified"]) == (13.092, 80.215, True)  # the exact registered pin
    assert d["staff"]["doctors"] == 1 and d["staff"]["nurses"] == 2 and d["staff"]["other"] == 2
    assert {x["role"] for x in d["staff"]["other_by_role"]} == {"Pharmacist", "Receptionist"}
    assert (d["doctor_accounts"], d["patients"]) == (1, 1)
    assert d["providers"] == [{"name": "ABC Hospital Pharmacy", "kind": "Pharmacy", "connected": False}]
    assert d["account_emails"] == ["manager@sunrise.example"]
    assert "12345" not in str(d) and "salary" not in str(d)  # counts only, never salaries

    # Only the platform admin; only connected hospitals.
    assert client_for(world["manager"]).get(f"/api/platform/connected-hospitals/{h.id}/").status_code == 403
    other = Hospital.objects.create(name="Private", city="Chennai", source="account", is_approved=False)
    assert client_for(world["boss"]).get(f"/api/platform/connected-hospitals/{other.id}/").status_code == 404


@pytest.mark.django_db
def test_from_settings_a_hospital_withdraws_its_request_and_can_leave_mediconnect(world, django_capture_on_commit_callbacks):
    """Owner request 2026-12-17: request, withdraw and leave from Settings."""
    c, boss = client_for(world["manager"]), client_for(world["boss"])
    assert c.post(f"{URL}withdraw/").status_code == 400  # nothing waiting yet
    ask(c)
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post(f"{URL}withdraw/")
    assert r.status_code == 200 and r.json()["status"] == "withdrawn"
    assert Notification.objects.filter(user=world["boss"], kind="connection_withdrawn").exists()
    assert boss.get(f"{PLATFORM}?status=pending").json() == []
    assert c.post(f"{URL}leave/", {"reason": "x"}, format="json").status_code == 400  # not connected

    # Asks again, gets connected, then leaves with a reason.
    req_id = ask(c).json()["id"]
    boss.post(f"{PLATFORM}{req_id}/approve/", {}, format="json")
    assert c.get(URL).json()["connected_since"] is not None
    assert c.post(f"{URL}leave/", {"reason": "  "}, format="json").status_code == 400  # a reason is needed
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post(f"{URL}leave/", {"reason": "Moving to a new building"}, format="json")
    assert r.status_code == 200 and (r.json()["status"], r.json()["message"]) == ("left", "Moving to a new building")
    world["hospital"].refresh_from_db()
    assert not world["hospital"].is_approved
    assert world["hospital"].id not in [h["id"] for h in APIClient().get("/api/hospitals/").json()]
    assert Notification.objects.filter(user=world["boss"], kind="connection_left").exists()
    assert c.get(URL).json()["request"]["status"] == "left"
    assert ask(c).status_code == 201  # and can ask again


@pytest.mark.django_db
def test_the_platform_admin_views_a_waiting_hospital_and_its_documents_before_approving(world):
    """Owner request 2026-12-17: View details (with the documents) works for a request, before approving."""
    w = world
    boss = client_for(w["boss"])
    detail = f"/api/platform/connected-hospitals/{w['hospital'].id}/"
    assert boss.get(detail).status_code == 404  # not connected and never asked: nothing to look at
    ask(client_for(w["manager"]))
    d = boss.get(detail).json()
    assert d["connected"] is False and d["request_status"] == "pending"
    assert [x["document"] is not None for x in d["documents"] if x["required"]] == [True, True]
    assert client_for(w["manager"]).get(detail).status_code == 403
