"""Walk-in reports in one step, and bills split by customer (owner request 2026-12-14)."""

import json

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.hospitals.models import Hospital
from apps.notifications.models import Notification
from apps.providers.models import HospitalLink
from apps.records.models import MedicalRecord

from .models import LabBill, LabOrder
from .test_bills import PDF, client_for, make_lab, private_media, world  # noqa: F401  (fixtures)


def walk_in(w, *, tests=None, **extra):
    data = {"patient_id": w["pid"], "tests": json.dumps([{"name": "Ultrasound - hand", "price": 800}] if tests is None else tests),
            "file": SimpleUploadedFile("usg.pdf", PDF, content_type="application/pdf"), **extra}
    return w["c"].post("/api/lab/walk-in-reports/", data, format="multipart")


@pytest.mark.django_db
def test_a_walk_in_report_goes_to_the_patients_records_with_its_bill(world, django_capture_on_commit_callbacks):
    w = world
    with django_capture_on_commit_callbacks(execute=True):
        r = walk_in(w, record_type="scan", method="upi", discount="100")
    assert r.status_code == 201, r.json()
    bill = r.json()["bill"]
    assert (bill["total"], bill["status"], bill["method"]) == (700, "completed", "upi")
    assert (bill["source"], bill["order_kind"], bill["tests"]) == ("own", "Walk-in", ["Ultrasound - hand"])
    assert bill["report"]["title"] == "Ultrasound - hand report"

    order = LabOrder.objects.get(pk=r.json()["order"])
    assert order.status == LabOrder.Status.REPORT_READY and order.report_id == r.json()["report"]
    record = MedicalRecord.objects.get(pk=order.report_id)
    assert (record.patient, record.record_type, record.uploaded_by_provider) == (w["patient"], "scan", w["lab"])
    # The patient sees the report, the finished test and the bill.
    patient = client_for(w["patient"])
    assert [x["id"] for x in patient.get("/api/records/").json()] == [record.id]
    assert patient.get(f"/api/labs/orders/{order.id}/").json()["status"] == "report_ready"
    assert [b["number"] for b in patient.get("/api/labs/bills/").json()["bills"]] == [bill["number"]]
    assert Notification.objects.filter(user=w["patient"], kind="lab_report_ready").exists()
    # It is in the lab's Patient Reports.
    assert record.id in [x["id"] for x in w["c"].get(f"/api/provider/patients/{w['pid']}/").json()["records"]]


@pytest.mark.django_db
def test_unpaid_walk_in_and_wrong_input(world):
    w = world
    r = walk_in(w, tests=[{"name": "CBC", "price": 400}, {"name": "Sugar", "price": 150, "test": w["sugar"].id}])
    assert r.status_code == 201 and (r.json()["bill"]["status"], r.json()["bill"]["total"]) == ("pending", 550)
    before = LabOrder.objects.count()
    assert walk_in(w, record_type="prescription").status_code == 400
    assert walk_in(w, tests=[]).status_code == 400
    assert walk_in(w, tests=[{"name": "", "price": 10}]).status_code == 400
    assert walk_in(w, discount="5000").status_code == 400
    assert walk_in(w, method="bitcoin").status_code == 400
    assert w["c"].post("/api/lab/walk-in-reports/", {"patient_id": w["pid"], "tests": "[]"}).status_code == 400
    assert walk_in(w, patient_id="P000000").status_code == 400
    # Nothing half-made is left behind.
    assert LabOrder.objects.count() == before and LabBill.objects.count() == 1


@pytest.mark.django_db
def test_bills_split_into_customers_from_hospital_and_own(world):
    w = world
    abc = Hospital.objects.create(name="ABC Hospital", city="Chennai", is_approved=True)
    HospitalLink.objects.create(hospital=abc, provider=w["lab"], requested_by="provider", status="connected")
    walk_in(w, method="cash")  # own customer
    r = walk_in(w, hospital=str(abc.id))  # prescription from ABC
    assert r.json()["bill"]["source"] == "hospital" and r.json()["bill"]["source_hospital"] == "ABC Hospital"
    # A hospital the lab isn't connected with is refused.
    other = Hospital.objects.create(name="XYZ Hospital", city="Chennai", is_approved=True)
    assert walk_in(w, hospital=str(other.id)).status_code == 400

    all_ = w["c"].get("/api/lab/bills/").json()
    assert all_["counts"] == {"all": 2, "hospital": 1, "own": 1}
    hosp = w["c"].get("/api/lab/bills/?source=hospital").json()
    assert [b["source_hospital"] for b in hosp["bills"]] == ["ABC Hospital"] and hosp["totals"]["pending"] == 800
    own = w["c"].get("/api/lab/bills/?source=own").json()
    assert [b["source"] for b in own["bills"]] == ["own"] and own["totals"]["completed"] == 800


@pytest.mark.django_db
def test_test_orders_lists_online_orders_not_finished_walk_ins(world):
    w = world
    walk_in(w)
    ids = [o["id"] for o in w["c"].get("/api/lab/orders/?online=1").json()]
    # The world's walk-in order (still waiting for its sample) stays until done; the finished walk-in doesn't show.
    assert ids == [w["oid"]]


@pytest.mark.django_db
def test_the_lab_patients_list_has_tests_reports_and_payment(world):
    w = world
    abc = Hospital.objects.create(name="ABC Hospital", city="Chennai", is_approved=True)
    HospitalLink.objects.create(hospital=abc, provider=w["lab"], requested_by="provider", status="connected")
    walk_in(w, hospital=str(abc.id))  # ₹800, not paid
    data = w["c"].get("/api/lab/patients/").json()
    assert data["counts"] == {"all": 1, "hospital": 1, "own": 0}
    p = data["patients"][0]
    assert (p["patient_id"], p["name"], p["source"], p["hospitals"]) == (w["pid"], "Nila R", "hospital", ["ABC Hospital"])
    # The world's order (waiting for its sample) and the walk-in: two tests, one report, ₹800 waiting.
    assert (p["tests"], p["in_progress"], p["reports"], p["payment"], p["pending_amount"]) == (2, 1, 1, "pending", 800)
    assert p["last_tests"] == ["Ultrasound - hand"] and (p["phone"], p["address"]) == ("", "")
    assert p["last_bill"]["number"] == LabBill.objects.get().number
    assert w["c"].get("/api/lab/patients/?source=own").json()["patients"] == []
    assert len(w["c"].get("/api/lab/patients/?q=abc").json()["patients"]) == 1
    # Another lab sees nobody.
    _, other = make_lab("Other Labs")
    assert client_for(other).get("/api/lab/patients/").json()["patients"] == []


@pytest.mark.django_db
def test_patient_without_id_gets_an_account_and_the_lab_keeps_phone_and_address(world):
    """Owner request 2026-12-15: "Patient without ID" (like a hospital's New patient) + phone/address at the counter."""
    from apps.accounts.models import NO_EMAIL_DOMAIN, PatientProfile

    w = world
    r = w["c"].post("/api/lab/patients/", {"first_name": "Selvi", "last_name": "K", "phone": "98400 11111",
                                           "address": " 4,  Gandhi Street ", "gender": "female"}, format="json")
    assert r.status_code == 201, r.json()
    pid = r.json()["patient_id"]
    profile = PatientProfile.objects.select_related("user").get(patient_id=pid)
    assert profile.user.email.endswith(NO_EMAIL_DOMAIN) and not profile.user.has_usable_password()
    row = next(p for p in w["c"].get("/api/lab/patients/").json()["patients"] if p["patient_id"] == pid)
    assert (row["phone"], row["address"], row["visit"], row["tests"]) == ("98400 11111", "4, Gandhi Street", "Added by you", 0)
    card = w["c"].get(f"/api/provider/patients/{pid}/").json()["patient"]
    assert (card["name"], card["phone"], card["address"], card["added_by_lab"]) == ("Selvi K", "98400 11111", "4, Gandhi Street", True)
    assert w["c"].post("/api/lab/patients/", {"first_name": "", "phone": "12"}, format="json").status_code == 400

    # A walk-in report with a new phone/address updates the lab's copy; blank answers keep it.
    w["pid"] = pid
    assert walk_in(w, phone="044 2222 3333", address="New address").status_code == 201
    assert walk_in(w).status_code == 201
    row = next(p for p in w["c"].get("/api/lab/patients/").json()["patients"] if p["patient_id"] == pid)
    assert (row["phone"], row["address"], row["tests"]) == ("044 2222 3333", "New address", 2)
    assert w["c"].get("/api/lab/patients/", {"q": "2222 3333"}).json()["patients"][0]["patient_id"] == pid
    assert walk_in(w, phone="abc").status_code == 400
    # Another lab sees none of it.
    _, other = make_lab("Other Labs")
    assert client_for(other).get("/api/lab/patients/").json()["patients"] == []


@pytest.mark.django_db
def test_the_lab_sees_the_address_on_the_patients_profile(world):
    """Owner request 2026-12-15: with no address of the lab's own, the patient's profile address shows."""
    from apps.accounts.models import PatientProfile

    w = world
    profile = PatientProfile.objects.get(patient_id=w["pid"])
    profile.address = "9, Anna Nagar, Chennai"
    profile.save(update_fields=["address"])
    assert walk_in(w).status_code == 201
    row = next(p for p in w["c"].get("/api/lab/patients/").json()["patients"] if p["patient_id"] == w["pid"])
    assert row["address"] == "9, Anna Nagar, Chennai"
    assert w["c"].get(f"/api/provider/patients/{w['pid']}/").json()["patient"]["address"] == "9, Anna Nagar, Chennai"
