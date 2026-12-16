"""A connected hospital's patients at a pharmacy (owner request 2026-12-01, connections phase 3)."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.doctors.models import DoctorProfile
from apps.hospitals.models import Hospital
from apps.providers.models import HospitalLink, Provider, ProviderAccount
from apps.records.models import MedicalRecord
from apps.staff.models import HospitalAdmin

from . import sales
from .models import Medicine, Sale, StockBatch

User = get_user_model()
PDF = b"%PDF-1.4\n% a tiny test file\n"


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path)


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def rx_from(patient, hospital, title):
    return MedicalRecord.objects.create(patient=patient, title=title, record_type="prescription", issued_by_hospital=hospital,
                                        file=SimpleUploadedFile("p.pdf", PDF), original_name="p.pdf",
                                        content_type="application/pdf", size=len(PDF), uploaded_by=patient)


@pytest.fixture
def world():
    abc = Hospital.objects.create(name="ABC Hospital", city="Chennai", is_approved=True)
    xyz = Hospital.objects.create(name="XYZ Hospital", city="Chennai", is_approved=True)
    desk = User.objects.create_user("desk@abc.com", "pw", role="hospital")
    HospitalAdmin.objects.create(user=desk, hospital=abc)
    shop = Provider.objects.create(kind="pharmacy", name="Lake Pharmacy", city="Chennai", email="lake@x.com", is_approved=True)
    su = User.objects.create_user("lake@x.com", "pw", role="pharmacy")
    ProviderAccount.objects.create(user=su, provider=shop)
    link = HospitalLink.objects.create(hospital=abc, provider=shop, requested_by="hospital", status="connected")

    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila", last_name="R")
    pid = PatientProfile.for_user(patient).patient_id
    doctor = User.objects.create_user("asha@x.com", "pw", role="doctor", first_name="Asha", last_name="K")
    DoctorProfile.objects.filter(user=doctor).update(hospital=abc)
    # The doctor's prescription through the real upload: it carries ABC Hospital.
    r = client_for(doctor).post("/api/records/prescriptions/", {
        "patient_id": pid, "title": "Antibiotics", "file": SimpleUploadedFile("rx.pdf", PDF, content_type="application/pdf")},
        format="multipart")
    abc_rx = MedicalRecord.objects.get(pk=r.json()["id"])
    assert abc_rx.issued_by_hospital == abc

    azi = Medicine.objects.create(pharmacy=shop, brand_name="Azithral", strength="500 mg", sale_price="25.00")
    soon = timezone.localdate() + timedelta(days=30)
    StockBatch.objects.create(medicine=azi, batch_no="A1", expiry_date=soon, quantity=2, received_quantity=2,
                              received_on=timezone.localdate(), purchase_price="15.00")
    StockBatch.objects.create(medicine=azi, batch_no="A2", expiry_date=soon + timedelta(days=90), quantity=20,
                              received_quantity=20, received_on=timezone.localdate())  # no purchase price entered

    def sell(rx=None, qty=1, discount="0"):
        return sales.sell(shop, su, {"method": "cash", "items": [{"medicine": azi.id, "quantity": qty}], "discount": discount,
                                     "_prescription": rx, "_patient": None if rx else None})

    # ABC's prescription: 3 units, 2 from batch A1 (cost 15) and 1 from A2 (no cost), ₹5 off.
    first = sell(abc_rx, 3, "5")
    # Not ABC's: another hospital's prescription, the patient's own, and no prescription at all.
    sell(rx_from(patient, xyz, "XYZ prescription"), 1)
    sell(rx_from(patient, None, "My own prescription"), 1)
    sell(None, 2)
    # ABC's again, then cancelled.
    sales.cancel(sell(abc_rx, 1), "Wrong strength")
    return {"abc": abc, "xyz": xyz, "desk": desk, "shop": shop, "su": su, "link": link, "pid": pid, "first": first}


@pytest.mark.django_db
def test_the_pharmacy_sees_only_this_hospitals_prescription_sales_with_its_profit(world):
    w = world
    data = client_for(w["su"]).get(f"/api/provider/hospital-links/{w['link'].id}/report/").json()
    assert data["kind"] == "pharmacy" and data["link"]["hospital"]["name"] == "ABC Hospital"
    t = data["totals"]
    # 25 × 3 − 5 = 70; profit: 2 × (25 − 15) = 20, less the ₹5 discount = 15; 1 unit had no purchase price.
    assert (t["orders"], t["cancelled"], t["patients"], t["medicines_sold"]) == (1, 1, 1, 3)
    assert (Decimal(t["sales_total"]), Decimal(t["profit"]), t["units_without_cost"]) == (Decimal("70"), Decimal("15"), 1)
    first, cancelled = data["orders"][1], data["orders"][0]  # newest first
    assert first["number"] == w["first"].number and first["payment_status_label"] == "Completed"
    assert first["patient"] == {"name": "Nila R", "patient_id": w["pid"], "key": w["pid"], "age": None, "gender": "",
                                "phone": "", "address": ""}
    assert first["medicines"] == [{"name": "Azithral 500 mg (Tablet)", "quantity": 3, "unit_price": "25.00", "amount": "75.00"}]
    assert first["prescription"]["title"] == "Antibiotics"
    assert first["prescription"]["uploaded_by_doctor_name"] == "Dr. Asha K"
    assert first["prescription"]["issued_by_hospital_name"] == "ABC Hospital"
    assert cancelled["payment_status"] == "cancelled" and cancelled["cancel_reason"] == "Wrong strength" and "profit" not in cancelled
    assert {o["prescription"]["title"] for o in data["orders"]} == {"Antibiotics"}  # never XYZ's or the patient's own


@pytest.mark.django_db
def test_the_hospital_sees_its_patients_purchases_but_never_the_profit(world):
    w = world
    data = client_for(w["desk"]).get(f"/api/hospital-admin/provider-links/{w['link'].id}/report/").json()
    assert data["link"]["provider"]["name"] == "Lake Pharmacy"
    assert Decimal(data["totals"]["sales_total"]) == Decimal("70") and data["totals"]["orders"] == 1
    assert "profit" not in str(data) and "units_without_cost" not in str(data)
    assert len(data["orders"]) == 2


@pytest.mark.django_db
def test_details_only_while_connected_and_only_your_own_link(world):
    w = world
    # Another hospital's account and another pharmacy can't open this link.
    other_desk = User.objects.create_user("desk@xyz.com", "pw", role="hospital")
    HospitalAdmin.objects.create(user=other_desk, hospital=w["xyz"])
    assert client_for(other_desk).get(f"/api/hospital-admin/provider-links/{w['link'].id}/report/").status_code == 404
    other = Provider.objects.create(kind="pharmacy", name="Other", city="Chennai", email="o@x.com", is_approved=True)
    ou = User.objects.create_user("o@x.com", "pw", role="pharmacy")
    ProviderAccount.objects.create(user=ou, provider=other)
    assert client_for(ou).get(f"/api/provider/hospital-links/{w['link'].id}/report/").status_code == 404
    # Disconnected: the details close for both sides.
    HospitalLink.objects.filter(pk=w["link"].pk).update(status="disconnected")
    assert client_for(w["su"]).get(f"/api/provider/hospital-links/{w['link'].id}/report/").status_code == 403
    assert client_for(w["desk"]).get(f"/api/hospital-admin/provider-links/{w['link'].id}/report/").status_code == 403
    assert Sale.objects.count() == 5  # nothing changed by looking


def both_reports(w):
    return (client_for(w["su"]).get(f"/api/provider/hospital-links/{w['link'].id}/report/").json(),
            client_for(w["desk"]).get(f"/api/hospital-admin/provider-links/{w['link'].id}/report/").json())


@pytest.mark.django_db
def test_a_sale_stays_in_the_report_when_the_patient_deletes_the_prescription(world):
    """The sale keeps its own hospital (2026-12-02): history never shrinks, the deleted prescription just isn't shown."""
    w = world
    before = both_reports(w)
    patient = User.objects.get(email="nila@x.com")
    rx = MedicalRecord.objects.get(title="Antibiotics")
    assert client_for(patient).delete(f"/api/records/{rx.id}/").status_code == 204
    assert not MedicalRecord.objects.filter(pk=rx.id).exists()
    after = both_reports(w)
    assert [x["totals"] for x in after] == [x["totals"] for x in before] and before[0]["totals"]["orders"] == 1
    for data in after:
        assert len(data["orders"]) == 2 and all(o["prescription"] is None for o in data["orders"])


@pytest.mark.django_db
def test_a_removed_prescription_shows_only_to_those_who_may_still_see_it(world):
    """A hospital's upload the patient removed: the hospital keeps its copy, the pharmacy sees the sale only."""
    w = world
    rx = MedicalRecord.objects.get(title="Antibiotics")
    MedicalRecord.objects.filter(pk=rx.pk).update(uploaded_by_hospital=w["abc"], hidden_for_patient=True, notes="Private note")
    pharmacy, hospital = both_reports(w)
    assert [o["prescription"] for o in pharmacy["orders"]] == [None, None]
    assert "Antibiotics" not in str(pharmacy) and "Private note" not in str(pharmacy)
    assert pharmacy["totals"]["orders"] == 1
    assert hospital["orders"][0]["prescription"]["title"] == "Antibiotics"  # the hospital's own copy
    # The other way round: the hospital removed its copy, the patient keeps theirs.
    MedicalRecord.objects.filter(pk=rx.pk).update(hidden_for_patient=False, hidden_for_hospital=True)
    pharmacy, hospital = both_reports(w)
    assert pharmacy["orders"][0]["prescription"]["title"] == "Antibiotics"
    assert [o["prescription"] for o in hospital["orders"]] == [None, None] and hospital["totals"]["orders"] == 1


@pytest.mark.django_db
def test_a_sale_keeps_the_hospital_it_was_made_for(world):
    w = world
    first = Sale.objects.get(pk=w["first"].pk)
    assert first.rx_hospital == w["abc"]
    assert Sale.objects.filter(rx_hospital=w["abc"]).count() == 2 and Sale.objects.filter(rx_hospital__isnull=True).count() == 2


@pytest.mark.django_db
def test_the_hospital_sees_its_customers_contact_and_opens_their_bills(world):
    """Owner request 2026-12-16: phone, address and Open bill for the hospital's own customers at the pharmacy."""
    w = world
    Sale.objects.filter(pk=w["first"].pk).update(customer_phone="98400 22222", customer_address="7, Lake Road")
    desk = client_for(w["desk"])
    base = f"/api/hospital-admin/provider-links/{w['link'].id}"
    first = next(r for r in desk.get(f"{base}/report/").json()["orders"] if r["id"] == w["first"].id)
    assert (first["patient"]["phone"], first["patient"]["address"]) == ("98400 22222", "7, Lake Road")
    bill = desk.get(f"{base}/bills/{w['first'].id}/").json()
    assert (bill["number"], Decimal(str(bill["total"]))) == (w["first"].number, Decimal("70"))
    text = str(bill)
    assert "profit" not in text and "purchase_price" not in text  # the pharmacy's profit stays private
    # Never another sale: one on another hospital's prescription, or without a prescription.
    for other in Sale.objects.filter(pharmacy=w["shop"]).exclude(rx_hospital=w["abc"]):
        assert desk.get(f"{base}/bills/{other.id}/").status_code == 404
    HospitalLink.objects.filter(pk=w["link"].pk).update(status="disconnected")
    assert desk.get(f"{base}/bills/{w['first'].id}/").status_code == 403
