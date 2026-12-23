"""Lab Tests, orders, results and trends (owner request 2026-11-30, lab & pharmacy Step 3)."""

from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.notifications.models import Notification
from apps.providers.models import Provider, ProviderAccount, ProviderStaff
from apps.records.models import MedicalRecord, RecordAccess

from .models import LabOrder, LabResultValue, LabTest, LabTestParameter

User = get_user_model()
PDF = b"%PDF-1.4\n% a tiny test file\n"


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path)


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def make_lab(name="City Diagnostics", approved=True):
    lab = Provider.objects.create(kind="lab", name=name, city="Chennai", email=f"{name.split()[0].lower()}@x.com",
                                  is_approved=approved)
    user = User.objects.create_user(lab.email, "pw", role="lab", first_name=name)
    ProviderAccount.objects.create(user=user, provider=lab)
    return lab, user


@pytest.fixture
def world():
    lab, lab_user = make_lab()
    glucose = LabTest.objects.create(lab=lab, name="Fasting blood sugar", code="FBS", price=150)
    LabTestParameter.objects.create(test=glucose, name="Fasting glucose", unit="mg/dL", normal_low=70, normal_high=100)
    cbc = LabTest.objects.create(lab=lab, name="Complete blood count", code="CBC", price=400)
    LabTestParameter.objects.create(test=cbc, name="Haemoglobin", unit="g/dL", normal_low=12, normal_high=16, position=0)
    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila", last_name="R")
    doctor = User.objects.create_user("doc@x.com", "pw", role="doctor", first_name="Asha", last_name="K")
    tech = ProviderStaff.objects.create(provider=lab, kind="lab_technician", full_name="Priya", join_date="2026-01-01",
                                        monthly_salary=20000)
    path = ProviderStaff.objects.create(provider=lab, kind="pathologist", full_name="Dr. Rao", join_date="2026-01-01",
                                        monthly_salary=90000)
    return {"lab": lab, "lab_user": lab_user, "glucose": glucose, "cbc": cbc, "patient": patient, "doctor": doctor,
            "pid": PatientProfile.for_user(patient).patient_id, "tech": tech, "path": path}


def run_to_ready(c, oid, w, values):
    assert c.post(f"/api/lab/orders/{oid}/collect/", {"collected_by": w["tech"].id}, format="json").status_code == 200
    assert c.post(f"/api/lab/orders/{oid}/process/").status_code == 200
    r = c.put(f"/api/lab/orders/{oid}/results/", {"results": values}, format="json")
    assert r.status_code == 200, r.json()
    r = c.post(f"/api/lab/orders/{oid}/ready/", {"file": SimpleUploadedFile("r.pdf", PDF), "verified_by": w["path"].id},
               format="multipart")
    assert r.status_code == 200, r.json()
    return r.json()


# ---- Catalog ----

@pytest.mark.django_db
def test_the_lab_manages_its_catalog(world):
    w = world
    c = client_for(w["lab_user"])
    body = {"name": "Lipid  profile", "code": "LIP", "sample_type": "blood", "price": "800", "turnaround_hours": 24,
            "preparation": "Fasting 10–12 hours",
            "parameters": [{"name": "Total cholesterol", "unit": "mg/dL", "normal_high": "200"},
                           {"name": "HDL", "unit": "mg/dL", "normal_low": "40"}]}
    r = c.post("/api/lab/tests/", body, format="json")
    assert r.status_code == 201, r.json()
    assert r.json()["name"] == "Lipid profile" and [p["name"] for p in r.json()["parameters"]] == ["Total cholesterol", "HDL"]
    tid = r.json()["id"]
    assert c.post("/api/lab/tests/", {**body, "name": "lipid profile"}, format="json").status_code == 400  # same name
    assert c.post("/api/lab/tests/", {**body, "name": "X1", "price": "-1"}, format="json").status_code == 400
    bad = {**body, "name": "X2", "parameters": [{"name": "A", "normal_low": "5", "normal_high": "1"}]}
    assert c.post("/api/lab/tests/", bad, format="json").status_code == 400

    # Edit: rename one value, drop the other; switch it off.
    hdl = r.json()["parameters"][1]
    r = c.patch(f"/api/lab/tests/{tid}/", {"is_active": False, "parameters": [{**hdl, "name": "HDL cholesterol"}]},
                format="json")
    assert r.status_code == 200, r.json()
    assert [p["name"] for p in r.json()["parameters"]] == ["HDL cholesterol"] and r.json()["is_active"] is False

    # Another lab never sees or edits it.
    other, other_user = make_lab("Other Lab")
    assert client_for(other_user).get(f"/api/lab/tests/{tid}/").status_code == 404
    assert client_for(other_user).get("/api/lab/tests/").json() == []
    pharmacy = Provider.objects.create(kind="pharmacy", name="P", city="C", email="p@x.com")
    pu = User.objects.create_user("p@x.com", "pw", role="pharmacy")
    ProviderAccount.objects.create(user=pu, provider=pharmacy)
    assert client_for(pu).get("/api/lab/tests/").status_code == 403


# ---- The whole journey ----

@pytest.mark.django_db
def test_a_patient_books_tests_and_follows_them_to_the_report(world, django_capture_on_commit_callbacks):
    w = world
    patient, lab = client_for(w["patient"]), client_for(w["lab_user"])

    labs = patient.get("/api/labs/").json()
    assert [(x["name"], [t["name"] for t in x["tests"]]) for x in labs] == \
        [("City Diagnostics", ["Complete blood count", "Fasting blood sugar"])]

    with django_capture_on_commit_callbacks(execute=True):
        r = patient.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["glucose"].id, w["cbc"].id, w["glucose"].id],
                                               "notes": "Morning is best"}, format="json")
    assert r.status_code == 201, r.json()
    oid = r.json()["id"]
    assert (r.json()["status"], r.json()["source"], r.json()["total"]) == ("ordered", "patient", "550.00")
    assert [i["name"] for i in r.json()["items"]] == ["Fasting blood sugar", "Complete blood count"]  # no duplicate
    assert Notification.objects.filter(user=w["lab_user"], kind="lab_order_new").exists()

    # The lab sees it, with what each test measures (for the results form).
    order = lab.get(f"/api/lab/orders/{oid}/").json()
    assert order["patient"] == {"patient_id": w["pid"], "name": "Nila R"}
    assert order["items"][0]["parameters"][0]["name"] == "Fasting glucose"

    # Steps must go in order.
    assert lab.post(f"/api/lab/orders/{oid}/process/").status_code == 400
    assert lab.post(f"/api/lab/orders/{oid}/ready/", {"file": SimpleUploadedFile("r.pdf", PDF)}, format="multipart").status_code == 400

    items = {i["name"]: i for i in order["items"]}
    g, h = items["Fasting blood sugar"], items["Complete blood count"]
    values = [{"item": g["id"], "parameter": g["parameters"][0]["id"], "value": "126"},
              {"item": h["id"], "parameter": h["parameters"][0]["id"], "value": "13.1"},
              {"item": h["id"], "name": "Platelets", "unit": "lakh/µL", "low": "1.5", "high": "4.5", "value": "1.2"}]

    # Before the report is ready, the patient sees no values.
    assert lab.post(f"/api/lab/orders/{oid}/collect/", {"collected_by": w["tech"].id}, format="json").status_code == 200
    lab.post(f"/api/lab/orders/{oid}/process/")
    lab.put(f"/api/lab/orders/{oid}/results/", {"results": values}, format="json")
    mine = patient.get(f"/api/labs/orders/{oid}/").json()
    assert mine["status"] == "processing" and all("results" not in i for i in mine["items"])
    assert mine["sample_id"].startswith("CD-") and mine["collected_by_name"] == "Priya"
    assert mine["can_cancel"] is False  # the sample is taken: only the lab can cancel now

    with django_capture_on_commit_callbacks(execute=True):
        r = lab.post(f"/api/lab/orders/{oid}/ready/", {"file": SimpleUploadedFile("r.pdf", PDF), "verified_by": w["path"].id},
                     format="multipart")
    assert r.status_code == 200, r.json()
    assert r.json()["verified_by_name"] == "Dr. Rao"

    # The report is in the patient's records, uploaded by the lab.
    rec = MedicalRecord.objects.get(pk=r.json()["report_id"])
    assert (rec.patient, rec.uploaded_by_provider, rec.record_type) == (w["patient"], w["lab"], "lab_report")
    assert rec.title == "Fasting blood sugar, Complete blood count report"
    assert Notification.objects.filter(user=w["patient"], kind="lab_report_ready").exists()

    # Now the patient sees the values, flagged.
    mine = patient.get(f"/api/labs/orders/{oid}/").json()
    flags = {v["name"]: (v["value"], v["flag"]) for i in mine["items"] for v in i["results"]}
    assert flags == {"Fasting glucose": ("126.000", "high"), "Haemoglobin": ("13.100", "normal"),
                     "Platelets": ("1.200", "low")}
    assert lab.put(f"/api/lab/orders/{oid}/results/", {"results": values}, format="json").status_code == 400  # locked


@pytest.mark.django_db
def test_a_doctor_recommends_tests_and_the_patient_books_them_at_a_lab_of_their_choice(world, django_capture_on_commit_callbacks):
    """Owner decision 2026-12-01 ("option 2"): the doctor names the tests, never the lab; the patient books them."""
    w = world
    doc, pat = client_for(w["doctor"]), client_for(w["patient"])
    # Doctors no longer place lab orders.
    r = doc.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["glucose"].id], "patient_id": w["pid"]}, format="json")
    assert r.status_code == 400
    # The doctor's suggestions: test names connected labs offer.
    assert doc.get("/api/labs/test-names/?q=sugar").json() == ["Fasting blood sugar"]
    assert pat.get("/api/labs/test-names/").status_code == 403

    with django_capture_on_commit_callbacks(execute=True):
        r = doc.post("/api/labs/recommendations/", {"patient_id": w["pid"].lower(), "tests": ["Fasting glucose", " fasting  GLUCOSE ", "HbA1c"],
                                                    "notes": "Suspected diabetes"}, format="json")
    assert r.status_code == 201, r.json()
    rec = r.json()
    assert rec["tests"] == ["Fasting glucose", "HbA1c"] and rec["status"] == "open" and rec["order"] is None
    assert rec["patient"]["patient_id"] == w["pid"] and rec["doctor_name"] == "Dr. Asha K"
    assert Notification.objects.filter(user=w["patient"], kind="lab_recommended", message__contains="Dr. Asha K recommends").exists()
    assert [x["id"] for x in pat.get("/api/labs/recommendations/").json()] == [rec["id"]]
    assert pat.post("/api/labs/recommendations/", {"patient_id": w["pid"], "tests": ["X"]}, format="json").status_code == 400
    assert doc.post("/api/labs/recommendations/", {"patient_id": "P000000", "tests": ["X"]}, format="json").status_code == 400
    assert doc.post("/api/labs/recommendations/", {"patient_id": w["pid"], "tests": []}, format="json").status_code == 400

    # The patient books it at the lab they choose; the doctor can follow the order to the report (no notifications).
    with django_capture_on_commit_callbacks(execute=True):
        r = pat.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["glucose"].id], "recommendation": rec["id"]}, format="json")
    assert r.status_code == 201, r.json()
    oid = r.json()["id"]
    assert r.json()["source"] == "patient" and r.json()["notes"] == "Recommended by Dr. Asha K"
    assert not Notification.objects.filter(user=w["doctor"]).exists()  # doctors get no lab notifications (2026-12-15)
    seen = doc.get("/api/labs/recommendations/").json()[0]
    assert seen["status"] == "booked" and seen["order"]["id"] == oid and seen["order"]["lab_name"] == "City Diagnostics"
    assert [o["id"] for o in doc.get("/api/labs/orders/").json()] == [oid]
    assert doc.post(f"/api/labs/orders/{oid}/cancel/").status_code in (400, 404)  # only the patient cancels it
    # A booked recommendation can't be booked twice.
    again = pat.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["glucose"].id], "recommendation": rec["id"]}, format="json")
    assert again.status_code == 400 and LabOrder.objects.filter(patient=w["patient"]).count() == 1

    order = client_for(w["lab_user"]).get(f"/api/lab/orders/{oid}/").json()
    item = order["items"][0]
    with django_capture_on_commit_callbacks(execute=True):
        run_to_ready(client_for(w["lab_user"]), oid, w,
                     [{"item": item["id"], "parameter": item["parameters"][0]["id"], "value": "92"}])
    assert not Notification.objects.filter(user=w["doctor"]).exists()  # not even when the report is ready
    assert doc.get(f"/api/labs/orders/{oid}/").json()["items"][0]["results"][0]["flag"] == "normal"

    # Another doctor sees nothing of it; another patient can't use it.
    other = User.objects.create_user("doc2@x.com", "pw", role="doctor")
    assert client_for(other).get("/api/labs/recommendations/").json() == []
    assert client_for(other).get(f"/api/labs/orders/{oid}/").status_code == 404
    stranger = User.objects.create_user("p2@x.com", "pw")
    rec2 = doc.post("/api/labs/recommendations/", {"patient_id": w["pid"], "tests": ["CBC"]}, format="json").json()
    r = client_for(stranger).post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["cbc"].id], "recommendation": rec2["id"]}, format="json")
    assert r.status_code == 400 and not LabOrder.objects.filter(patient=stranger).exists()  # nothing half-saved

    # Done elsewhere: the patient closes it (the doctor isn't notified); closed can't be booked or closed again.
    with django_capture_on_commit_callbacks(execute=True):
        r = pat.post(f"/api/labs/recommendations/{rec2['id']}/close/", {"note": "Done at the hospital lab"}, format="json")
    assert r.status_code == 200 and r.json()["status"] == "closed" and r.json()["closed_note"] == "Done at the hospital lab"
    assert not Notification.objects.filter(user=w["doctor"]).exists()
    assert pat.post(f"/api/labs/recommendations/{rec2['id']}/close/").status_code == 400
    assert pat.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["cbc"].id], "recommendation": rec2["id"]},
                    format="json").status_code == 400


@pytest.mark.django_db
def test_walk_in_orders_by_the_lab_are_logged_and_work_for_unconnected_labs(world):
    w = world
    lab, lab_user = make_lab("Small Lab", approved=False)
    t = LabTest.objects.create(lab=lab, name="Urine routine", sample_type="urine", price=100)
    r = client_for(lab_user).post("/api/lab/orders/", {"patient_id": w["pid"].lower(), "tests": [t.id]}, format="json")
    assert r.status_code == 201, r.json()
    assert r.json()["source"] == "lab"
    assert RecordAccess.objects.filter(patient=w["patient"], viewer=lab_user, hospital_name="Small Lab").exists()
    assert client_for(lab_user).post("/api/lab/orders/", {"patient_id": "P000000", "tests": [t.id]}, format="json").status_code == 400
    # Unconnected labs are invisible to patients and doctors, and can't be ordered from.
    assert "Small Lab" not in [x["name"] for x in client_for(w["patient"]).get("/api/labs/").json()]
    r = client_for(w["patient"]).post("/api/labs/orders/", {"lab": lab.id, "tests": [t.id]}, format="json")
    assert r.status_code == 400


@pytest.mark.django_db
def test_order_rules(world):
    w = world
    p = client_for(w["patient"])
    other_lab, _ = make_lab("Other Lab")
    foreign = LabTest.objects.create(lab=other_lab, name="X", price=1)
    assert p.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": []}, format="json").status_code == 400
    assert p.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [foreign.id]}, format="json").status_code == 400
    w["cbc"].is_active = False
    w["cbc"].save()
    assert p.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["cbc"].id]}, format="json").status_code == 400
    # Hospitals, labs and pharmacies don't use the patient/doctor ordering.
    assert client_for(w["lab_user"]).post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["glucose"].id]},
                                          format="json").status_code == 403


@pytest.mark.django_db
def test_cancelling(world, django_capture_on_commit_callbacks):
    w = world
    p, lab = client_for(w["patient"]), client_for(w["lab_user"])
    oid = p.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["glucose"].id]}, format="json").json()["id"]
    with django_capture_on_commit_callbacks(execute=True):
        r = p.post(f"/api/labs/orders/{oid}/cancel/")
    assert r.json()["status"] == "cancelled"
    assert Notification.objects.filter(user=w["lab_user"], kind="lab_order_cancelled").exists()
    assert lab.post(f"/api/lab/orders/{oid}/collect/").status_code == 400

    oid = p.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["glucose"].id]}, format="json").json()["id"]
    lab.post(f"/api/lab/orders/{oid}/collect/")
    assert p.post(f"/api/labs/orders/{oid}/cancel/").status_code == 400  # sample taken
    assert lab.post(f"/api/lab/orders/{oid}/cancel/", {}, format="json").status_code == 400  # needs a reason
    with django_capture_on_commit_callbacks(execute=True):
        r = lab.post(f"/api/lab/orders/{oid}/cancel/", {"reason": "Sample haemolysed, please come again"}, format="json")
    assert r.json()["cancel_reason"] == "Sample haemolysed, please come again"
    assert Notification.objects.filter(user=w["patient"], kind="lab_order_cancelled", message__contains="haemolysed").exists()


@pytest.mark.django_db
def test_results_input_is_checked(world):
    w = world
    lab = client_for(w["lab_user"])
    oid = lab.post("/api/lab/orders/", {"patient_id": w["pid"], "tests": [w["glucose"].id]}, format="json").json()["id"]
    item = lab.get(f"/api/lab/orders/{oid}/").json()["items"][0]
    assert lab.put(f"/api/lab/orders/{oid}/results/", {"results": []}, format="json").status_code == 400  # not collected
    lab.post(f"/api/lab/orders/{oid}/collect/")
    put = lambda rows: lab.put(f"/api/lab/orders/{oid}/results/", {"results": rows}, format="json")  # noqa: E731
    assert put([{"item": 999999, "name": "A", "value": "1"}]).status_code == 400
    assert put([{"item": item["id"], "name": "A", "value": "abc"}]).status_code == 400
    assert put([{"item": item["id"], "parameter": w["cbc"].parameters.first().id, "value": "1"}]).status_code == 400
    assert put([{"item": item["id"], "name": "A", "value": "1"}, {"item": item["id"], "name": "a", "value": "2"}]).status_code == 400
    assert put([{"item": item["id"], "name": "A", "value": "1", "low": "5", "high": "2"}]).status_code == 400
    assert put([{"item": item["id"], "name": "Empty", "value": ""}]).status_code == 200  # skipped, not an error
    assert LabResultValue.objects.count() == 0
    # The catalog's range is copied: changing the catalog later doesn't rewrite the result.
    param = w["glucose"].parameters.first()
    put([{"item": item["id"], "parameter": param.id, "value": "99"}])
    param.normal_high = 90
    param.save()
    v = LabResultValue.objects.get()
    assert (v.normal_high, v.flag) == (100, "normal")
    # Collecting: an employee of ANOTHER lab is refused; sample IDs run per lab per day.
    other, _ = make_lab("Other Lab")
    stranger = ProviderStaff.objects.create(provider=other, kind="lab_technician", full_name="X", join_date="2026-01-01",
                                            monthly_salary=1)
    oid2 = lab.post("/api/lab/orders/", {"patient_id": w["pid"], "tests": [w["glucose"].id]}, format="json").json()["id"]
    assert lab.post(f"/api/lab/orders/{oid2}/collect/", {"collected_by": stranger.id}, format="json").status_code == 400
    first = LabOrder.objects.get(pk=oid).sample_id
    second = lab.post(f"/api/lab/orders/{oid2}/collect/").json()["sample_id"]
    assert first.endswith("-001") and second.endswith("-002") and first[:-3] == second[:-3]


@pytest.mark.django_db
def test_sample_ids_are_unique_per_lab_in_the_database(world):
    w = world
    a = LabOrder.objects.create(lab=w["lab"], patient=w["patient"], source="lab", sample_id="CD-1")
    assert a
    with pytest.raises(IntegrityError), transaction.atomic():
        LabOrder.objects.create(lab=w["lab"], patient=w["patient"], source="lab", sample_id="CD-1")
    LabOrder.objects.create(lab=w["lab"], patient=w["patient"], source="lab")  # empty IDs don't clash
    LabOrder.objects.create(lab=w["lab"], patient=w["patient"], source="lab")


@pytest.mark.django_db
def test_trends_show_the_patients_own_finished_values(world, monkeypatch):
    w = world
    lab = client_for(w["lab_user"])
    start = timezone.now()  # read once: the loop below replaces timezone.now
    for days_ago, value in ((60, "130"), (30, "110"), (0, "95")):
        when = start - timedelta(days=days_ago)
        monkeypatch.setattr(timezone, "now", lambda when=when: when)
        oid = lab.post("/api/lab/orders/", {"patient_id": w["pid"], "tests": [w["glucose"].id]}, format="json").json()["id"]
        item = lab.get(f"/api/lab/orders/{oid}/").json()["items"][0]
        run_to_ready(lab, oid, w, [{"item": item["id"], "parameter": item["parameters"][0]["id"], "value": value}])
    # An unfinished order doesn't count.
    oid = lab.post("/api/lab/orders/", {"patient_id": w["pid"], "tests": [w["glucose"].id]}, format="json").json()["id"]
    lab.post(f"/api/lab/orders/{oid}/collect/")
    item = lab.get(f"/api/lab/orders/{oid}/").json()["items"][0]
    lab.put(f"/api/lab/orders/{oid}/results/", {"results": [{"item": item["id"], "name": "Fasting glucose", "value": "300"}]},
            format="json")

    trends = client_for(w["patient"]).get("/api/labs/trends/").json()
    assert len(trends) == 1
    t = trends[0]
    assert (t["name"], t["unit"]) == ("Fasting glucose", "mg/dL")
    assert [(p["value"], p["flag"]) for p in t["points"]] == [("130.000", "high"), ("110.000", "high"), ("95.000", "normal")]
    assert t["latest"]["value"] == "95.000"
    # Only the patient's own; doctors and labs don't use this endpoint.
    other = User.objects.create_user("x@x.com", "pw")
    assert client_for(other).get("/api/labs/trends/").json() == []
    assert client_for(w["doctor"]).get("/api/labs/trends/").status_code == 403


@pytest.mark.django_db
def test_a_connected_labs_public_profile(world):
    """The lab's profile on Lab Tests (2026-12-23): real details only, and no private ones (email, staff, bills)."""
    from datetime import time

    from apps.labs.models import LabCollectionHours

    w = world
    LabCollectionHours.objects.create(lab=w["lab"], weekday=0, start_time=time(6, 30), end_time=time(10, 30))
    lab = client_for(w["patient"]).get("/api/labs/").json()[0]
    assert lab["home_collection"] is True
    assert lab["collection_hours"] == [{"weekday": 0, "start": "06:30", "end": "10:30"}]
    assert lab["logo_url"] is None  # no logo uploaded
    assert lab["connected_since"] is not None
    assert {"latitude", "longitude", "location_verified"} <= set(lab)
    assert not {"email", "staff", "bills", "monthly_salary"} & set(lab)
