"""Documents with a connection request (owner request 2026-12-04)."""

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from apps.hospitals.models import ConnectionRequest, Hospital
from apps.notifications.models import Notification
from apps.providers.models import Provider, ProviderAccount
from apps.staff.models import HospitalAdmin

from .models import BusinessDocument
from .testing import PDF

User = get_user_model()
DOCS = "/api/business-documents/"


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def pdf(name="licence.pdf"):
    return SimpleUploadedFile(name, PDF, content_type="application/pdf")


@pytest.fixture
def world():
    hospital = Hospital.objects.create(name="Sunrise Clinic", city="Chennai", source="account", is_approved=False)
    manager = User.objects.create_user("manager@sunrise.example", "pw", role="hospital")
    HospitalAdmin.objects.create(user=manager, hospital=hospital)
    shop = Provider.objects.create(kind="pharmacy", name="Lake Medicals", email="shop@lake.example", city="Chennai")
    shop_user = User.objects.create_user("shop@lake.example", "pw", role="pharmacy")
    ProviderAccount.objects.create(user=shop_user, provider=shop)
    boss = User.objects.create_superuser("owner@example.com", "pw")
    patient = User.objects.create_user("pat@example.com", "pw", role="patient")
    return {"hospital": hospital, "manager": manager, "shop": shop, "shop_user": shop_user, "boss": boss, "patient": patient}


ASK = {"address": "12 Lake Road, Anna Nagar", "phone": "044 1234 5678"}


@pytest.mark.django_db
def test_a_pharmacy_uploads_its_documents_and_the_admin_checks_them(world, django_capture_on_commit_callbacks):
    shop, boss = client_for(world["shop_user"]), client_for(world["boss"])
    listed = shop.get(DOCS).json()
    assert (listed["kind"], listed["editable"]) == ("pharmacy", True)
    assert [(d["type"], d["required"]) for d in listed["documents"]] == [
        ("drug_licence", True), ("pharmacist_registration", True), ("gst", False), ("shop_establishment", False)]

    # A required document missing: the request can't be sent.
    shop.post(DOCS, {"doc_type": "drug_licence", "file": pdf()}, format="multipart")
    r = shop.post("/api/provider/connection/", ASK, format="json")
    assert r.status_code == 400 and "Registered pharmacist's certificate" in r.json()["documents"]
    # Only real PDF/JPG/PNG files, only this kind's document types.
    fake = SimpleUploadedFile("x.pdf", b"MZ not a pdf", content_type="application/pdf")
    assert "real PDF" in str(shop.post(DOCS, {"doc_type": "pharmacist_registration", "file": fake}, format="multipart").json())
    assert shop.post(DOCS, {"doc_type": "nabh", "file": pdf()}, format="multipart").status_code == 400
    # Uploading again replaces it (one per type), and the old file goes.
    shop.post(DOCS, {"doc_type": "pharmacist_registration", "file": pdf("old.pdf")}, format="multipart")
    old = BusinessDocument.objects.get(doc_type="pharmacist_registration")
    old_name = old.file.name
    with django_capture_on_commit_callbacks(execute=True):
        shop.post(DOCS, {"doc_type": "pharmacist_registration", "file": pdf("pharmacist.pdf")}, format="multipart")
    assert BusinessDocument.objects.filter(provider=world["shop"]).count() == 2
    assert not old.file.storage.exists(old_name)

    with django_capture_on_commit_callbacks(execute=True):
        assert shop.post("/api/provider/connection/", ASK, format="json").status_code == 201
    # Locked while MediConnect checks them.
    assert shop.get(DOCS).json()["editable"] is False
    assert shop.post(DOCS, {"doc_type": "gst", "file": pdf()}, format="multipart").status_code == 400
    doc = BusinessDocument.objects.get(doc_type="drug_licence")
    assert shop.delete(f"{DOCS}{doc.id}/").status_code == 400

    # The admin sees them with the request and opens them.
    req = boss.get("/api/platform/provider-requests/?status=pending").json()[0]
    assert req["missing_documents"] == []
    files = {d["type"]: d["document"] for d in req["documents"]}
    assert files["drug_licence"]["original_name"] == "licence.pdf" and files["gst"] is None
    got = boss.get(f"{DOCS}{doc.id}/file/")
    assert got.status_code == 200 and b"".join(got.streaming_content) == PDF and got["Cache-Control"] == "private, no-store"

    # Ask for changes: back to the pharmacy with the note; documents open again; the same request is sent again.
    assert boss.post(f"/api/platform/provider-requests/{req['id']}/ask-changes/", {}, format="json").status_code == 400  # a note
    with django_capture_on_commit_callbacks(execute=True):
        r = boss.post(f"/api/platform/provider-requests/{req['id']}/ask-changes/", {"note": "The licence is expired"}, format="json")
    assert r.json()["status"] == "changes"
    assert Notification.objects.filter(user=world["shop_user"], title="MediConnect asked for changes").exists()
    assert shop.get(DOCS).json()["editable"] is True
    assert shop.get("/api/provider/connection/").json()["request"]["admin_note"] == "The licence is expired"
    shop.post(DOCS, {"doc_type": "drug_licence", "file": pdf("new-licence.pdf")}, format="multipart")
    r = shop.post("/api/provider/connection/", ASK, format="json")
    assert (r.status_code, r.json()["id"], r.json()["status"]) == (201, req["id"], "pending")

    assert boss.post(f"/api/platform/provider-requests/{req['id']}/approve/", {}, format="json").json()["status"] == "approved"
    assert shop.get(DOCS).json()["editable"] is False  # connected: locked


@pytest.mark.django_db
def test_a_hospital_needs_its_documents_and_approve_checks_them(world):
    from .testing import give_documents

    manager, boss = client_for(world["manager"]), client_for(world["boss"])
    assert [d["type"] for d in manager.get(DOCS).json()["documents"] if d["required"]] == \
        ["clinical_establishment", "biomedical_waste"]
    assert "Upload these documents first" in str(manager.post("/api/hospital-admin/connection/", ASK, format="json").json())
    # A request made before documents existed (or by hand) can't be approved without them.
    req = ConnectionRequest.objects.create(hospital=world["hospital"], requested_by=world["manager"])
    r = boss.post(f"/api/platform/connection-requests/{req.id}/approve/", {}, format="json")
    assert r.status_code == 400 and "Clinical Establishment" in str(r.json())
    give_documents(world["hospital"])
    assert boss.post(f"/api/platform/connection-requests/{req.id}/approve/", {}, format="json").json()["status"] == "approved"


@pytest.mark.django_db
def test_only_the_business_and_the_platform_admin_open_a_document(world):
    from .testing import give_documents

    give_documents(world["hospital"])
    doc = BusinessDocument.objects.filter(hospital=world["hospital"]).first()
    url = f"{DOCS}{doc.id}/file/"
    assert client_for(world["manager"]).get(url).status_code == 200
    assert client_for(world["boss"]).get(url).status_code == 200
    for other in (world["shop_user"], world["patient"]):  # another business, a patient: as if it didn't exist
        assert client_for(other).get(url).status_code == 404
    assert client_for(world["shop_user"]).delete(f"{DOCS}{doc.id}/").status_code == 404
    assert client_for(world["patient"]).get(DOCS).status_code == 404  # patients have no documents
    assert APIClient().get(url).status_code == 401


@pytest.mark.django_db
def test_deleting_a_business_removes_its_files(world, django_capture_on_commit_callbacks):
    from .testing import give_documents

    give_documents(world["shop"])
    doc = BusinessDocument.objects.filter(provider=world["shop"]).first()
    storage, name = doc.file.storage, doc.file.name
    assert storage.exists(name)
    with django_capture_on_commit_callbacks(execute=True):
        world["shop"].delete()
    assert not storage.exists(name) and not BusinessDocument.objects.exists()
