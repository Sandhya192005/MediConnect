"""Profit share between a connected hospital and a pharmacy or lab (owner request 2026-12-04, map phase D)."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.doctors.models import DoctorProfile
from apps.hospitals.models import Hospital
from apps.labs import billing
from apps.labs.models import LabOrder, LabTest
from apps.pharmacy import sales
from apps.pharmacy.models import Medicine, StockBatch
from apps.records.models import MedicalRecord
from apps.staff.models import HospitalAdmin

from .models import HospitalLink, Provider, ProviderAccount, ShareAgreement, ShareEntry

User = get_user_model()
PDF = b"%PDF-1.4\n% a tiny test file\n"
D = Decimal


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path)


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def business(kind, name):
    p = Provider.objects.create(kind=kind, name=name, city="Chennai", email=f"{name.split()[0].lower()}@b.com", is_approved=True)
    u = User.objects.create_user(p.email, "pw", role=kind)
    ProviderAccount.objects.create(user=u, provider=p)
    return p, u


@pytest.fixture
def world(django_capture_on_commit_callbacks):
    abc = Hospital.objects.create(name="ABC Hospital", city="Chennai", is_approved=True)
    desk = User.objects.create_user("desk@abc.com", "pw", role="hospital")
    HospitalAdmin.objects.create(user=desk, hospital=abc)
    shop, su = business("pharmacy", "Lake Pharmacy")
    lab, lu = business("lab", "City Labs")
    shop_link = HospitalLink.objects.create(hospital=abc, provider=shop, requested_by="hospital", status="connected")
    lab_link = HospitalLink.objects.create(hospital=abc, provider=lab, requested_by="provider", status="connected")
    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila")
    pid = PatientProfile.for_user(patient).patient_id
    doctor = User.objects.create_user("asha@x.com", "pw", role="doctor", first_name="Asha")
    DoctorProfile.objects.filter(user=doctor).update(hospital=abc)
    rx = client_for(doctor).post("/api/records/prescriptions/", {
        "patient_id": pid, "file": SimpleUploadedFile("rx.pdf", PDF, content_type="application/pdf")}, format="multipart").json()
    azi = Medicine.objects.create(pharmacy=shop, brand_name="Azithral", sale_price="25.00")
    StockBatch.objects.create(medicine=azi, batch_no="A1", expiry_date=timezone.localdate() + timedelta(days=200), quantity=100,
                              received_quantity=100, received_on=timezone.localdate(), purchase_price="15.00")
    cbc = LabTest.objects.create(lab=lab, name="CBC", price=400)

    def sell(qty, discount="0"):
        with django_capture_on_commit_callbacks(execute=True):  # the background job runs (Celery is eager in tests)
            return sales.sell(shop, su, {"method": "cash", "items": [{"medicine": azi.id, "quantity": qty}], "discount": discount,
                                         "_prescription": MedicalRecord.objects.get(pk=rx["id"])})

    def lab_order():
        r = client_for(lu).post("/api/lab/orders/", {"patient_id": pid, "tests": [cbc.id], "hospital": abc.id}, format="json")
        return LabOrder.objects.get(pk=r.json()["id"])

    return {"abc": abc, "desk": desk, "hosp": client_for(desk), "shop": shop, "su": su, "pharm": client_for(su), "lab": lab,
            "lu": lu, "labc": client_for(lu), "shop_link": shop_link, "lab_link": lab_link, "sell": sell, "lab_order": lab_order,
            "doctor": doctor, "pid": pid, "azi": azi, "patient": patient, "cbc": cbc}


H = "/api/hospital-admin/provider-links/"
P = "/api/provider/hospital-links/"


def agree(w, link_id, percent, capture):
    a = w["hosp"].post(f"{H}{link_id}/share/", {"hospital_percent": percent}, format="json")
    assert a.status_code == 201, a.json()
    business_client = w["pharm"] if link_id == w["shop_link"].id else w["labc"]
    with capture(execute=True):
        r = business_client.post(f"{P}{link_id}/share/accept/", {"agreement": a.json()["pending"]["id"]}, format="json")
    assert r.status_code == 200, r.json()
    return r.json()


@pytest.mark.django_db
def test_agreeing_on_the_share(world, django_capture_on_commit_callbacks):
    w = world
    url = f"{H}{w['shop_link'].id}/share/"
    for bad in ("-1", "100.5", "ten"):
        assert w["hosp"].post(url, {"hospital_percent": bad}, format="json").status_code == 400
    r = w["hosp"].post(url, {"hospital_percent": "10", "note": "For our patients"}, format="json")
    assert r.status_code == 201 and r.json()["pending"]["hospital_percent"] == "10.00" and r.json()["pending"]["incoming"] is False
    pending = r.json()["pending"]["id"]
    assert w["hosp"].post(url, {"hospital_percent": "12"}, format="json").status_code == 400  # one waiting at a time
    assert w["hosp"].post(f"{url}accept/", {"agreement": pending}, format="json").status_code == 400  # not its own
    assert w["pharm"].post(f"{P}{w['shop_link'].id}/share/withdraw/", {"agreement": pending}, format="json").status_code == 400
    assert w["pharm"].post(f"{P}{w['shop_link'].id}/share/decline/", {"agreement": pending}, format="json").status_code == 400  # a note
    seen = w["pharm"].get(f"{P}{w['shop_link'].id}/report/").json()["share"]
    assert seen["pending"]["incoming"] is True and seen["active"] is None
    w["pharm"].post(f"{P}{w['shop_link'].id}/share/decline/", {"agreement": pending, "note": "Too high"}, format="json")
    assert ShareAgreement.objects.get(pk=pending).status == "declined"
    # Agreed at 10 %, then replaced by 20 %: one agreed at a time.
    assert agree(w, w["shop_link"].id, "10", django_capture_on_commit_callbacks)["active"]["business_percent"] == "90.00"
    agree(w, w["shop_link"].id, "20", django_capture_on_commit_callbacks)
    assert list(ShareAgreement.objects.filter(link=w["shop_link"]).values_list("hospital_percent", "status")
                .order_by("id")) == [(D("10"), "declined"), (D("10"), "replaced"), (D("20"), "active")]
    with pytest.raises(IntegrityError), transaction.atomic():  # the database allows one agreed share per link
        ShareAgreement.objects.create(link=w["shop_link"], hospital_percent=5, proposed_by="hospital", status="active")
    # Another hospital can't touch this link; a disconnected link can't agree a new share.
    other = User.objects.create_user("desk@xyz.com", "pw", role="hospital")
    HospitalAdmin.objects.create(user=other, hospital=Hospital.objects.create(name="XYZ", city="Chennai", is_approved=True))
    assert client_for(other).post(url, {"hospital_percent": "5"}, format="json").status_code == 404
    HospitalLink.objects.filter(pk=w["shop_link"].pk).update(status="disconnected")
    assert w["hosp"].post(url, {"hospital_percent": "5"}, format="json").status_code == 400


@pytest.mark.django_db
def test_the_background_job_works_out_each_pharmacy_sales_share(world, django_capture_on_commit_callbacks):
    w = world
    before = w["sell"](2)  # made before any agreement: no share
    assert not ShareEntry.objects.filter(sale=before).exists()
    agree(w, w["shop_link"].id, "10", django_capture_on_commit_callbacks)
    sale = w["sell"](4, discount="5")  # profit: 4 × (25 − 15) − 5 = 35 → hospital 3.50, pharmacy 31.50
    e = ShareEntry.objects.get(sale=sale)
    assert (e.base_amount, e.hospital_share, e.business_share, e.status) == (D("35.00"), D("3.50"), D("31.50"), "counted")

    # Both see the shares; only the pharmacy sees its profit (the base).
    mine = w["pharm"].get(f"{P}{w['shop_link'].id}/report/").json()
    theirs = w["hosp"].get(f"{H}{w['shop_link'].id}/report/").json()
    row = next(r for r in mine["orders"] if r["id"] == sale.id)
    assert (row["share"]["hospital_share"], row["share"]["base_amount"]) == ("3.50", "35.00")
    their_row = next(r for r in theirs["orders"] if r["id"] == sale.id)
    assert their_row["share"]["business_share"] == "31.50" and "base_amount" not in their_row["share"]
    assert theirs["share"]["totals"]["hospital_total"] == "3.50" and theirs["share"]["active"]["hospital_percent"] == "10.00"
    assert "profit" not in str(theirs["totals"]) and next(r for r in theirs["orders"] if r["id"] == before.id)["share"] is None

    # Cancelling the sale: worked out again, no longer counted.
    with django_capture_on_commit_callbacks(execute=True):
        sales.cancel(sale, "Returned")
    e.refresh_from_db()
    assert (e.status, e.hospital_share) == ("not_counted", D("0"))
    # A new agreement applies to new sales; older ones keep their percentage.
    agree(w, w["shop_link"].id, "20", django_capture_on_commit_callbacks)
    newer = w["sell"](1)  # profit 10 → hospital 2.00
    assert ShareEntry.objects.get(sale=newer).hospital_share == D("2.00")
    assert ShareEntry.objects.get(sale=sale).percent == D("10.00")
    # An agreement with shares can't be deleted on its own, but the whole pharmacy can (2026-12-04).
    from django.db.models import RestrictedError

    with pytest.raises(RestrictedError), transaction.atomic():
        ShareEntry.objects.get(sale=sale).agreement.delete()
    w["shop"].delete()
    assert not ShareEntry.objects.exists() and not ShareAgreement.objects.exists()


@pytest.mark.django_db
def test_the_background_job_follows_each_lab_bill_to_payment(world, django_capture_on_commit_callbacks):
    w = world
    agree(w, w["lab_link"].id, "15", django_capture_on_commit_callbacks)
    order = w["lab_order"]()  # a walk-in with ABC's prescription (recorded by the lab)
    with django_capture_on_commit_callbacks(execute=True):
        bill = billing.create(w["lab"], order.id, w["lu"], {})
    e = ShareEntry.objects.get(lab_bill=bill)
    assert (e.status, e.hospital_share, e.business_share) == ("waiting", D("60.00"), D("340.00"))  # what it will be
    data = w["hosp"].get(f"{H}{w['lab_link'].id}/report/").json()
    assert data["share"]["totals"]["hospital_total"] == "0" and data["share"]["totals"]["hospital_waiting"] == "60.00"
    with django_capture_on_commit_callbacks(execute=True):
        billing.complete(bill, {"method": "upi"})
    e.refresh_from_db()
    assert e.status == "counted"
    assert w["labc"].get(f"{P}{w['lab_link'].id}/report/").json()["share"]["totals"]["business_total"] == "340.00"
    with django_capture_on_commit_callbacks(execute=True):
        billing.reopen(bill, {"reason": "Payment bounced"})
    e.refresh_from_db()
    assert e.status == "waiting"
    with django_capture_on_commit_callbacks(execute=True):
        billing.cancel(bill, {"reason": "Not done"})
    e.refresh_from_db()
    assert (e.status, e.hospital_share) == ("not_counted", D("0"))


@pytest.mark.django_db
def test_share_notifications_open_the_connections_own_page(world, django_capture_on_commit_callbacks):
    """Owner request 2026-12-16: clicking a profit-share notification opens that connection's page, not the list."""
    from apps.notifications.models import Notification

    w = world
    link = w["shop_link"]
    with django_capture_on_commit_callbacks(execute=True):
        r = w["hosp"].post(f"{H}{link.id}/share/", {"hospital_percent": "10"}, format="json")
    told = Notification.objects.filter(title="Profit share proposed").first()
    assert told is not None and told.link == f"/pharmacy/hospitals/{link.id}"
    with django_capture_on_commit_callbacks(execute=True):
        w["pharm"].post(f"{P}{link.id}/share/accept/", {"agreement": r.json()["pending"]["id"]}, format="json")
    assert Notification.objects.get(title="Profit share agreed").link == f"/admin/connect-pharmacy/{link.id}"


@pytest.mark.django_db
def test_the_pharmacy_revenue_page_splits_the_total_between_the_pharmacy_and_each_hospital(world, django_capture_on_commit_callbacks):
    """Owner request 2026-12-16: the lab's Revenue page for pharmacies too (the share is a % of the profit)."""
    w = world
    w["sell"](2)  # before any agreement: revenue, no share
    agree(w, w["shop_link"].id, "10", django_capture_on_commit_callbacks)
    w["sell"](4, discount="5")  # profit 35 → hospital 3.50
    d = w["pharm"].get("/api/pharmacy/revenue/").json()
    total = sum(s.total for s in w["shop"].sales.filter(status="completed"))
    assert D(str(d["total"])) == total and D(str(d["pending"])) == 0
    assert D(str(d["profit"])) == D("2") * (D("25") - D("15")) + D("35")
    [row] = d["hospitals"]
    assert D(str(row["share"])) == D("3.50") and D(str(row["percent"])) == D("10")
    assert D(str(d["business"]["share"])) + D(str(row["share"])) == total  # the parts add up to the total
    assert w["hosp"].get("/api/pharmacy/revenue/").status_code == 403


@pytest.mark.django_db
def test_a_prescription_from_the_doctors_own_clinic_gives_the_hospital_no_share(world, django_capture_on_commit_callbacks):
    """Owner request 2026-12-22: a doctor works at a hospital in the morning and their own clinic in the evening."""
    w = world
    agree(w, w["shop_link"].id, "10", django_capture_on_commit_callbacks)
    doc = client_for(w["doctor"])
    post = lambda **extra: doc.post("/api/records/prescriptions/", {"patient_id": w["pid"], "items": [{"medicine": "Azithral"}],  # noqa: E731
                                                                     **extra}, format="json")
    at_hospital = post()  # the doctor's hospital by default
    clinic = post(place="clinic", clinic_name="Asha Family Clinic")
    assert at_hospital.status_code == clinic.status_code == 201
    assert MedicalRecord.objects.get(pk=at_hospital.json()["id"]).issued_by_hospital == w["abc"]
    assert MedicalRecord.objects.get(pk=clinic.json()["id"]).issued_by_hospital is None
    assert clinic.json()["issued_by_hospital_name"] is None
    # Only the doctor's own hospital or own clinic: anything else is refused.
    assert post(place="another").status_code == 400

    def sell_on(rx_id):
        with django_capture_on_commit_callbacks(execute=True):
            return sales.sell(w["shop"], w["su"], {"method": "cash", "items": [{"medicine": w["azi"].id, "quantity": 2}],
                                                   "_prescription": MedicalRecord.objects.get(pk=rx_id)})

    from_clinic = sell_on(clinic.json()["id"])
    assert from_clinic.rx_hospital_id is None and not ShareEntry.objects.filter(sale=from_clinic).exists()
    from_hospital = sell_on(at_hospital.json()["id"])
    assert from_hospital.rx_hospital_id == w["abc"].id and ShareEntry.objects.get(sale=from_hospital).hospital_share == D("2.00")


@pytest.mark.django_db
def test_tests_recommended_at_the_doctors_own_clinic_give_the_hospital_no_share(world, django_capture_on_commit_callbacks):
    """Owner request 2026-12-22: the same hospital / own clinic choice for recommended lab tests."""
    w = world
    agree(w, w["lab_link"].id, "15", django_capture_on_commit_callbacks)
    doc, pat = client_for(w["doctor"]), client_for(w["patient"])

    def booked_bill(**extra):
        rec = doc.post("/api/labs/recommendations/", {"patient_id": w["pid"], "tests": ["CBC"], **extra}, format="json")
        assert rec.status_code == 201, rec.json()
        r = pat.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["cbc"].id], "recommendation": rec.json()["id"]}, format="json")
        assert r.status_code == 201, r.json()
        with django_capture_on_commit_callbacks(execute=True):
            return rec.json(), billing.create(w["lab"], r.json()["id"], w["lu"], {})

    rec, bill = booked_bill(place="clinic")
    assert rec["hospital_name"] is None and not ShareEntry.objects.filter(lab_bill=bill).exists()
    rec, bill = booked_bill()  # the doctor's hospital by default
    assert rec["hospital_name"] == "ABC Hospital" and ShareEntry.objects.get(lab_bill=bill).hospital_share == D("60.00")
    assert doc.post("/api/labs/recommendations/", {"patient_id": w["pid"], "tests": ["CBC"], "place": "x"},
                    format="json").status_code == 400
