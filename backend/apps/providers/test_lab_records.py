"""Lab reports into patients' medical records (owner request 2026-11-30, lab & pharmacy Step 2)."""

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.notifications.models import Notification
from apps.records.models import MedicalRecord, RecordAccess

from .models import Provider, ProviderAccount

User = get_user_model()
PDF = b"%PDF-1.4\n% a tiny test file\n"


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path)


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def make(kind="lab", name="City Diagnostics", approved=False):
    p = Provider.objects.create(kind=kind, name=name, city="Chennai", email=f"{name.split()[0].lower()}@x.com",
                                is_approved=approved)
    user = User.objects.create_user(p.email, "pw", role=kind, first_name=name)
    ProviderAccount.objects.create(user=user, provider=p)
    return p, user


@pytest.fixture
def world():
    lab, lab_user = make("lab")
    other, other_user = make("lab", "Other Lab")
    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila", last_name="R")
    profile = PatientProfile.for_user(patient)
    profile.gender = "female"
    profile.allergies = "Penicillin"
    profile.save()
    own = MedicalRecord.objects.create(patient=patient, title="My own scan", record_type="scan",
                                       file=SimpleUploadedFile("a.pdf", PDF), original_name="a.pdf",
                                       content_type="application/pdf", size=len(PDF), uploaded_by=patient)
    return {"lab": lab, "lab_user": lab_user, "other": other, "other_user": other_user, "patient": patient,
            "pid": profile.patient_id, "own": own}


def upload(c, pid, **extra):
    data = {"title": "CBC", "record_type": "lab_report", "record_date": "2026-11-29",
            "file": SimpleUploadedFile("cbc.pdf", PDF), **extra}
    return c.post(f"/api/provider/patients/{pid}/records/", data, format="multipart")


@pytest.mark.django_db
def test_a_lab_uploads_a_report_and_the_patient_sees_it(world, django_capture_on_commit_callbacks):
    w = world
    c = client_for(w["lab_user"])  # an UNCONNECTED lab may upload (owner decision 2026-11-30)
    assert not w["lab"].is_approved
    with django_capture_on_commit_callbacks(execute=True):
        r = upload(c, w["pid"].lower())  # IDs are case-insensitive
    assert r.status_code == 201, r.json()
    assert r.json()["uploaded_by_provider_name"] == "City Diagnostics"
    rec = MedicalRecord.objects.get(pk=r.json()["id"])
    assert (rec.patient, rec.uploaded_by_provider, rec.uploaded_by, rec.uploaded_by_hospital) == \
        (w["patient"], w["lab"], w["lab_user"], None)

    note = Notification.objects.get(user=w["patient"], kind="record_added")
    assert "City Diagnostics added “CBC”" in note.message

    mine = client_for(w["patient"]).get("/api/records/").json()
    mine = mine["results"] if isinstance(mine, dict) else mine
    assert {x["title"]: x["uploaded_by_provider_name"] for x in mine} == {"CBC": "City Diagnostics", "My own scan": None}
    # The patient can open it.
    assert client_for(w["patient"]).get(f"/api/records/{rec.id}/file/").status_code == 200


@pytest.mark.django_db
def test_a_lab_sees_only_its_own_uploads_never_other_records_or_health_details(world):
    w = world
    upload(client_for(w["lab_user"]), w["pid"])
    upload(client_for(w["other_user"]), w["pid"], title="Other lab's report")

    data = client_for(w["lab_user"]).get(f"/api/provider/patients/{w['pid']}/").json()
    # Name, ID, age, gender, plus only the phone/address the lab collected (2026-12-15): no health details.
    assert data["patient"] == {"patient_id": w["pid"], "name": "Nila R", "age": None, "gender": "Female",
                               "phone": "", "address": "", "added_by_lab": False}
    assert [x["title"] for x in data["records"]] == ["CBC"]
    assert "details" not in data and "Penicillin" not in str(data)

    # Files: its own opens; the patient's own record and another lab's are a 404.
    other_lab_record = MedicalRecord.objects.get(title="Other lab's report")
    c = client_for(w["lab_user"])
    mine = MedicalRecord.objects.get(title="CBC")
    assert c.get(f"/api/records/{mine.id}/file/").status_code == 200
    assert c.get(f"/api/records/{w['own'].id}/file/").status_code == 404
    assert c.get(f"/api/records/{other_lab_record.id}/file/").status_code == 404
    # The general record lookup stays closed to labs.
    assert c.get(f"/api/records/patients/{w['pid']}/").status_code == 403
    assert c.get("/api/provider/patients/P000000/").status_code == 404


@pytest.mark.django_db
def test_lab_lookups_and_file_opens_go_into_the_access_history(world):
    w = world
    c = client_for(w["lab_user"])
    rid = upload(c, w["pid"]).json()["id"]
    c.get(f"/api/provider/patients/{w['pid']}/")
    c.get(f"/api/records/{rid}/file/")
    log = client_for(w["patient"]).get("/api/records/access-log/").json()
    assert [(e["viewer_role"], e["viewer_name"], e["hospital_name"], e["action"]) for e in log] == [
        ("lab", "City Diagnostics", "City Diagnostics", "download"),
        ("lab", "City Diagnostics", "City Diagnostics", "view_list"),
    ]
    assert RecordAccess.objects.filter(viewer=w["lab_user"]).count() == 2


@pytest.mark.django_db
def test_doctors_and_hospitals_see_lab_reports_in_the_patients_records(world):
    w = world
    upload(client_for(w["lab_user"]), w["pid"])
    doctor = User.objects.create_user("doc@x.com", "pw", role="doctor", first_name="Asha")
    titles = [x["title"] for x in client_for(doctor).get(f"/api/records/patients/{w['pid']}/").json()["records"]]
    assert sorted(titles) == ["CBC", "My own scan"]


@pytest.mark.django_db
def test_each_side_deletes_only_its_own_copy(world):
    w = world
    c, patient = client_for(w["lab_user"]), client_for(w["patient"])
    rid = upload(c, w["pid"]).json()["id"]

    # Another lab can't delete it.
    assert client_for(w["other_user"]).delete(f"/api/provider/patients/{w['pid']}/records/{rid}/").status_code == 404
    # A lab can't delete the patient's own record.
    assert c.delete(f"/api/provider/patients/{w['pid']}/records/{w['own'].id}/").status_code == 404

    # The lab deletes: the patient keeps it.
    assert c.delete(f"/api/provider/patients/{w['pid']}/records/{rid}/").status_code == 204
    rec = MedicalRecord.objects.get(pk=rid)
    assert rec.hidden_for_provider and not rec.hidden_for_patient
    assert client_for(w["lab_user"]).get(f"/api/provider/patients/{w['pid']}/").json()["records"] == []
    # Then the patient deletes: the row is gone.
    assert patient.delete(f"/api/records/{rid}/").status_code == 204
    assert not MedicalRecord.objects.filter(pk=rid).exists()

    # The other order: the patient removes it first, the lab keeps its copy.
    rid = upload(c, w["pid"], title="Lipid profile").json()["id"]
    assert patient.delete(f"/api/records/{rid}/").status_code == 204
    rec = MedicalRecord.objects.get(pk=rid)
    assert rec.hidden_for_patient and not rec.hidden_for_provider
    assert [x["title"] for x in c.get(f"/api/provider/patients/{w['pid']}/").json()["records"]] == ["Lipid profile"]


@pytest.mark.django_db
def test_upload_rules(world):
    w = world
    c = client_for(w["lab_user"])
    assert upload(c, w["pid"], record_type="prescription").status_code == 400  # not a lab's kind of record
    assert upload(c, w["pid"], record_type="discharge").status_code == 400
    assert upload(c, w["pid"], record_type="xray", title="Chest X-ray").status_code == 201
    bad = {"title": "x", "record_type": "lab_report", "file": SimpleUploadedFile("x.pdf", b"not a pdf")}
    assert c.post(f"/api/provider/patients/{w['pid']}/records/", bad, format="multipart").status_code == 400
    assert upload(c, "P000000").status_code == 404


@pytest.mark.django_db
def test_only_lab_accounts_use_these_pages(world):
    w = world
    pharmacy, pharmacy_user = make("pharmacy", "Lake Pharmacy")
    hospital_user = User.objects.create_user("h@x.com", "pw", role="hospital")
    for who in (pharmacy_user, hospital_user, w["patient"]):
        assert client_for(who).get(f"/api/provider/patients/{w['pid']}/").status_code == 403
        assert upload(client_for(who), w["pid"]).status_code == 403
        assert client_for(who).get("/api/provider/reports/").status_code == 403
    # A pharmacy can't open a lab's upload either (prescriptions come in a later step).
    rid = upload(client_for(w["lab_user"]), w["pid"]).json()["id"]
    assert client_for(pharmacy_user).get(f"/api/records/{rid}/file/").status_code == 404


@pytest.mark.django_db
def test_reports_list_and_dashboard_counts(world):
    w = world
    c = client_for(w["lab_user"])
    upload(c, w["pid"])
    upload(c, w["pid"], title="Thyroid profile")
    upload(client_for(w["other_user"]), w["pid"], title="Not mine")
    data = c.get("/api/provider/reports/").json()
    assert data["count"] == 2
    assert [(x["title"], x["patient_id"], x["patient_name"]) for x in data["results"]] == \
        [("Thyroid profile", w["pid"], "Nila R"), ("CBC", w["pid"], "Nila R")]
    assert c.get("/api/provider/reports/?q=thyroid").json()["count"] == 1
    assert c.get(f"/api/provider/reports/?q={w['pid']}").json()["count"] == 2
    assert c.get("/api/provider/overview/").json()["reports"] == {"total": 2, "this_month": 2, "patients": 1, "orders_open": 0, "home_today": 0}
    pharmacy, pharmacy_user = make("pharmacy", "Lake Pharmacy")
    assert client_for(pharmacy_user).get("/api/provider/overview/").json()["reports"] is None
