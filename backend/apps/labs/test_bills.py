"""Lab bills and the lab dashboard (owner request 2026-11-30, lab & pharmacy Step 5)."""

from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.notifications.models import Notification
from apps.providers.models import Provider, ProviderAccount

from .models import LabBill, LabOrder, LabTest

User = get_user_model()
PDF = b"%PDF-1.4\n% a tiny test file\n"


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path)


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def make_lab(name="City Diagnostics"):
    lab = Provider.objects.create(kind="lab", name=name, city="Chennai", email=f"{name.split()[0].lower()}@x.com", is_approved=True)
    user = User.objects.create_user(lab.email, "pw", role="lab", first_name=name)
    ProviderAccount.objects.create(user=user, provider=lab)
    return lab, user


@pytest.fixture
def world():
    lab, lab_user = make_lab()
    sugar = LabTest.objects.create(lab=lab, name="Fasting blood sugar", price=150)
    cbc = LabTest.objects.create(lab=lab, name="Complete blood count", price=400)
    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila", last_name="R")
    pid = PatientProfile.for_user(patient).patient_id
    c = client_for(lab_user)
    oid = c.post("/api/lab/orders/", {"patient_id": pid, "tests": [sugar.id, cbc.id]}, format="json").json()["id"]
    return {"lab": lab, "lab_user": lab_user, "c": c, "patient": patient, "pid": pid, "oid": oid, "sugar": sugar, "cbc": cbc}


@pytest.mark.django_db
def test_a_bill_starts_with_the_orders_tests_and_the_patient_sees_it(world, django_capture_on_commit_callbacks):
    w = world
    with django_capture_on_commit_callbacks(execute=True):
        r = w["c"].post("/api/lab/bills/", {"order": w["oid"]}, format="json")
    assert r.status_code == 201, r.json()
    b = r.json()
    year = timezone.localdate().year
    assert b["number"] == f"CD-{year}-0001"
    assert [(i["description"], i["amount"]) for i in b["items"]] == [("Fasting blood sugar", 150), ("Complete blood count", 400)]
    assert (b["subtotal"], b["total"], b["status"], b["hospital"]["name"]) == (550, 550, "pending", "City Diagnostics")
    assert Notification.objects.filter(user=w["patient"], kind="lab_bill_created").exists()
    # One live bill per order.
    assert w["c"].post("/api/lab/bills/", {"order": w["oid"]}, format="json").status_code == 400
    # The order shows it, to the lab and to the patient.
    assert w["c"].get(f"/api/lab/orders/{w['oid']}/").json()["bill"]["number"] == b["number"]
    mine = client_for(w["patient"]).get("/api/labs/bills/").json()
    assert [x["number"] for x in mine["bills"]] == [b["number"]] and mine["totals"]["pending"] == 550
    assert client_for(w["patient"]).get(f"/api/labs/bills/{b['id']}/").json()["total"] == 550
    assert client_for(w["patient"]).get(f"/api/labs/orders/{w['oid']}/").json()["bill"]["total"] == 550


@pytest.mark.django_db
def test_edit_pay_reopen_cancel(world, django_capture_on_commit_callbacks):
    w = world
    c = w["c"]
    bid = c.post("/api/lab/bills/", {"order": w["oid"]}, format="json").json()["id"]
    r = c.patch(f"/api/lab/bills/{bid}/", {"items": [{"description": "Fasting blood sugar", "unit_price": 150},
                                                     {"description": "Home Collection", "unit_price": 100}],
                                           "discount": 50, "notes": "Senior citizen"}, format="json")
    assert (r.json()["subtotal"], r.json()["discount"], r.json()["total"]) == (250, 50, 200)
    assert c.patch(f"/api/lab/bills/{bid}/", {"discount": 999}, format="json").status_code == 400
    assert c.post(f"/api/lab/bills/{bid}/complete/", {}, format="json").status_code == 400  # needs a method
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post(f"/api/lab/bills/{bid}/complete/", {"method": "upi"}, format="json")
    assert (r.json()["status"], r.json()["method_label"]) == ("completed", "UPI")
    assert Notification.objects.filter(user=w["patient"], kind="lab_bill_paid").exists()
    assert c.patch(f"/api/lab/bills/{bid}/", {"discount": 0}, format="json").status_code == 400  # locked
    assert c.post(f"/api/lab/bills/{bid}/cancel/", {}, format="json").status_code == 400
    assert c.post(f"/api/lab/bills/{bid}/reopen/", {}, format="json").status_code == 400  # needs a reason
    r = c.post(f"/api/lab/bills/{bid}/reopen/", {"reason": "UPI payment failed"}, format="json")
    assert (r.json()["status"], r.json()["reopen_reason"], r.json()["paid_on"]) == ("pending", "UPI payment failed", None)
    assert c.post(f"/api/lab/bills/{bid}/cancel/", {"reason": "Billed twice"}, format="json").json()["status"] == "cancelled"
    # A cancelled bill frees the order for a new one, with the next number.
    r = c.post("/api/lab/bills/", {"order": w["oid"], "status": "completed", "method": "cash"}, format="json")
    assert r.status_code == 201 and r.json()["number"].endswith("-0002") and r.json()["status"] == "completed"


@pytest.mark.django_db
def test_bills_are_private_and_checked(world):
    w = world
    other, other_user = make_lab("Other Lab")
    t = LabTest.objects.create(lab=other, name="X", price=1)
    other_order = client_for(other_user).post("/api/lab/orders/", {"patient_id": w["pid"], "tests": [t.id]}, format="json").json()["id"]
    assert w["c"].post("/api/lab/bills/", {"order": other_order}, format="json").status_code == 400  # not its order
    bid = w["c"].post("/api/lab/bills/", {"order": w["oid"]}, format="json").json()["id"]
    assert client_for(other_user).get(f"/api/lab/bills/{bid}/").status_code == 404
    assert client_for(other_user).get("/api/lab/bills/").json()["bills"] == []
    stranger = User.objects.create_user("s@x.com", "pw")
    assert client_for(stranger).get(f"/api/labs/bills/{bid}/").status_code == 404
    assert client_for(w["patient"]).get("/api/lab/bills/").status_code == 403
    doctor = User.objects.create_user("d@x.com", "pw", role="doctor")
    assert client_for(doctor).get("/api/labs/bills/").status_code == 403
    bad = {"order": w["oid"], "items": [{"description": "", "unit_price": 1}]}
    LabBill.objects.all().update(status="cancelled")
    assert w["c"].post("/api/lab/bills/", bad, format="json").status_code == 400
    assert w["c"].post("/api/lab/bills/", {"order": w["oid"], "items": [{"description": "A", "unit_price": -5}]},
                       format="json").status_code == 400
    # A cancelled order can't be billed.
    w["c"].post(f"/api/lab/orders/{w['oid']}/cancel/", {"reason": "No show"}, format="json")
    assert w["c"].post("/api/lab/bills/", {"order": w["oid"]}, format="json").status_code == 400


@pytest.mark.django_db
def test_the_database_guards_numbers_and_one_live_bill(world):
    w = world
    order = LabOrder.objects.get(pk=w["oid"])
    common = {"lab": w["lab"], "order": order, "patient": w["patient"], "issued_on": timezone.localdate()}
    LabBill.objects.create(number="CD-1", **common)
    with pytest.raises(IntegrityError), transaction.atomic():
        LabBill.objects.create(number="CD-2", **common)  # a second live bill for the order
    with pytest.raises(IntegrityError), transaction.atomic():
        LabBill.objects.create(number="CD-1", **{**common, "status": "cancelled"})  # the same number
    second = LabOrder.objects.create(lab=w["lab"], patient=w["patient"], source="lab")
    with pytest.raises(IntegrityError), transaction.atomic():  # completed without a method or date
        LabBill.objects.create(number="CD-3", status="completed", **{**common, "order": second})
    # Deleting the patient removes their orders and bills together.
    w["patient"].delete()
    assert not LabBill.objects.exists() and not LabOrder.objects.exists()


@pytest.mark.django_db
def test_dashboard_numbers_come_from_real_rows(world):
    w = world
    c = w["c"]
    empty = c.get("/api/lab/dashboard/").json()
    assert empty["open"] == {"ordered": 1, "sample_collected": 0, "processing": 0}
    assert empty["avg_report_hours"] is None and empty["today"]["orders"] == 1
    # Take the order to "report ready" four hours after the sample.
    start = timezone.now()
    c.post(f"/api/lab/orders/{w['oid']}/collect/")
    LabOrder.objects.filter(pk=w["oid"]).update(sample_collected_at=start - timedelta(hours=4))
    c.post(f"/api/lab/orders/{w['oid']}/process/")
    c.post(f"/api/lab/orders/{w['oid']}/ready/", {"file": SimpleUploadedFile("r.pdf", PDF)}, format="multipart")
    d = c.get("/api/lab/dashboard/").json()
    assert 3.9 <= d["avg_report_hours"] <= 4.1 and d["reports_counted"] == 1
    assert d["today"]["reports"] == 1 and d["daily_reports"]["values"][-1] == 1 and len(d["daily_reports"]["values"]) == 14
    assert d["money"]["unbilled_orders"] == 1
    assert d["top_tests"] == [{"name": "Complete blood count", "count": 1}, {"name": "Fasting blood sugar", "count": 1}]
    bid = c.post("/api/lab/bills/", {"order": w["oid"]}, format="json").json()["id"]
    assert c.get("/api/lab/dashboard/").json()["money"]["pending"] == 550
    c.post(f"/api/lab/bills/{bid}/complete/", {"method": "cash"}, format="json")
    m = c.get("/api/lab/dashboard/").json()["money"]
    assert (m["paid_this_month"], m["pending"], m["unbilled_orders"]) == (550, 0, 0)
    # Another lab's numbers stay its own.
    _, other_user = make_lab("Other Lab")
    assert client_for(other_user).get("/api/lab/dashboard/").json()["money"]["paid_this_month"] == 0
