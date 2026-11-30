"""Counter sales, first-expiry-first-out and daily stock alerts (owner request 2026-11-30, lab & pharmacy Step 7)."""

import threading
from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.db import IntegrityError, connection, transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile
from apps.notifications.models import Notification
from apps.providers.models import Provider, ProviderAccount

from . import sales as sales_service
from .models import Medicine, Sale, StockBatch
from .tasks import stock_alerts

User = get_user_model()


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def make_pharmacy(name="Lake Pharmacy"):
    p = Provider.objects.create(kind="pharmacy", name=name, city="Chennai", email=f"{name.split()[0].lower()}@x.com")
    user = User.objects.create_user(p.email, "pw", role="pharmacy", first_name=name)
    ProviderAccount.objects.create(user=user, provider=p)
    return p, user


def batch(med, no, qty, days):
    return StockBatch.objects.create(medicine=med, batch_no=no, expiry_date=timezone.localdate() + timedelta(days=days),
                                     quantity=qty, received_quantity=max(qty, 1), received_on=timezone.localdate())


@pytest.fixture
def world():
    p, user = make_pharmacy()
    dolo = Medicine.objects.create(pharmacy=p, brand_name="Dolo", strength="650 mg", sale_price="2.00", reorder_level=10)
    azi = Medicine.objects.create(pharmacy=p, brand_name="Azithral", strength="500 mg", sale_price="25.00",
                                  prescription_required=True, reorder_level=2)
    return {"p": p, "user": user, "c": client_for(user), "dolo": dolo, "azi": azi}


def sell(c, items, **extra):
    return c.post("/api/pharmacy/sales/", {"items": items, "method": "cash", **extra}, format="json")


@pytest.mark.django_db
def test_a_sale_takes_the_batch_that_expires_first_and_never_an_expired_one(world):
    w = world
    old = batch(w["dolo"], "EXPIRED", 50, -1)
    late = batch(w["dolo"], "LATE", 20, 300)
    soon = batch(w["dolo"], "SOON", 5, 20)
    r = sell(w["c"], [{"medicine": w["dolo"].id, "quantity": 8}], discount="1")
    assert r.status_code == 201, r.json()
    s = r.json()
    year = timezone.localdate().year
    assert (s["number"], s["subtotal"], s["discount"], s["total"], s["status"]) == (f"LP-{year}-0001", 16, 1, 15, "completed")
    assert [(b["batch_no"], b["quantity"]) for b in s["items"][0]["batches"]] == [("SOON", 5), ("LATE", 3)]
    for b in (old, late, soon):
        b.refresh_from_db()
    assert (soon.quantity, late.quantity, old.quantity) == (0, 17, 50)  # expired stock untouched
    # More than the unexpired stock: refused, nothing taken.
    r = sell(w["c"], [{"medicine": w["dolo"].id, "quantity": 18}])
    assert r.status_code == 400 and "Only 17" in str(r.json())
    late.refresh_from_db()
    assert late.quantity == 17
    # The same medicine twice in one sale is added up.
    r = sell(w["c"], [{"medicine": w["dolo"].id, "quantity": 2}, {"medicine": w["dolo"].id, "quantity": 3}])
    assert r.json()["items"][0]["quantity"] == 5 and r.json()["number"].endswith("-0002")


@pytest.mark.django_db
def test_cancelling_puts_the_units_back_into_the_same_batches(world):
    w = world
    a, b = batch(w["dolo"], "A", 3, 10), batch(w["dolo"], "B", 10, 100)
    sid = sell(w["c"], [{"medicine": w["dolo"].id, "quantity": 5}]).json()["id"]
    assert w["c"].post(f"/api/pharmacy/sales/{sid}/cancel/", {}, format="json").status_code == 400  # needs a reason
    r = w["c"].post(f"/api/pharmacy/sales/{sid}/cancel/", {"reason": "Returned unopened"}, format="json")
    assert (r.json()["status"], r.json()["cancel_reason"]) == ("cancelled", "Returned unopened")
    a.refresh_from_db()
    b.refresh_from_db()
    assert (a.quantity, b.quantity) == (3, 10)
    assert w["c"].post(f"/api/pharmacy/sales/{sid}/cancel/", {"reason": "again"}, format="json").status_code == 400
    # A batch that has been sold from can't be deleted.
    assert w["c"].delete(f"/api/pharmacy/batches/{a.id}/").status_code == 400


@pytest.mark.django_db
def test_prescription_medicines_need_a_note_and_the_patient_sees_their_bill(world, django_capture_on_commit_callbacks):
    w = world
    batch(w["azi"], "AZ1", 6, 100)
    assert sell(w["c"], [{"medicine": w["azi"].id, "quantity": 3}]).status_code == 400  # no prescription note
    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila")
    pid = PatientProfile.for_user(patient).patient_id
    assert sell(w["c"], [{"medicine": w["azi"].id, "quantity": 3}], rx_note="Dr. Asha, 29 Nov",
                patient_id="P000000").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        r = sell(w["c"], [{"medicine": w["azi"].id, "quantity": 3}], rx_note="Dr. Asha, 29 Nov", patient_id=pid.lower(), method="upi")
    assert r.status_code == 201, r.json()
    s = r.json()
    assert s["patient"]["patient_id"] == pid and s["notes"] == "Prescription: Dr. Asha, 29 Nov" and s["method_label"] == "UPI"
    assert Notification.objects.filter(user=patient, kind="pharmacy_bill").exists()
    mine = client_for(patient).get("/api/pharmacy/my-bills/").json()["sales"]
    assert [x["number"] for x in mine] == [s["number"]]
    assert client_for(patient).get(f"/api/pharmacy/my-bills/?id={s['id']}").json()["total"] == 75
    other = User.objects.create_user("o@x.com", "pw")
    assert client_for(other).get("/api/pharmacy/my-bills/").json()["sales"] == []
    assert client_for(other).get(f"/api/pharmacy/my-bills/?id={s['id']}").status_code == 404


@pytest.mark.django_db
def test_sale_rules_and_privacy(world):
    w = world
    batch(w["dolo"], "A", 10, 100)
    c = w["c"]
    assert sell(c, []).status_code == 400
    assert sell(c, [{"medicine": w["dolo"].id, "quantity": 0}]).status_code == 400
    assert c.post("/api/pharmacy/sales/", {"items": [{"medicine": w["dolo"].id, "quantity": 1}]}, format="json").status_code == 400  # no method
    assert sell(c, [{"medicine": w["dolo"].id, "quantity": 1}], discount="5").status_code == 400  # discount > bill
    other, other_user = make_pharmacy("Other Pharmacy")
    assert sell(client_for(other_user), [{"medicine": w["dolo"].id, "quantity": 1}]).status_code == 400  # not its medicine
    sid = sell(c, [{"medicine": w["dolo"].id, "quantity": 1}]).json()["id"]
    assert client_for(other_user).get(f"/api/pharmacy/sales/{sid}/").status_code == 404
    w["dolo"].is_active = False
    w["dolo"].save()
    assert sell(c, [{"medicine": w["dolo"].id, "quantity": 1}]).status_code == 400  # switched off
    listed = c.get(f"/api/pharmacy/sales/?day={timezone.localdate()}").json()
    assert (listed["count"], listed["total"]) == (1, 2)
    d = c.get("/api/pharmacy/dashboard/").json()
    assert d["sales_today"] == {"count": 1, "total": 2} and d["sales_month"]["count"] == 1


@pytest.mark.django_db
def test_the_database_never_lets_a_batch_go_below_zero(world):
    b = batch(world["dolo"], "A", 1, 100)
    from django.db.models import F

    with pytest.raises(IntegrityError), transaction.atomic():
        StockBatch.objects.filter(pk=b.pk).update(quantity=F("quantity") - 2)


@pytest.mark.django_db(transaction=True)
def test_two_counters_selling_the_last_units_at_once_cannot_both_succeed():
    """Two threads, each with its own database connection, sell the last 3 units at the same moment."""
    p, user = make_pharmacy()
    med = Medicine.objects.create(pharmacy=p, brand_name="Dolo", sale_price="2.00")
    b = batch(med, "LAST", 3, 100)
    results, start = [], threading.Barrier(2)

    def counter():
        try:
            start.wait()
            sales_service.sell(p, user, {"items": [{"medicine": med.id, "quantity": 3}], "method": "cash"})
            results.append("sold")
        except ValidationError:
            results.append("refused")
        finally:
            connection.close()

    threads = [threading.Thread(target=counter) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    b.refresh_from_db()
    assert sorted(results) == ["refused", "sold"] and b.quantity == 0
    assert Sale.objects.count() == 1


@pytest.mark.django_db
def test_daily_stock_alerts(world):
    w = world
    batch(w["dolo"], "LOW", 4, 15)      # low (≤ 10) and expires within 30 days
    batch(w["azi"], "AZ", 50, 60)       # fine stock, expires within 90 days
    batch(w["azi"], "OLD", 7, -5)       # expired
    assert stock_alerts() == 1
    n = Notification.objects.get(user=w["user"], kind="pharmacy_stock_alert")
    assert "1 low on stock (0 out): Dolo 650 mg." in n.message
    assert "1 batch expire within 30 days." in n.message and "1 more within 90 days." in n.message
    assert "7 expired units" in n.message
    # A pharmacy with nothing to report gets nothing.
    quiet, quiet_user = make_pharmacy("Quiet Pharmacy")
    m = Medicine.objects.create(pharmacy=quiet, brand_name="X", sale_price=1, reorder_level=1)
    batch(m, "Q", 100, 400)
    Notification.objects.all().delete()
    stock_alerts()
    assert not Notification.objects.filter(user=quiet_user).exists()
