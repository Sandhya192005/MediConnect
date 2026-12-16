"""A connected hospital's referred patients at a lab (owner request 2026-12-01, connections phase 4)."""

from decimal import Decimal

import pytest

from apps.doctors.models import DoctorProfile
from apps.hospitals.models import Hospital
from apps.providers.models import HospitalLink
from apps.staff.models import HospitalAdmin

from . import billing
from .models import LabBill, LabOrder
from .tests import User, client_for, private_media, run_to_ready, world  # noqa: F401  (fixtures)


@pytest.fixture
def linked(world):
    w = world
    abc = Hospital.objects.create(name="ABC Hospital", city="Chennai", is_approved=True)
    xyz = Hospital.objects.create(name="XYZ Hospital", city="Chennai", is_approved=True)
    desk = User.objects.create_user("desk@abc.com", "pw", role="hospital")
    HospitalAdmin.objects.create(user=desk, hospital=abc)
    link = HospitalLink.objects.create(hospital=abc, provider=w["lab"], requested_by="provider", status="connected")
    DoctorProfile.objects.filter(user=w["doctor"]).update(hospital=abc)
    other_doc = User.objects.create_user("xyzdoc@x.com", "pw", role="doctor", first_name="Ravi")
    DoctorProfile.objects.filter(user=other_doc).update(hospital=xyz)
    doc, pat, lab = client_for(w["doctor"]), client_for(w["patient"]), client_for(w["lab_user"])

    def referred(test, by=doc):
        rec = by.post("/api/labs/recommendations/", {"patient_id": w["pid"], "tests": [test.name]}, format="json").json()
        r = pat.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [test.id], "recommendation": rec["id"]}, format="json")
        assert r.status_code == 201, r.json()
        return LabOrder.objects.get(pk=r.json()["id"])

    done = referred(w["glucose"])  # ABC: report ready, bill paid (₹150)
    item = lab.get(f"/api/lab/orders/{done.id}/").json()["items"][0]
    run_to_ready(lab, done.id, w, [{"item": item["id"], "parameter": item["parameters"][0]["id"], "value": "92"}])
    billing.complete(billing.create(w["lab"], done.id, w["lab_user"], {}), {"method": "cash"})
    waiting = referred(w["cbc"])  # ABC: in progress, bill pending (₹400)
    billing.create(w["lab"], waiting.id, w["lab_user"], {})
    gone = referred(w["glucose"])  # ABC: cancelled by the patient
    assert pat.post(f"/api/labs/orders/{gone.id}/cancel/").status_code == 200
    # Not ABC's: another hospital's referral, the patient's own booking, and a walk-in at the lab.
    referred(w["cbc"], by=client_for(other_doc))
    pat.post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["glucose"].id]}, format="json")
    lab.post("/api/lab/orders/", {"patient_id": w["pid"], "tests": [w["cbc"].id]}, format="json")
    return {**w, "xyz": xyz, "abc": abc, "desk": desk, "link": link, "done": done, "waiting": waiting, "gone": gone}


@pytest.mark.django_db
def test_the_lab_sees_only_this_hospitals_referrals_with_its_money(linked):
    w = linked
    data = client_for(w["lab_user"]).get(f"/api/provider/hospital-links/{w['link'].id}/report/").json()
    assert data["kind"] == "lab" and data["link"]["hospital"]["name"] == "ABC Hospital"
    t = data["totals"]
    assert (t["requests"], t["in_progress"], t["completed"], t["cancelled"], t["patients"], t["tests"]) == (2, 1, 1, 1, 1, 2)
    assert Decimal(t["revenue"]) == Decimal("550") and "received" not in t and "pending" not in t  # no Received card (2026-12-16)
    rows = {r["id"]: r for r in data["orders"]}
    assert set(rows) == {w["done"].id, w["waiting"].id, w["gone"].id}  # never XYZ's, the patient's own, or walk-ins
    done = rows[w["done"].id]
    assert (done["test_status_label"], done["payment_status_label"]) == ("Completed", "Completed")
    assert done["patient"] == {"name": "Nila R", "patient_id": w["pid"], "age": None, "gender": "", "phone": "", "address": ""}
    assert done["recommended_by"] == "Dr. Asha K"
    assert done["tests"] == [{"name": "Fasting blood sugar", "price": "150.00"}] and done["report"]["record_type"] == "lab_report"
    waiting = rows[w["waiting"].id]
    assert (waiting["test_status_label"], waiting["payment_status_label"], waiting["report"]) == ("In Progress", "Pending", None)
    assert (rows[w["gone"].id]["test_status_label"], rows[w["gone"].id]["payment_status_label"]) == ("Cancelled", "No bill yet")


@pytest.mark.django_db
def test_the_hospital_sees_its_patients_tests_and_reports_but_not_the_labs_money_detail(linked):
    w = linked
    data = client_for(w["desk"]).get(f"/api/hospital-admin/provider-links/{w['link'].id}/report/").json()
    assert data["link"]["provider"]["name"] == "City Diagnostics"
    assert Decimal(data["totals"]["revenue"]) == Decimal("550") and data["totals"]["requests"] == 2
    assert "received" not in data["totals"] and "pending" not in data["totals"]
    done = next(r for r in data["orders"] if r["id"] == w["done"].id)
    assert done["report"] is not None  # the hospital can open the report the patient keeps
    assert client_for(w["desk"]).get(f"/api/records/{done['report']['id']}/file/").status_code == 200
    # Disconnected: closed for both sides.
    HospitalLink.objects.filter(pk=w["link"].pk).update(status="disconnected")
    assert client_for(w["desk"]).get(f"/api/hospital-admin/provider-links/{w['link'].id}/report/").status_code == 403
    assert client_for(w["lab_user"]).get(f"/api/provider/hospital-links/{w['link'].id}/report/").status_code == 403
    assert LabBill.objects.count() == 2  # nothing changed by looking


@pytest.mark.django_db
def test_a_walk_in_whose_prescription_names_a_connected_hospital_is_in_its_report(linked):
    """Owner request 2026-12-02: the lab records the hospital at its counter."""
    w = linked
    lab, desk = client_for(w["lab_user"]), client_for(w["desk"])
    body = {"patient_id": w["pid"], "tests": [w["cbc"].id]}
    r = lab.post("/api/lab/orders/", {**body, "hospital": w["abc"].id}, format="json")
    assert r.status_code == 201, r.json()
    oid = r.json()["id"]
    assert r.json()["referred_by_hospital_name"] == "ABC Hospital"
    billing.create(w["lab"], oid, w["lab_user"], {})
    for data in (lab.get(f"/api/provider/hospital-links/{w['link'].id}/report/").json(),
                 desk.get(f"/api/hospital-admin/provider-links/{w['link'].id}/report/").json()):
        rows = {x["id"]: x for x in data["orders"]}
        assert (rows[oid]["referral"], rows[oid]["recommended_by"]) == ("prescription", None)
        assert rows[oid]["payment_status_label"] == "Pending" and rows[w["done"].id]["referral"] == "recommendation"
        assert data["totals"]["requests"] == 3 and Decimal(data["totals"]["revenue"]) == Decimal("950")
        assert len(data["orders"]) == 4  # the plain walk-in and the other orders still aren't there
    # The patient sees which hospital the lab recorded.
    mine = {x["id"]: x for x in client_for(w["patient"]).get("/api/labs/orders/").json()}
    assert mine[oid]["referred_by_hospital_name"] == "ABC Hospital"

    # Only a hospital the lab is connected with; nothing is saved otherwise.
    before = LabOrder.objects.count()
    for bad in (w["xyz"].id, 999999, "abc"):
        assert lab.post("/api/lab/orders/", {**body, "hospital": bad}, format="json").status_code == 400
    HospitalLink.objects.filter(pk=w["link"].pk).update(status="disconnected")
    assert lab.post("/api/lab/orders/", {**body, "hospital": w["abc"].id}, format="json").status_code == 400
    assert LabOrder.objects.count() == before
    # A patient can't set it on their own booking.
    own = client_for(w["patient"]).post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["cbc"].id],
                                                              "hospital": w["abc"].id}, format="json")
    assert own.status_code == 201 and LabOrder.objects.get(pk=own.json()["id"]).referred_by_hospital is None


@pytest.mark.django_db
def test_the_hospital_sees_its_customers_contact_and_opens_their_bills(linked):
    """Owner request 2026-12-16: phone, address and Open bill for the hospital's own referred customers only."""
    from .patients import remember

    w = linked
    remember(w["lab"], w["patient"], phone="98400 11111", address="4, Gandhi Street")
    desk = client_for(w["desk"])
    base = f"/api/hospital-admin/provider-links/{w['link'].id}"
    done = next(r for r in desk.get(f"{base}/report/").json()["orders"] if r["id"] == w["done"].id)
    assert (done["patient"]["phone"], done["patient"]["address"]) == ("98400 11111", "4, Gandhi Street")
    bill = desk.get(f"{base}/bills/{done['bill']['id']}/").json()
    assert (bill["number"], Decimal(bill["total"]), bill["status"]) == (done["bill"]["number"], Decimal("150"), "completed")
    assert "base_amount" not in bill and "profit" not in bill  # the lab's profit stays private
    # Never another customer's bill: a walk-in's at the same lab, nor through another hospital's account.
    walk_in = LabOrder.objects.filter(lab=w["lab"], source=LabOrder.Source.LAB).first()
    other = billing.create(w["lab"], walk_in.id, w["lab_user"], {})
    assert desk.get(f"{base}/bills/{other.id}/").status_code == 404
    xyz_desk = User.objects.create_user("desk@xyz.com", "pw", role="hospital")
    HospitalAdmin.objects.create(user=xyz_desk, hospital=w["xyz"])
    assert client_for(xyz_desk).get(f"{base}/bills/{done['bill']['id']}/").status_code == 404
    # Disconnected: closed.
    HospitalLink.objects.filter(pk=w["link"].pk).update(status="disconnected")
    assert desk.get(f"{base}/bills/{done['bill']['id']}/").status_code == 403


@pytest.mark.django_db
def test_the_lab_sees_test_requests_split_by_hospital_and_own_customers(linked):
    """Owner request 2026-12-16: Dashboard and Test Orders show hospital customers and the lab's own apart."""
    w = linked
    lab = client_for(w["lab_user"])
    # ABC's three (one cancelled) and XYZ's one are from hospitals; the patient's own booking and the walk-in are own.
    req = lab.get("/api/lab/dashboard/").json()["requests"]
    assert req["all"] == {"total": 5, "in_progress": 4, "completed": 1}
    assert req["hospital"] == {"total": 3, "in_progress": 2, "completed": 1}
    assert req["own"] == {"total": 2, "in_progress": 2, "completed": 0}
    assert lab.get("/api/lab/orders/counts/", {"online": 1}).json() == {"all": 6, "hospital": 4, "own": 2}
    hospital = {o["id"] for o in lab.get("/api/lab/orders/", {"online": 1, "source": "hospital"}).json()}
    own = {o["id"] for o in lab.get("/api/lab/orders/", {"online": 1, "source": "own"}).json()}
    assert {w["done"].id, w["waiting"].id, w["gone"].id} <= hospital and len(hospital) == 4 and len(own) == 2
    assert not hospital & own
    assert lab.get("/api/lab/orders/counts/", {"online": 1, "status": "cancelled"}).json() == {"all": 1, "hospital": 1, "own": 0}


@pytest.mark.django_db
def test_the_lab_dashboard_splits_revenue_and_shows_each_hospitals_share(linked, django_capture_on_commit_callbacks):
    """Owner request 2026-12-16: revenue from hospital customers vs own customers, and each connected hospital's share."""
    w = linked
    lab = client_for(w["lab_user"])
    # ABC proposes 10 %, the lab accepts; a new bill for ABC's waiting order is then paid (₹400 → ₹40 / ₹360).
    with django_capture_on_commit_callbacks(execute=True):
        a = client_for(w["desk"]).post(f"/api/hospital-admin/provider-links/{w['link'].id}/share/", {"hospital_percent": "10"}, format="json")
        lab.post(f"/api/provider/hospital-links/{w['link'].id}/share/accept/", {"agreement": a.json()["pending"]["id"]}, format="json")
    with django_capture_on_commit_callbacks(execute=True):
        billing.cancel(LabBill.objects.get(order=w["waiting"], status="pending"), {"reason": "Redo"})
        billing.complete(billing.create(w["lab"], w["waiting"].id, w["lab_user"], {}), {"method": "upi"})
    # An own customer's unpaid bill (the patient's own booking).
    own = LabOrder.objects.filter(lab=w["lab"], source=LabOrder.Source.PATIENT, recommendations__isnull=True).first()
    billing.create(w["lab"], own.id, w["lab_user"], {})

    d = lab.get("/api/lab/dashboard/").json()
    assert Decimal(str(d["money_split"]["hospital"]["paid_this_month"])) == Decimal("550")  # ₹150 + ₹400
    assert Decimal(str(d["money_split"]["own"]["pending"])) == Decimal(own.items.first().price)
    assert Decimal(str(d["money_split"]["own"]["paid_this_month"])) == 0
    [abc] = d["hospitals"]  # only connected hospitals (XYZ isn't connected)
    assert abc["hospital"] == "ABC Hospital" and Decimal(str(abc["percent"])) == Decimal("10")
    assert Decimal(str(abc["revenue"])) == Decimal("550") and "received" not in abc
    assert (Decimal(str(abc["hospital_share"])), Decimal(str(abc["your_share"]))) == (Decimal("40"), Decimal("360"))


@pytest.mark.django_db
def test_the_revenue_page_splits_the_total_between_the_lab_and_each_hospital(linked, django_capture_on_commit_callbacks):
    """Owner request 2026-12-16: total revenue in the middle, split into the lab's part and each hospital's share."""
    w = linked
    lab = client_for(w["lab_user"])
    with django_capture_on_commit_callbacks(execute=True):
        a = client_for(w["desk"]).post(f"/api/hospital-admin/provider-links/{w['link'].id}/share/", {"hospital_percent": "10"}, format="json")
        lab.post(f"/api/provider/hospital-links/{w['link'].id}/share/accept/", {"agreement": a.json()["pending"]["id"]}, format="json")
    with django_capture_on_commit_callbacks(execute=True):
        billing.cancel(LabBill.objects.get(order=w["waiting"], status="pending"), {"reason": "Redo"})
        billing.complete(billing.create(w["lab"], w["waiting"].id, w["lab_user"], {}), {"method": "upi"})  # ₹400 → ₹40
    own = LabOrder.objects.filter(lab=w["lab"], source=LabOrder.Source.PATIENT, recommendations__isnull=True).first()
    billing.create(w["lab"], own.id, w["lab_user"], {})  # an own customer's unpaid bill, no share

    d = lab.get("/api/lab/revenue/").json()
    own_total = Decimal(own.items.first().price)
    assert Decimal(str(d["total"])) == Decimal("550") + own_total
    assert Decimal(str(d["pending"])) == own_total
    [abc] = d["hospitals"]
    assert abc["hospital"] == "ABC Hospital" and Decimal(str(abc["share"])) == Decimal("40")
    assert Decimal(str(abc["patients_revenue"])) == Decimal("550")
    # The parts add up to the total.
    assert Decimal(str(d["business"]["share"])) + Decimal(str(abc["share"])) == Decimal(str(d["total"]))
    # Other roles can't read it.
    assert client_for(w["desk"]).get("/api/lab/revenue/").status_code == 403


@pytest.mark.django_db
def test_lab_and_bill_notifications_open_their_own_page(linked, django_capture_on_commit_callbacks):
    """Owner request 2026-12-16: every notification opens the page of the thing it is about."""
    from apps.notifications.models import Notification

    w = linked
    with django_capture_on_commit_callbacks(execute=True):
        r = client_for(w["patient"]).post("/api/labs/orders/", {"lab": w["lab"].id, "tests": [w["cbc"].id]}, format="json")
        bill = billing.create(w["lab"], r.json()["id"], w["lab_user"], {})
    new = Notification.objects.filter(user=w["lab_user"], kind="lab_order_new").latest("id")
    assert new.link == f"/lab/patients/{w['pid']}"
    assert Notification.objects.filter(user=w["patient"], kind__startswith="lab_bill_").latest("id").link == f"/patient/payments/lab/{bill.id}"
