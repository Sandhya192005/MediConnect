"""A doctor's connection with MediConnect (owner request 2026-12-17)."""

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.hospitals.models import Hospital
from apps.notifications.models import Notification

from .models import DoctorConnectionRequest, DoctorProfile, WeeklyAvailability

User = get_user_model()
ME = "/api/doctors/me/connection/"
PLATFORM = "/api/platform/doctor-requests/"
PDF = b"%PDF-1.4\n% test\n%%EOF\n"


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


@pytest.fixture
def world(settings, db):
    settings.NEW_DOCTORS_CONNECTED = False  # the real rule: a new doctor starts not connected
    hospital = Hospital.objects.create(name="Lake Hospital", city="Chennai", source="account", is_approved=True)
    doc = User.objects.create_user("new.doc@example.com", "pw", role="doctor", first_name="Nila", last_name="Ravi")
    profile = DoctorProfile.objects.get(user=doc)
    profile.hospital = hospital
    profile.save()
    from datetime import time

    WeeklyAvailability.objects.create(doctor=profile, weekday=0, start_time=time(9), end_time=time(12))
    patient = User.objects.create_user("pat@example.com", "pw", role="patient", first_name="Pat")
    boss = User.objects.create_superuser("boss@example.com", "pw")
    return {"doc": doc, "profile": profile, "hospital": hospital, "patient": patient, "boss": boss}


def listed() -> list[int]:
    """Doctor ids patients see on /api/doctors/."""
    data = APIClient().get("/api/doctors/").json()
    return [d["id"] for d in (data["results"] if isinstance(data, dict) else data)]


def upload_required(c):
    for t in ("medical_registration", "medical_degree", "photo_id"):
        r = c.post("/api/business-documents/", {"doc_type": t, "file": SimpleUploadedFile(f"{t}.pdf", PDF, "application/pdf")},
                   format="multipart")
        assert r.status_code == 201, r.json()


def test_a_new_doctor_is_not_bookable_and_cant_open_records_until_connected(world, django_capture_on_commit_callbacks):
    w = world
    doc, boss = client_for(w["doc"]), client_for(w["boss"])
    pid = PatientProfile.for_user(w["patient"]).patient_id
    assert doc.get(ME).json()["connected"] is False
    assert not w["profile"].is_bookable
    assert w["profile"].id not in listed()
    r = doc.get(f"/api/records/patients/{pid}/")
    assert r.status_code == 403 and "isn't connected" in r.json()["detail"]

    # Documents first: the request needs the three required ones (the specialist degree is optional).
    listing = doc.get("/api/business-documents/").json()
    assert listing["kind"] == "doctor" and len(listing["missing"]) == 3
    assert "documents" in doc.post(ME, {}, format="json").json()
    upload_required(doc)
    with django_capture_on_commit_callbacks(execute=True):
        r = doc.post(ME, {"message": "Cardiologist at Lake Hospital"}, format="json")
    assert r.status_code == 201 and r.json()["status"] == "pending"
    assert Notification.objects.filter(user=w["boss"], kind="doctor_connect_request").exists()
    assert "already waiting" in str(doc.post(ME, {}, format="json").json())

    # The platform admin sees it with the documents, and approves.
    [req] = boss.get(f"{PLATFORM}?status=pending").json()
    assert req["doctor_name"] == "Dr. Nila Ravi" and req["missing_documents"] == []
    assert boss.get(f"/api/business-documents/{req['documents'][0]['document']['id']}/file/").status_code == 200
    assert boss.post(f"{PLATFORM}{req['id']}/decline/", {}, format="json").status_code == 400  # a reason is needed
    with django_capture_on_commit_callbacks(execute=True):
        assert boss.post(f"{PLATFORM}{req['id']}/approve/", {}, format="json").status_code == 200
    w["profile"].refresh_from_db()
    assert w["profile"].is_verified and w["profile"].is_bookable and w["profile"].id in listed()
    assert Notification.objects.filter(user=w["doc"], kind="doctor_connection_approved", link="/settings").exists()
    assert doc.get(f"/api/records/patients/{pid}/").status_code == 200

    # Leaving: needs a reason; then not bookable and no records again, and can ask again.
    assert doc.post(f"{ME}leave/", {"reason": " "}, format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        assert doc.post(f"{ME}leave/", {"reason": "Moving abroad"}, format="json").json()["status"] == "left"
    w["profile"].refresh_from_db()
    assert not w["profile"].is_bookable
    assert doc.get(f"/api/records/patients/{pid}/").status_code == 403
    assert Notification.objects.filter(user=w["boss"], kind="doctor_left").exists()
    assert doc.post(ME, {}, format="json").status_code == 201


def test_withdraw_changes_and_disconnect(world, django_capture_on_commit_callbacks):
    w = world
    doc, boss = client_for(w["doc"]), client_for(w["boss"])
    upload_required(doc)
    doc.post(ME, {}, format="json")
    assert doc.post(f"{ME}withdraw/").json()["status"] == "withdrawn"
    assert doc.post(f"{ME}withdraw/").status_code == 400
    req = doc.post(ME, {}, format="json").json()
    # Documents are locked while MediConnect checks them.
    r = doc.post("/api/business-documents/", {"doc_type": "photo_id", "file": SimpleUploadedFile("id.pdf", PDF, "application/pdf")},
                 format="multipart")
    assert r.status_code == 400
    boss.post(f"{PLATFORM}{req['id']}/ask-changes/", {"note": "The ID is blurred"}, format="json")
    upload_required(doc)  # open again
    again = doc.post(ME, {}, format="json").json()
    assert again["id"] == req["id"] and again["status"] == "pending"  # the same request, sent again
    boss.post(f"{PLATFORM}{req['id']}/approve/", {}, format="json")
    with django_capture_on_commit_callbacks(execute=True):
        assert boss.post(f"/api/platform/connected-doctors/{w['profile'].id}/disconnect/", {}, format="json").status_code == 400
        assert boss.post(f"/api/platform/connected-doctors/{w['profile'].id}/disconnect/", {"note": "Registration expired"},
                         format="json").status_code == 200
    w["profile"].refresh_from_db()
    assert not w["profile"].is_verified
    assert Notification.objects.filter(user=w["doc"], kind="doctor_disconnected").exists()
    assert DoctorConnectionRequest.objects.filter(doctor=w["profile"]).first().status == "disconnected"


def test_only_the_right_people(world):
    w = world
    assert client_for(w["patient"]).get(ME).status_code == 403
    assert client_for(w["doc"]).get(PLATFORM).status_code == 403
    assert client_for(w["patient"]).post(f"{ME}leave/", {"reason": "x"}, format="json").status_code == 403


def test_connected_doctors_lists_every_connected_doctor_with_details(world, settings):
    """Connected Doctors (2026-12-17) also lists doctors kept connected from before, who never sent a request."""
    w = world
    boss = client_for(w["boss"])
    settings.NEW_DOCTORS_CONNECTED = True
    old = User.objects.create_user("old.doc@example.com", "pw", role="doctor", first_name="Jeya", last_name="Old")
    old_profile = DoctorProfile.objects.get(user=old)
    assert not old_profile.connection_requests.exists()
    listed = boss.get("/api/platform/connected-doctors/").json()
    assert [d["name"] for d in listed] == ["Dr. Jeya Old"]  # the new doctor isn't connected yet
    assert boss.get("/api/platform/connected-doctors/?q=nothing").json() == []
    detail = boss.get(f"/api/platform/connected-doctors/{old_profile.id}/").json()
    assert detail["email"] == "old.doc@example.com" and detail["work"]["completed"] == 0 and detail["history"] == []
    assert boss.get(f"/api/platform/connected-doctors/{w['profile'].id}/").status_code == 404  # not connected
    assert client_for(w["doc"]).get("/api/platform/connected-doctors/").status_code == 403


def test_the_request_list_is_fresh_on_every_call(world):
    """Regression (2026-12-17): the unfiltered list (All requests) must not reuse a cached, shared queryset."""
    w = world
    doc, boss = client_for(w["doc"]), client_for(w["boss"])
    assert boss.get(PLATFORM).json() == []
    upload_required(doc)
    doc.post(ME, {}, format="json")
    [req] = boss.get(PLATFORM).json()
    boss.post(f"{PLATFORM}{req['id']}/approve/", {}, format="json")
    assert [r["status"] for r in boss.get(PLATFORM).json()] == ["approved"]


def test_the_platform_admin_views_a_waiting_doctor_and_their_documents_before_approving(world):
    """Owner request 2026-12-17: View details (with the documents) works for a request, before approving."""
    w = world
    doc, boss = client_for(w["doc"]), client_for(w["boss"])
    detail = f"/api/platform/connected-doctors/{w['profile'].id}/"
    assert boss.get(detail).status_code == 404
    upload_required(doc)
    doc.post(ME, {}, format="json")
    d = boss.get(detail).json()
    assert d["connected"] is False and d["request_status"] == "pending"
    assert sum(1 for x in d["documents"] if x["document"]) == 3
    assert w["profile"].id not in [x["id"] for x in boss.get("/api/platform/connected-doctors/").json()]  # list: connected only
