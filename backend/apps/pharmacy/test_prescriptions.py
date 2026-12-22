"""Prescription fill (owner request 2026-11-30, lab & pharmacy Step 8)."""

from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.providers.models import Provider, ProviderAccount
from apps.records.models import MedicalRecord, RecordAccess

from .models import Medicine, StockBatch

User = get_user_model()
PDF = b"%PDF-1.4\n% a tiny test file\n"


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path)


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def make_pharmacy(name="Lake Pharmacy"):
    p = Provider.objects.create(kind="pharmacy", name=name, city="Chennai", email=f"{name.split()[0].lower()}@x.com")
    user = User.objects.create_user(p.email, "pw", role="pharmacy", first_name=name)
    ProviderAccount.objects.create(user=user, provider=p)
    return p, user


def record(patient, title, kind="prescription", by=None, **extra):
    """A record; by = who uploaded it (a doctor's prescription unless said otherwise, 2026-12-07)."""
    if by is None:
        by = User.objects.filter(email="rx.doctor@x.com").first() or User.objects.create_user(
            "rx.doctor@x.com", "pw", role="doctor", first_name="Ravi")
    return MedicalRecord.objects.create(patient=patient, title=title, record_type=kind, file=SimpleUploadedFile("p.pdf", PDF),
                                        original_name="p.pdf", content_type="application/pdf", size=len(PDF),
                                        uploaded_by=by, record_date=timezone.localdate(), **extra)


@pytest.fixture
def world():
    p, user = make_pharmacy()
    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila", last_name="R")
    profile = PatientProfile.for_user(patient)
    profile.allergies = "Penicillin"
    profile.save()
    rx = record(patient, "Dr. Asha – antibiotics")
    hidden = record(patient, "Old prescription", hidden_for_patient=True)  # the patient deleted their copy
    scan = record(patient, "MRI brain", kind="scan")
    own = record(patient, "My own prescription photo", by=patient)  # the patient's upload: not for pharmacies
    azi = Medicine.objects.create(pharmacy=p, brand_name="Azithral", strength="500 mg", sale_price="25.00", prescription_required=True)
    StockBatch.objects.create(medicine=azi, batch_no="AZ1", expiry_date=timezone.localdate() + timedelta(days=200),
                              quantity=10, received_quantity=10, received_on=timezone.localdate())
    return {"p": p, "user": user, "c": client_for(user), "patient": patient, "pid": profile.patient_id, "rx": rx,
            "hidden": hidden, "scan": scan, "own": own, "azi": azi}


@pytest.mark.django_db
def test_a_pharmacy_sees_only_the_patients_prescriptions_and_every_look_is_logged(world):
    w = world
    data = w["c"].get(f"/api/pharmacy/patients/{w['pid'].lower()}/prescriptions/").json()
    assert data["patient"] == {"patient_id": w["pid"], "name": "Nila R", "age": None, "gender": "", "phone": "", "address": ""}
    # Not the scan, not the hidden one, and not a "prescription" the patient uploaded themselves (2026-12-07).
    assert [x["title"] for x in data["prescriptions"]] == ["Dr. Asha – antibiotics"]
    assert "Penicillin" not in str(data)  # never health details
    # Files: the prescription opens; the scan and the hidden prescription don't.
    assert w["c"].get(f"/api/records/{w['rx'].id}/file/").status_code == 200
    assert w["c"].get(f"/api/records/{w['scan'].id}/file/").status_code == 404
    assert w["c"].get(f"/api/records/{w['hidden'].id}/file/").status_code == 404
    assert w["c"].get(f"/api/records/{w['own'].id}/file/").status_code == 404
    log = client_for(w["patient"]).get("/api/records/access-log/").json()
    assert [(e["viewer_role"], e["hospital_name"], e["action"]) for e in log] == [
        ("pharmacy", "Lake Pharmacy", "download"), ("pharmacy", "Lake Pharmacy", "view_list")]
    assert w["c"].get("/api/pharmacy/patients/P000000/prescriptions/").status_code == 404
    # The general record lookup stays closed to pharmacies; labs and patients can't use this page.
    assert w["c"].get(f"/api/records/patients/{w['pid']}/").status_code == 403
    assert client_for(w["patient"]).get(f"/api/pharmacy/patients/{w['pid']}/prescriptions/").status_code == 403


@pytest.mark.django_db
def test_filling_a_prescription_links_the_sale(world, django_capture_on_commit_callbacks):
    w = world
    c = w["c"]
    body = {"items": [{"medicine": w["azi"].id, "quantity": 3}], "method": "cash"}
    assert c.post("/api/pharmacy/sales/", body, format="json").status_code == 400  # Rx medicine, nothing linked
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post("/api/pharmacy/sales/", {**body, "prescription": w["rx"].id}, format="json")
    assert r.status_code == 201, r.json()
    s = r.json()
    # The sale is the patient's (taken from the prescription), and the bill names the prescription.
    assert s["patient"]["patient_id"] == w["pid"] and s["prescription"] == w["rx"].id
    assert s["notes"].startswith("Prescription: Dr. Asha – antibiotics (")
    assert client_for(w["patient"]).get("/api/pharmacy/my-bills/").json()["sales"][0]["number"] == s["number"]
    # The prescription now shows what this pharmacy filled.
    filled = c.get(f"/api/pharmacy/patients/{w['pid']}/prescriptions/").json()["prescriptions"][0]["filled"]
    assert [(f["number"], f["items"]) for f in filled] == [(s["number"], ["Azithral 500 mg (Tablet) ×3"])]
    # Another pharmacy doesn't see this pharmacy's fills.
    other, other_user = make_pharmacy("Other Pharmacy")
    assert client_for(other_user).get(f"/api/pharmacy/patients/{w['pid']}/prescriptions/").json()["prescriptions"][0]["filled"] == []


@pytest.mark.django_db
def test_only_a_visible_prescription_of_the_same_patient_can_be_linked(world):
    w = world
    c = w["c"]
    body = {"items": [{"medicine": w["azi"].id, "quantity": 1}], "method": "cash"}
    assert c.post("/api/pharmacy/sales/", {**body, "prescription": w["scan"].id}, format="json").status_code == 400
    assert c.post("/api/pharmacy/sales/", {**body, "prescription": w["hidden"].id}, format="json").status_code == 400
    assert c.post("/api/pharmacy/sales/", {**body, "prescription": 999999}, format="json").status_code == 400
    other = User.objects.create_user("o@x.com", "pw")
    other_pid = PatientProfile.for_user(other).patient_id
    r = c.post("/api/pharmacy/sales/", {**body, "prescription": w["rx"].id, "patient_id": other_pid}, format="json")
    assert r.status_code == 400 and "another patient" in str(r.json())
    # The typed note still works when there's no uploaded prescription.
    assert c.post("/api/pharmacy/sales/", {**body, "rx_note": "Dr. Asha, paper prescription"}, format="json").status_code == 201


@pytest.mark.django_db
def test_labs_still_never_see_prescriptions(world):
    w = world
    lab = Provider.objects.create(kind="lab", name="City Lab", city="C", email="lab@x.com")
    lu = User.objects.create_user("lab@x.com", "pw", role="lab")
    ProviderAccount.objects.create(user=lu, provider=lab)
    assert client_for(lu).get(f"/api/records/{w['rx'].id}/file/").status_code == 404
    assert client_for(lu).get(f"/api/pharmacy/patients/{w['pid']}/prescriptions/").status_code == 403
    assert not RecordAccess.objects.filter(viewer=lu).exists()


@pytest.mark.django_db
def test_a_doctors_prescription_reaches_the_patient_and_the_pharmacy(world, django_capture_on_commit_callbacks):
    """Owner request 2026-12-01 ("Patient Prescription & Tests"): the doctor adds it; a pharmacy finds it by patient ID."""
    from apps.notifications.models import Notification

    w = world
    doctor = User.objects.create_user("asha@x.com", "pw", role="doctor", first_name="Asha", last_name="K")
    doc = client_for(doctor)
    upload = lambda **data: doc.post("/api/records/prescriptions/", data, format="multipart")  # noqa: E731
    with django_capture_on_commit_callbacks(execute=True):
        r = upload(patient_id=w["pid"].lower(), file=SimpleUploadedFile("rx.pdf", PDF, content_type="application/pdf"),
                   notes="Azithral 500 mg, once a day for 3 days")
    assert r.status_code == 201, r.json()
    rx = r.json()
    assert rx["record_type"] == "prescription" and rx["title"] == "Prescription from Dr. Asha K"
    assert rx["uploaded_by_doctor_name"] == "Dr. Asha K" and rx["patient"]["patient_id"] == w["pid"]
    assert Notification.objects.filter(user=w["patient"], kind="prescription_added").exists()
    assert [x["id"] for x in doc.get("/api/records/prescriptions/").json()] == [rx["id"]]

    # The patient has it in their records, uploaded by the doctor.
    mine = {x["id"]: x for x in client_for(w["patient"]).get("/api/records/").json()}
    assert mine[rx["id"]]["uploaded_by_doctor_name"] == "Dr. Asha K"
    # The pharmacy sees it by patient ID, with the patient's other prescriptions, and can open the file.
    titles = [x["title"] for x in w["c"].get(f"/api/pharmacy/patients/{w['pid']}/prescriptions/").json()["prescriptions"]]
    assert "Prescription from Dr. Asha K" in titles
    assert w["c"].get(f"/api/records/{rx['id']}/file/").status_code == 200

    # Checks: a real file, a known patient ID, doctors only; another doctor's list is empty.
    assert upload(patient_id=w["pid"], file=SimpleUploadedFile("x.pdf", b"not a pdf")).status_code == 400
    assert upload(patient_id="P000000", file=SimpleUploadedFile("rx.pdf", PDF)).status_code == 400
    assert upload(patient_id=w["pid"]).status_code == 400
    assert client_for(w["patient"]).post("/api/records/prescriptions/", {"patient_id": w["pid"]}).status_code == 403
    assert w["c"].get("/api/records/prescriptions/").status_code == 403
    other = User.objects.create_user("doc2@x.com", "pw", role="doctor")
    assert client_for(other).get("/api/records/prescriptions/").json() == []
    # The patient deletes it: it's gone from the doctor's list and the pharmacy's view.
    assert client_for(w["patient"]).delete(f"/api/records/{rx['id']}/").status_code == 204
    assert doc.get("/api/records/prescriptions/").json() == []


@pytest.mark.django_db
def test_the_patients_prescriptions_page_lists_what_pharmacies_see(world):
    """Prescriptions page (2026-12-07): doctors' prescriptions the patient keeps; every file stays in My Medical Records."""
    w = world
    me = client_for(w["patient"])
    assert [x["title"] for x in me.get("/api/records/my-prescriptions/").json()] == ["Dr. Asha – antibiotics"]
    every = {x["title"] for x in me.get("/api/records/").json()}
    assert {"Dr. Asha – antibiotics", "MRI brain", "My own prescription photo"} <= every
    assert w["c"].get("/api/records/my-prescriptions/").status_code == 403  # patients only
    # A sale can't be linked to the patient's own upload either.
    body = {"items": [{"medicine": w["azi"].id, "quantity": 1}], "method": "cash", "patient_id": w["pid"],
            "prescription": w["own"].id}
    assert "prescription" in w["c"].post("/api/pharmacy/sales/", body, format="json").json()


@pytest.mark.django_db
def test_patients_cannot_add_prescriptions_themselves(world):
    """Owner rule 2026-12-07: only doctors add prescriptions; other record types are fine."""
    me = client_for(world["patient"])
    up = lambda kind: me.post("/api/records/", {"title": "Mine", "record_type": kind, "file": SimpleUploadedFile("a.pdf", PDF)},  # noqa: E731
                              format="multipart")
    r = up("prescription")
    assert r.status_code == 400 and "added by your doctor" in str(r.json())
    assert up("lab_report").status_code == 201
    # Nor turn another file into one; an old one of their own keeps its type when edited.
    scan = world["scan"]
    MedicalRecord.objects.filter(pk=scan.pk).update(uploaded_by=world["patient"])
    assert me.patch(f"/api/records/{scan.id}/", {"record_type": "prescription"}, format="json").status_code == 400
    assert me.patch(f"/api/records/{world['own'].id}/", {"record_type": "prescription", "title": "Renamed"},
                    format="json").status_code == 200


@pytest.mark.django_db
def test_sales_split_into_customers_from_hospital_and_own_customers(world):
    """Owner request 2026-12-14: Sales & Bills shows All / Customers from Hospital / My Own Customers."""
    from apps.hospitals.models import Hospital

    w = world
    hosp = Hospital.objects.create(name="Lake Hospital", city="Chennai", source="account", is_approved=True)
    MedicalRecord.objects.filter(pk=w["rx"].pk).update(issued_by_hospital=hosp)
    dolo = Medicine.objects.create(pharmacy=w["p"], brand_name="Dolo", strength="650 mg", sale_price="2.00")
    StockBatch.objects.create(medicine=dolo, batch_no="D1", expiry_date=timezone.localdate() + timedelta(days=200),
                              quantity=50, received_quantity=50, received_on=timezone.localdate())
    c = w["c"]
    from_hospital = c.post("/api/pharmacy/sales/", {"items": [{"medicine": w["azi"].id, "quantity": 1}], "method": "cash",
                                                    "patient_id": w["pid"], "prescription": w["rx"].id}, format="json").json()
    own = c.post("/api/pharmacy/sales/", {"items": [{"medicine": dolo.id, "quantity": 2}], "method": "upi",
                                          "customer_name": "Kumar", "customer_phone": " 98400 12345 ",
                                          "customer_address": "12, Lake Road,  Chennai"}, format="json").json()

    assert (from_hospital["source"], from_hospital["rx_hospital"], from_hospital["rx_doctor"]) == ("hospital", "Lake Hospital", "Dr. Ravi")
    assert from_hospital["rx_title"] == "Dr. Asha – antibiotics" and from_hospital["patient"]["patient_id"] == w["pid"]
    assert (own["source"], own["rx_hospital"], own["patient"]["name"]) == ("own", None, "Kumar")
    assert (own["patient"]["phone"], own["patient"]["address"]) == ("98400 12345", "12, Lake Road, Chennai")

    every = c.get("/api/pharmacy/sales/").json()
    assert every["counts"] == {"all": 2, "hospital": 1, "own": 1} and every["count"] == 2
    hospital_only = c.get("/api/pharmacy/sales/", {"source": "hospital"}).json()
    assert [s["number"] for s in hospital_only["sales"]] == [from_hospital["number"]] and hospital_only["total"] == 25
    own_only = c.get("/api/pharmacy/sales/", {"source": "own"}).json()
    assert [s["number"] for s in own_only["sales"]] == [own["number"]] and own_only["counts"]["all"] == 2
    assert c.get("/api/pharmacy/sales/", {"q": "98400"}).json()["count"] == 1  # search by phone
    assert c.get("/api/pharmacy/sales/", {"q": "lake hosp"}).json()["count"] == 1  # and by hospital


@pytest.mark.django_db
def test_customers_group_by_patient_id_or_phone(world):
    """Owner request 2026-12-15: Customers replaces Sales & Bills; no-ID buyers are grouped by phone."""
    from apps.hospitals.models import Hospital

    w = world
    hosp = Hospital.objects.create(name="Lake Hospital", city="Chennai", source="account", is_approved=True)
    MedicalRecord.objects.filter(pk=w["rx"].pk).update(issued_by_hospital=hosp)
    dolo = Medicine.objects.create(pharmacy=w["p"], brand_name="Dolo", strength="650 mg", sale_price="2.00")
    StockBatch.objects.create(medicine=dolo, batch_no="D1", expiry_date=timezone.localdate() + timedelta(days=200),
                              quantity=50, received_quantity=50, received_on=timezone.localdate())
    c = w["c"]

    def sell(**extra):
        r = c.post("/api/pharmacy/sales/", {"items": [{"medicine": dolo.id, "quantity": 1}], "method": "cash", **extra}, format="json")
        assert r.status_code == 201, r.json()
        return r.json()

    c.post("/api/pharmacy/sales/", {"items": [{"medicine": w["azi"].id, "quantity": 1}], "method": "cash",
                                    "patient_id": w["pid"], "prescription": w["rx"].id}, format="json")
    sell(patient_id=w["pid"], customer_phone="044 111")
    first = sell(customer_name="Kumar", customer_phone="+91 98400 12345", customer_address="12 Lake Road")
    last = sell(customer_name="Kumar R", customer_phone="98400-12345")  # same phone: same customer
    sell()  # nobody: stands alone

    data = c.get("/api/pharmacy/customers/").json()
    assert data["counts"] == {"all": 3, "hospital": 1, "own": 2}
    by_key = {r["key"]: r for r in data["customers"]}
    patient = by_key[w["pid"]]
    assert (patient["source"], patient["hospitals"], patient["bills"]) == ("hospital", ["Lake Hospital"], 2)
    assert patient["phone"] == "044 111" and len(patient["medicines"]) == 2 and patient["medicines"][0].startswith("Dolo")
    kumar = by_key["phone-9840012345"]
    assert (kumar["name"], kumar["phone"], kumar["address"], kumar["bills"]) == ("Kumar R", "98400-12345", "12 Lake Road", 2)
    assert kumar["total_spent"] == 4 and kumar["last_bill"]["number"] == last["number"]
    assert any(k.startswith("sale-") for k in by_key)

    assert [r["key"] for r in c.get("/api/pharmacy/customers/", {"q": "98400 12345"}).json()["customers"]] == ["phone-9840012345"]
    assert [r["key"] for r in c.get("/api/pharmacy/customers/", {"source": "hospital"}).json()["customers"]] == [w["pid"]]

    one = c.get("/api/pharmacy/customers/phone-9840012345/").json()
    assert [s["number"] for s in one["sales"]] == [last["number"], first["number"]]
    assert c.get(f"/api/pharmacy/customers/{w['pid'].lower()}/").json()["customer"]["patient_id"] == w["pid"]
    assert c.get("/api/pharmacy/customers/phone-0000000000/").status_code == 404


@pytest.mark.django_db
def test_a_patient_id_fills_in_phone_and_the_last_address(world):
    """Owner request 2026-12-15: the counter fills in the patient's details from their ID."""
    w = world
    w["patient"].phone = "99520 67462"
    w["patient"].save(update_fields=["phone"])
    url = f"/api/pharmacy/patients/{w['pid']}/prescriptions/"
    assert w["c"].get(url).json()["patient"]["phone"] == "99520 67462"
    w["c"].post("/api/pharmacy/sales/", {"items": [{"medicine": w["azi"].id, "quantity": 1}], "method": "cash",
                                         "patient_id": w["pid"], "rx_note": "Seen", "customer_address": "7, Lake Road"}, format="json")
    assert w["c"].get(url).json()["patient"]["address"] == "7, Lake Road"


@pytest.mark.django_db
def test_the_address_on_the_patients_profile_fills_in_at_the_counter(world):
    """Owner request 2026-12-15: patients have an address on My Profile; the pharmacy's own last address wins."""
    from rest_framework.test import APIClient

    w = world
    me = APIClient()
    me.force_authenticate(w["patient"])
    r = me.patch("/api/auth/me/patient/", {"address": "  9,  Anna Nagar,  Chennai "}, format="json")
    assert r.status_code == 200 and r.json()["address"] == "9, Anna Nagar, Chennai"
    url = f"/api/pharmacy/patients/{w['pid']}/prescriptions/"
    assert w["c"].get(url).json()["patient"]["address"] == "9, Anna Nagar, Chennai"
    w["c"].post("/api/pharmacy/sales/", {"items": [{"medicine": w["azi"].id, "quantity": 1}], "method": "cash",
                                         "patient_id": w["pid"], "rx_note": "Seen", "customer_address": "7, Lake Road"}, format="json")
    assert w["c"].get(url).json()["patient"]["address"] == "7, Lake Road"


@pytest.mark.django_db
def test_a_written_prescription_becomes_a_pdf_the_patient_and_pharmacy_see(world, django_capture_on_commit_callbacks):
    """Owner request 2026-12-22: the doctor types the medicines; the server makes the PDF, saved like an upload."""
    w = world
    doctor = User.objects.create_user("ravi@x.com", "pw", role="doctor", first_name="Ravi", last_name="M")
    doc = client_for(doctor)
    items = [{"medicine": "Paracetamol 650", "dose": "1 tablet", "morning": True, "afternoon": False, "night": True,
              "food": "after", "days": 5, "instructions": "Only if fever"},
             {"medicine": "", "dose": ""}]  # an empty row is skipped
    with django_capture_on_commit_callbacks(execute=True):
        r = doc.post("/api/records/prescriptions/", {"patient_id": w["pid"], "items": items, "advice": "Drink water",
                                                      "notes": "Review after 5 days"}, format="json")
    assert r.status_code == 201, r.json()
    rx = r.json()
    assert rx["record_type"] == "prescription" and rx["title"] == "Prescription from Dr. Ravi M"
    data = b"".join(client_for(w["patient"]).get(f"/api/records/{rx['id']}/file/").streaming_content)
    assert data.startswith(b"%PDF") and len(data) > 1500  # a real page, not an empty file
    titles = [x["title"] for x in w["c"].get(f"/api/pharmacy/patients/{w['pid']}/prescriptions/").json()["prescriptions"]]
    assert "Prescription from Dr. Ravi M" in titles

    # A form post (items as JSON text) works too; bad rows are refused with a clear message.
    assert doc.post("/api/records/prescriptions/", {"patient_id": w["pid"], "items": '[{"medicine": "Cetirizine"}]'},
                    format="multipart").status_code == 201
    bad = lambda rows: doc.post("/api/records/prescriptions/", {"patient_id": w["pid"], "items": rows}, format="json")  # noqa: E731
    assert "at least one medicine" in bad([{"medicine": " "}]).json()["items"]
    assert "write the medicine's name" in bad([{"medicine": "", "dose": "5 ml"}]).json()["items"]
    assert "between 1 and 365" in bad([{"medicine": "X", "days": 0}]).json()["items"]
    assert "before or after" in bad([{"medicine": "X", "food": "with"}]).json()["items"]
    assert "At most 20" in bad([{"medicine": f"M{i}"} for i in range(21)]).json()["items"]
    assert bad("not json").status_code == 400
