"""Employees' ID proofs and certificate copies (owner request 2026-12-22)."""

import os
from datetime import date

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from apps.hospitals.models import Hospital
from apps.providers.models import Provider, ProviderAccount, ProviderStaff

from .models import EmployeeDocument, HospitalAdmin, StaffMember

User = get_user_model()
PDF = b"%PDF-1.4\n% an ID proof\n"


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path)


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def hospital_account(name):
    h = Hospital.objects.create(name=name, city="Chennai")
    u = User.objects.create_user(f"{name.split()[0].lower()}@h.com", "pw", role="hospital")
    HospitalAdmin.objects.create(user=u, hospital=h)
    return h, client_for(u)


def business(kind, name):
    p = Provider.objects.create(kind=kind, name=name, city="Chennai", email=f"{name.split()[0].lower()}@b.com")
    u = User.objects.create_user(p.email, "pw", role=kind)
    ProviderAccount.objects.create(user=u, provider=p)
    return p, client_for(u)


def pdf(name="aadhaar.pdf"):
    return SimpleUploadedFile(name, PDF, content_type="application/pdf")


@pytest.mark.django_db
def test_a_hospital_keeps_its_staffs_id_proofs_privately(django_capture_on_commit_callbacks):
    city, c = hospital_account("City Hospital")
    other, oc = hospital_account("Other Hospital")
    nurse = StaffMember.objects.create(hospital=city, kind="nurse", full_name="Meena", join_date=date(2026, 1, 1), monthly_salary=20000)
    base = f"/api/hospital-admin/staff/{nurse.id}/documents/"

    r = c.post(base, {"doc_type": "aadhaar", "file": pdf()}, format="multipart")
    assert r.status_code == 201, r.json()
    assert r.json()["name"] == "Aadhaar card" and r.json()["original_name"] == "aadhaar.pdf"
    r2 = c.post(base, {"doc_type": "degree", "label": "B.Sc Nursing", "file": pdf("degree.pdf")}, format="multipart")
    assert r2.json()["name"] == "Degree certificate · B.Sc Nursing"
    assert [d["doc_type"] for d in c.get(base).json()] == ["aadhaar", "degree"]
    got = c.get(f"{base}{r.json()['id']}/file/")
    assert got.status_code == 200 and b"".join(got.streaming_content) == PDF and got["Cache-Control"] == "private, no-store"

    # Checks: a real file, a known type, a name for Other.
    bad = lambda **data: c.post(base, data, format="multipart")  # noqa: E731
    assert "file" in bad(doc_type="pan", file=SimpleUploadedFile("x.pdf", b"not a pdf")).json()
    assert "doc_type" in bad(doc_type="passport", file=pdf()).json()
    assert "label" in bad(doc_type="other", file=pdf()).json()
    assert "file" in bad(doc_type="pan").json()

    # Another hospital, a patient, a lab: nothing (as if it didn't exist).
    assert oc.get(base).status_code == 404 and oc.get(f"{base}{r.json()['id']}/file/").status_code == 404
    patient = User.objects.create_user("p@x.com", "pw", role="patient")
    assert client_for(patient).get(base).status_code == 403

    # Deleting a document, or the employee, deletes the files too.
    path = EmployeeDocument.objects.get(pk=r.json()["id"]).file.path
    with django_capture_on_commit_callbacks(execute=True):
        assert c.delete(f"{base}{r.json()['id']}/").status_code == 204
    assert not os.path.exists(path)
    path = EmployeeDocument.objects.get(pk=r2.json()["id"]).file.path
    with django_capture_on_commit_callbacks(execute=True):
        assert c.delete(f"/api/hospital-admin/staff/{nurse.id}/").status_code == 204
    assert not os.path.exists(path) and not EmployeeDocument.objects.exists()


@pytest.mark.django_db
def test_labs_and_pharmacies_keep_their_employees_id_proofs(settings):
    lab, lc = business("lab", "City Labs")
    shop, sc = business("pharmacy", "Lake Pharmacy")
    tech = ProviderStaff.objects.create(provider=lab, kind="lab_technician", full_name="Ravi", join_date="2026-01-01", monthly_salary=20000)
    pharmacist = ProviderStaff.objects.create(provider=shop, kind="pharmacist", full_name="Uma", join_date="2026-01-01", monthly_salary=30000)

    r = lc.post(f"/api/provider/staff/{tech.id}/documents/", {"doc_type": "pan", "file": pdf("pan.pdf")}, format="multipart")
    assert r.status_code == 201 and r.json()["name"] == "PAN card"
    assert sc.post(f"/api/provider/staff/{pharmacist.id}/documents/", {"doc_type": "other", "label": "Pharmacist council certificate",
                                                                      "file": pdf()}, format="multipart").json()["name"] == "Pharmacist council certificate"
    # The other business can't see or add to them.
    assert sc.get(f"/api/provider/staff/{tech.id}/documents/").status_code == 404
    assert sc.get(f"/api/provider/staff/{tech.id}/documents/{r.json()['id']}/file/").status_code == 404
    assert lc.post(f"/api/provider/staff/{pharmacist.id}/documents/", {"doc_type": "pan", "file": pdf()}, format="multipart").status_code == 404

    # At most 20 per employee.
    import apps.staff.employee_docs as docs
    docs.MAX_PER_EMPLOYEE = 2
    try:
        assert lc.post(f"/api/provider/staff/{tech.id}/documents/", {"doc_type": "aadhaar", "file": pdf()}, format="multipart").status_code == 201
        full = lc.post(f"/api/provider/staff/{tech.id}/documents/", {"doc_type": "degree", "file": pdf()}, format="multipart")
        assert full.status_code == 400 and "At most 2" in full.json()["file"]
    finally:
        docs.MAX_PER_EMPLOYEE = 20
