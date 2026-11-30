"""Pharmacy medicines, shelves and stock batches (owner request 2026-11-30, lab & pharmacy Step 6)."""

from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.providers.models import Provider, ProviderAccount

from .models import Medicine, Rack, StockBatch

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


@pytest.fixture
def world():
    p, user = make_pharmacy()
    c = client_for(user)
    rack = c.post("/api/pharmacy/racks/", {"name": "a", "rows": 4, "columns": 5}, format="json").json()
    return {"p": p, "user": user, "c": c, "rack": rack}


def add_med(c, on_rack, **extra):
    body = {"brand_name": "Dolo 650", "generic_name": "Paracetamol", "strength": "650 mg", "form": "tablet",
            "sale_price": "2.00", "reorder_level": 20, "rack": on_rack["id"], "shelf_row": 3, "shelf_column": 2, **extra}
    return c.post("/api/pharmacy/medicines/", body, format="json")


def receive(c, mid, batch="B1", qty=100, days=200, **extra):
    body = {"batch_no": batch, "expiry_date": (timezone.localdate() + timedelta(days=days)).isoformat(),
            "received_quantity": qty, "purchase_price": "1.20", "supplier": "Apex Distributors", **extra}
    return c.post(f"/api/pharmacy/medicines/{mid}/batches/", body, format="json")


@pytest.mark.django_db
def test_racks_and_medicine_places(world):
    w = world
    c = w["c"]
    assert w["rack"]["name"] == "A"
    assert c.post("/api/pharmacy/racks/", {"name": "A", "rows": 2, "columns": 2}, format="json").status_code == 400  # same name
    assert c.post("/api/pharmacy/racks/", {"name": "B", "rows": 31, "columns": 2}, format="json").status_code == 400
    r = add_med(c, w["rack"])
    assert r.status_code == 201, r.json()
    med = r.json()
    assert (med["place"], med["rack_name"], med["stock"], med["low_stock"]) == ("A-3-2", "A", 0, True)
    # Outside the rack, half a place, or another pharmacy's rack: refused.
    assert add_med(c, w["rack"], brand_name="X1", shelf_row=5).status_code == 400
    assert add_med(c, w["rack"], brand_name="X2", shelf_column=None).status_code == 400
    other, other_user = make_pharmacy("Other Pharmacy")
    other_rack = client_for(other_user).post("/api/pharmacy/racks/", {"name": "Z", "rows": 2, "columns": 2}, format="json").json()
    assert add_med(c, other_rack, brand_name="X3", shelf_row=1, shelf_column=1).status_code == 400
    # The same medicine twice (name + strength + form) is refused; another strength is fine.
    assert add_med(c, w["rack"], brand_name="dolo 650").status_code == 400
    assert add_med(c, w["rack"], strength="500 mg").status_code == 201
    # No place at all is fine (shown as "no place yet").
    assert add_med(c, w["rack"], brand_name="Crocin", rack=None, shelf_row=None, shelf_column=None).json()["place"] == ""
    # The rack can't shrink below a medicine, or be deleted while it holds medicines.
    assert c.patch(f"/api/pharmacy/racks/{w['rack']['id']}/", {"rows": 2}, format="json").status_code == 400
    assert c.delete(f"/api/pharmacy/racks/{w['rack']['id']}/").status_code == 400
    # Moving a medicine off the shelf clears the box.
    r = c.patch(f"/api/pharmacy/medicines/{med['id']}/", {"rack": None}, format="json").json()
    assert (r["place"], r["shelf_row"], r["shelf_column"]) == ("", None, None)


@pytest.mark.django_db
def test_the_grid_shows_each_box(world):
    w = world
    c = w["c"]
    a = add_med(c, w["rack"]).json()
    add_med(c, w["rack"], brand_name="Calpol", shelf_row=3, shelf_column=2)  # shares the box
    receive(c, a["id"], qty=50)
    grid = c.get(f"/api/pharmacy/racks/{w['rack']['id']}/grid/").json()
    assert len(grid["cells"]) == 20
    box = next(x for x in grid["cells"] if (x["row"], x["column"]) == (3, 2))
    assert sorted((m["name"], m["stock"]) for m in box["medicines"]) == [("Calpol 650 mg", 0), ("Dolo 650 650 mg", 50)]


@pytest.mark.django_db
def test_batches_stock_and_expiry(world):
    w = world
    c = w["c"]
    mid = add_med(c, w["rack"]).json()["id"]
    assert receive(c, mid, "b1", qty=100, days=200).status_code == 201
    assert receive(c, mid, "B1").status_code == 400  # the same batch twice
    receive(c, mid, "B2", qty=30, days=10)
    expired = StockBatch.objects.create(medicine_id=mid, batch_no="OLD", expiry_date=timezone.localdate() - timedelta(days=1),
                                        quantity=5, received_quantity=5, received_on=timezone.localdate() - timedelta(days=300))
    m = c.get(f"/api/pharmacy/medicines/{mid}/").json()
    assert (m["stock"], m["expired_stock"], m["low_stock"]) == (130, 5, False)  # expired units never count as stock
    assert m["next_expiry"] == (timezone.localdate() + timedelta(days=10)).isoformat()
    batches = c.get(f"/api/pharmacy/medicines/{mid}/batches/").json()
    assert [b["batch_no"] for b in batches] == ["OLD", "B2", "B1"]  # first to expire first
    assert batches[0]["expired"] is True

    # Input checks.
    assert receive(c, mid, "B3", qty=0).status_code == 400
    assert receive(c, mid, "B4", received_on=(timezone.localdate() + timedelta(days=1)).isoformat()).status_code == 400
    # Corrections: units left can't exceed units received.
    b2 = next(b for b in batches if b["batch_no"] == "B2")
    assert c.patch(f"/api/pharmacy/batches/{b2['id']}/", {"quantity": 31}, format="json").status_code == 400
    assert c.patch(f"/api/pharmacy/batches/{b2['id']}/", {"quantity": 25}, format="json").json()["quantity"] == 25
    assert c.delete(f"/api/pharmacy/batches/{expired.id}/").status_code == 204

    # Filters.
    assert [x["id"] for x in c.get("/api/pharmacy/medicines/?show=expiring").json()] == [mid]
    c.patch(f"/api/pharmacy/medicines/{mid}/", {"reorder_level": 200}, format="json")
    assert [x["id"] for x in c.get("/api/pharmacy/medicines/?show=low").json()] == [mid]
    # A medicine with stock can't be deleted (switch it off instead).
    assert c.delete(f"/api/pharmacy/medicines/{mid}/").status_code == 400


@pytest.mark.django_db
def test_find_on_shelf_and_dashboard(world):
    w = world
    c = w["c"]
    mid = add_med(c, w["rack"]).json()["id"]
    receive(c, mid, qty=12)
    add_med(c, w["rack"], brand_name="Azithral", generic_name="Azithromycin", strength="500 mg", prescription_required=True,
            shelf_row=1, shelf_column=1, reorder_level=5)
    found = c.get("/api/pharmacy/find/?q=paracet").json()
    assert [(f["name"], f["place"], f["stock"]) for f in found] == [("Dolo 650 650 mg", "A-3-2", 12)]
    assert c.get("/api/pharmacy/find/?q=azith").json()[0]["prescription_required"] is True
    assert c.get("/api/pharmacy/find/?q=a").json() == []  # too short
    d = c.get("/api/pharmacy/dashboard/").json()
    assert (d["medicines"], d["low_stock"], d["out_of_stock"], d["racks"], d["no_place"]) == (2, 2, 1, 1, 0)


@pytest.mark.django_db
def test_privacy_between_pharmacies_and_roles(world):
    w = world
    c = w["c"]
    mid = add_med(c, w["rack"]).json()["id"]
    bid = receive(c, mid).json()[0]["id"]
    other, other_user = make_pharmacy("Other Pharmacy")
    o = client_for(other_user)
    assert o.get("/api/pharmacy/medicines/").json() == []
    assert o.get(f"/api/pharmacy/medicines/{mid}/").status_code == 404
    assert o.patch(f"/api/pharmacy/batches/{bid}/", {"quantity": 1}, format="json").status_code == 404
    assert o.get(f"/api/pharmacy/racks/{w['rack']['id']}/grid/").status_code == 404
    assert o.get("/api/pharmacy/find/?q=dolo").json() == []
    lab = Provider.objects.create(kind="lab", name="L", city="C", email="l@x.com")
    lu = User.objects.create_user("l@x.com", "pw", role="lab")
    ProviderAccount.objects.create(user=lu, provider=lab)
    for who in (lu, User.objects.create_user("pat@x.com", "pw")):
        assert client_for(who).get("/api/pharmacy/medicines/").status_code == 403


@pytest.mark.django_db
def test_database_checks(world):
    w = world
    rack = Rack.objects.get(pk=w["rack"]["id"])
    with pytest.raises(IntegrityError), transaction.atomic():
        Medicine.objects.create(pharmacy=w["p"], brand_name="X", sale_price=1, rack=rack)  # place without row/column
    with pytest.raises(IntegrityError), transaction.atomic():
        Medicine.objects.create(pharmacy=w["p"], brand_name="Y", sale_price=-1)
    m = Medicine.objects.create(pharmacy=w["p"], brand_name="Z", sale_price=1, rack=rack, shelf_row=1, shelf_column=1)
    with pytest.raises(IntegrityError), transaction.atomic():
        StockBatch.objects.create(medicine=m, batch_no="B", expiry_date=timezone.localdate(), quantity=10,
                                  received_quantity=5, received_on=timezone.localdate())
    with pytest.raises(IntegrityError), transaction.atomic():
        Rack.objects.create(pharmacy=w["p"], name="Huge", rows=40, columns=1)
    # Deleting the pharmacy removes racks, medicines and batches together.
    StockBatch.objects.create(medicine=m, batch_no="B", expiry_date=timezone.localdate(), quantity=5,
                              received_quantity=5, received_on=timezone.localdate())
    w["p"].delete()
    assert not Medicine.objects.exists() and not Rack.objects.exists() and not StockBatch.objects.exists()
