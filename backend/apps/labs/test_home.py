"""Home sample collection (owner request 2026-11-30, lab & pharmacy Step 4)."""

from datetime import datetime, time, timedelta

import pytest
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.notifications.models import Notification
from apps.providers.models import Provider, ProviderAccount, ProviderStaff

from .models import HomeCollection, LabCollectionHours, LabOrder, LabTest

User = get_user_model()
TZ = timezone.get_current_timezone()
NOW = datetime(2026, 12, 1, 9, 0, tzinfo=TZ)  # a Tuesday morning, India time
TOMORROW = NOW.date() + timedelta(days=1)       # Wednesday (weekday 2)


@pytest.fixture(autouse=True)
def frozen(monkeypatch):
    """Every test runs on Tuesday 1 Dec 2026 at 09:00, so slots never depend on when the tests run."""
    monkeypatch.setattr(timezone, "now", lambda: NOW)


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def at(day, hh, mm=0):
    return datetime.combine(day, time(hh, mm), tzinfo=TZ)


@pytest.fixture
def world():
    lab = Provider.objects.create(kind="lab", name="City Diagnostics", city="Chennai", email="lab@x.com", is_approved=True)
    lab_user = User.objects.create_user("lab@x.com", "pw", role="lab", first_name="City Diagnostics")
    ProviderAccount.objects.create(user=lab_user, provider=lab)
    sugar = LabTest.objects.create(lab=lab, name="Fasting blood sugar", price=150, home_collection=True)
    xray = LabTest.objects.create(lab=lab, name="Chest X-ray", price=500, sample_type="imaging", home_collection=False)
    priya = ProviderStaff.objects.create(provider=lab, kind="phlebotomist", full_name="Priya", join_date="2026-01-01",
                                         monthly_salary=18000)
    # A receptionist never goes on home visits.
    ProviderStaff.objects.create(provider=lab, kind="receptionist", full_name="Ravi", join_date="2026-01-01", monthly_salary=1)
    for day in range(7):
        LabCollectionHours.objects.create(lab=lab, weekday=day, start_time=time(7), end_time=time(9))
    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila")
    return {"lab": lab, "lab_user": lab_user, "sugar": sugar, "xray": xray, "priya": priya, "patient": patient,
            "pid": PatientProfile.for_user(patient).patient_id}


def visit(slot, **extra):
    return {"slot_start": slot.isoformat(), "address": "12 Lake Road, Anna Nagar, Chennai", "phone": "98400 12345", **extra}


def order(c, w, tests=None, home=None):
    body = {"lab": w["lab"].id, "tests": tests or [w["sugar"].id]}
    if home:
        body["home"] = home
    return c.post("/api/labs/orders/", body, format="json")


@pytest.mark.django_db
def test_slots_follow_the_hours_the_lead_time_and_free_collectors(world):
    w = world
    c = client_for(w["patient"])
    # Today: 07:00–09:00 is already past / under 2 hours away → nothing.
    assert c.get(f"/api/labs/{w['lab'].id}/home-slots/?date={NOW.date()}").json() == []
    slots = c.get(f"/api/labs/{w['lab'].id}/home-slots/?date={TOMORROW}").json()
    assert [timezone.localtime(datetime.fromisoformat(s["start"])).strftime("%H:%M") for s in slots] == \
        ["07:00", "07:30", "08:00", "08:30"]
    assert c.get(f"/api/labs/{w['lab'].id}/home-slots/?date={NOW.date() + timedelta(days=30)}").json() == []  # > 14 days
    assert c.get(f"/api/labs/{w['lab'].id}/home-slots/?date=bad").status_code == 400
    # No collectors working that day → no slots.
    w["priya"].left_on = NOW.date()
    w["priya"].save()
    assert c.get(f"/api/labs/{w['lab'].id}/home-slots/?date={TOMORROW}").json() == []


@pytest.mark.django_db
def test_a_patient_books_a_home_visit_with_the_order(world, django_capture_on_commit_callbacks):
    w = world
    c = client_for(w["patient"])
    with django_capture_on_commit_callbacks(execute=True):
        r = order(c, w, home=visit(at(TOMORROW, 7, 30)))
    assert r.status_code == 201, r.json()
    hv = r.json()["home_visit"]
    assert (hv["status"], hv["collector_name"], hv["address"]) == ("booked", "Priya", "12 Lake Road, Anna Nagar, Chennai")
    assert r.json()["home_possible"] is False  # already booked
    assert Notification.objects.filter(user=w["lab_user"], kind="lab_home_booked", message__contains="Priya").exists()
    # The slot is gone for everyone else (one collector).
    slots = c.get(f"/api/labs/{w['lab'].id}/home-slots/?date={TOMORROW}").json()
    assert len(slots) == 3
    # The lab sees it, with the address.
    visits = client_for(w["lab_user"]).get("/api/lab/home-visits/").json()
    assert [(v["patient"]["name"], v["collector_name"], v["phone"]) for v in visits] == [("Nila", "Priya", "98400 12345")]


@pytest.mark.django_db
def test_one_collector_is_never_booked_twice_and_a_second_collector_adds_room(world):
    w = world
    other = User.objects.create_user("ravi@x.com", "pw", first_name="Ravi")
    slot = at(TOMORROW, 8)
    assert order(client_for(w["patient"]), w, home=visit(slot)).status_code == 201
    r = order(client_for(other), w, home=visit(slot))
    assert r.status_code == 400 and "just taken" in str(r.json())
    # The failed booking left no order behind (both or neither).
    assert LabOrder.objects.filter(patient=other).count() == 0
    ProviderStaff.objects.create(provider=w["lab"], kind="lab_technician", full_name="Kumar", join_date="2026-01-01",
                                 monthly_salary=20000)
    r = order(client_for(other), w, home=visit(slot))
    assert r.status_code == 201 and r.json()["home_visit"]["collector_name"] == "Kumar"


@pytest.mark.django_db
def test_the_database_refuses_a_double_booking(world):
    w = world
    o1 = LabOrder.objects.create(lab=w["lab"], patient=w["patient"], source="patient")
    o2 = LabOrder.objects.create(lab=w["lab"], patient=w["patient"], source="patient")
    slot = at(TOMORROW, 7)
    common = {"collector": w["priya"], "slot_start": slot, "slot_end": slot + timedelta(minutes=30), "address": "x", "phone": "1"}
    HomeCollection.objects.create(order=o1, **common)
    with pytest.raises(IntegrityError), transaction.atomic():
        HomeCollection.objects.create(order=o2, **common)
    with pytest.raises(IntegrityError), transaction.atomic():  # one booked visit per order
        HomeCollection.objects.create(order=o1, **{**common, "slot_start": slot + timedelta(hours=1),
                                                   "slot_end": slot + timedelta(hours=1, minutes=30)})
    HomeCollection.objects.filter(order=o1).update(status="cancelled")
    HomeCollection.objects.create(order=o2, **common)  # a cancelled visit frees the slot


@pytest.mark.django_db
def test_booking_rules(world):
    w = world
    c = client_for(w["patient"])
    assert order(c, w, tests=[w["xray"].id], home=visit(at(TOMORROW, 7))).status_code == 400  # no home collection
    assert order(c, w, home=visit(at(TOMORROW, 10))).status_code == 400  # outside the hours
    assert order(c, w, home=visit(at(NOW.date(), 7))).status_code == 400  # past
    assert order(c, w, home=visit(at(TOMORROW, 7, 15))).status_code == 400  # not a slot start
    assert order(c, w, home=visit(at(TOMORROW, 7), address="Home")).status_code == 400
    assert order(c, w, home=visit(at(TOMORROW, 7), phone="12")).status_code == 400
    assert LabOrder.objects.count() == 0  # none of the failed tries left an order


@pytest.mark.django_db
def test_book_later_cancel_and_rebook(world, django_capture_on_commit_callbacks):
    w = world
    c = client_for(w["patient"])
    o = order(c, w).json()
    assert o["home_possible"] is True and o["home_visit"] is None
    r = c.post(f"/api/labs/orders/{o['id']}/home/", visit(at(TOMORROW, 8)), format="json")
    assert r.status_code == 200, r.json()
    assert c.post(f"/api/labs/orders/{o['id']}/home/", visit(at(TOMORROW, 8, 30)), format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        assert c.delete(f"/api/labs/orders/{o['id']}/home/").status_code == 200
    assert Notification.objects.filter(user=w["lab_user"], kind="lab_home_cancelled").exists()
    r = c.post(f"/api/labs/orders/{o['id']}/home/", visit(at(TOMORROW, 8, 30)), format="json")
    assert r.json()["home_visit"]["status"] == "booked"
    # Someone else can't book or cancel it.
    stranger = User.objects.create_user("s@x.com", "pw")
    assert client_for(stranger).delete(f"/api/labs/orders/{o['id']}/home/").status_code == 404


@pytest.mark.django_db
def test_collecting_the_sample_finishes_the_visit_and_cancelling_the_order_frees_it(world, django_capture_on_commit_callbacks):
    w = world
    c, lab = client_for(w["patient"]), client_for(w["lab_user"])
    oid = order(c, w, home=visit(at(TOMORROW, 7))).json()["id"]
    r = lab.post(f"/api/lab/orders/{oid}/collect/", {}, format="json")
    assert r.json()["collected_by_name"] == "Priya"  # the home collector, unless the lab picks someone else
    assert r.json()["home_visit"]["status"] == "done"

    oid = order(c, w, home=visit(at(TOMORROW, 7))).json()["id"]  # the 07:00 slot is free again (visit done)
    c.post(f"/api/labs/orders/{oid}/cancel/")
    assert HomeCollection.objects.get(order_id=oid).status == "cancelled"

    # The lab cancels a visit (with a reason); the order stays open.
    oid = order(c, w, home=visit(at(TOMORROW, 7, 30))).json()["id"]
    assert lab.post(f"/api/lab/orders/{oid}/home-cancel/", {}, format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        r = lab.post(f"/api/lab/orders/{oid}/home-cancel/", {"reason": "Collector unwell"}, format="json")
    assert (r.json()["status"], r.json()["home_visit"]["status"], r.json()["home_possible"]) == ("ordered", "cancelled", True)
    assert Notification.objects.filter(user=w["patient"], kind="lab_home_cancelled", message__contains="unwell").exists()


@pytest.mark.django_db
def test_hours_editing_and_privacy(world):
    w = world
    lab = client_for(w["lab_user"])
    data = lab.get("/api/lab/home-hours/").json()
    assert len(data["hours"]) == 7 and [p["name"] for p in data["collectors"]] == ["Priya"]
    put = lambda rows: lab.put("/api/lab/home-hours/", {"hours": rows}, format="json")  # noqa: E731
    assert put([{"weekday": 0, "start_time": "09:00", "end_time": "08:00"}]).status_code == 400
    assert put([{"weekday": 7, "start_time": "07:00", "end_time": "08:00"}]).status_code == 400
    assert put([{"weekday": 0, "start_time": "07:00", "end_time": "09:00"},
                {"weekday": 0, "start_time": "08:30", "end_time": "10:00"}]).status_code == 400  # overlap
    r = put([{"weekday": 2, "start_time": "06:30", "end_time": "07:30"}])
    assert r.status_code == 200 and r.json()["hours"] == [{"weekday": 2, "start_time": "06:30", "end_time": "07:30"}]
    assert len(client_for(w["patient"]).get(f"/api/labs/{w['lab'].id}/home-slots/?date={TOMORROW}").json()) == 2

    # A doctor who recommended the tests sees the visit time, never the patient's address or phone.
    doctor = User.objects.create_user("doc@x.com", "pw", role="doctor")
    rec = client_for(doctor).post("/api/labs/recommendations/", {"patient_id": w["pid"], "tests": ["Sugar"]},
                                  format="json").json()["id"]
    oid = client_for(w["patient"]).post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["sugar"].id],
                                                               "recommendation": rec}, format="json").json()["id"]
    client_for(w["patient"]).post(f"/api/labs/orders/{oid}/home/", visit(at(TOMORROW, 6, 30)), format="json")
    seen = client_for(doctor).get(f"/api/labs/orders/{oid}/").json()["home_visit"]
    assert seen["status"] == "booked" and seen["address"] is None and seen["phone"] is None
    # The doctor can't book it for the patient.
    assert client_for(doctor).post(f"/api/labs/orders/{oid}/home/", visit(at(TOMORROW, 7)), format="json").status_code == 400
    # Patients and other labs never reach the lab's pages.
    assert client_for(w["patient"]).get("/api/lab/home-visits/").status_code == 403
