"""Medicine finder for patients (owner request 2026-11-30, lab & pharmacy Step 9)."""

from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.contrib.gis.geos import Point
from django.utils import timezone
from elasticsearch import ConnectionError as ESConnectionError
from rest_framework.test import APIClient

from apps.providers.models import Provider, ProviderAccount
from apps.search import documents
from apps.search.tests import es_available

from . import finder
from .models import Medicine, StockBatch

User = get_user_model()
pytestmark = pytest.mark.skipif(not es_available(), reason="Elasticsearch not running")

# Chennai: the patient at Anna Nagar; "Near" is ~1 km away, "Far" ~25 km (Tambaram).
HERE = (13.0850, 80.2101)


def shop(name, lat=None, lng=None, approved=True, city="Chennai"):
    p = Provider.objects.create(kind="pharmacy", name=name, city=city, email=f"{name.split()[0].lower()}@x.com",
                                is_approved=approved, location=Point(lng, lat, srid=4326) if lat else None,
                                location_verified=bool(lat), address="1 Main Road", phone="044 1234")
    return p


def med(p, brand, generic, qty=10, days=100, active=True, rx=False):
    m = Medicine.objects.create(pharmacy=p, brand_name=brand, generic_name=generic, strength="650 mg", sale_price="2.00",
                                is_active=active, prescription_required=rx)
    if qty is not None:
        StockBatch.objects.create(medicine=m, batch_no=f"B{m.id}", expiry_date=timezone.localdate() + timedelta(days=days),
                                  quantity=qty, received_quantity=max(qty, 1), received_on=timezone.localdate())
    return m


@pytest.fixture
def world(db):
    near = shop("Near Pharmacy", 13.0920, 80.2150)
    far = shop("Far Pharmacy", 12.9249, 80.1000)
    hidden = shop("Unconnected Pharmacy", 13.0860, 80.2110, approved=False)
    madurai = shop("Madurai Pharmacy", 9.9252, 78.1198, city="Madurai")
    med(near, "Dolo", "Paracetamol")
    med(far, "Crocin", "Paracetamol")
    med(hidden, "Dolo", "Paracetamol")                 # not connected: invisible
    med(madurai, "Calpol", "Paracetamol")
    med(near, "Azithral", "Azithromycin", qty=0)       # sold out
    med(far, "Azee", "Azithromycin", days=-1)          # only expired stock
    med(near, "Pan 40", "Pantoprazole", active=False)  # switched off
    documents.rebuild_all(refresh=True)
    patient = User.objects.create_user("nila@x.com", "pw")
    c = APIClient()
    c.force_authenticate(patient)
    return {"c": c, "near": near, "far": far}


def names(res):
    return [r["pharmacy"]["name"] for r in res["results"]]


def test_near_me_finds_connected_pharmacies_with_unexpired_stock_closest_first(world):
    c = world["c"]
    r = c.get("/api/pharmacies/find/", {"q": "paracetamol", "lat": HERE[0], "lng": HERE[1], "radius_km": 30}).json()
    assert r["degraded"] is False
    assert names(r) == ["Near Pharmacy", "Far Pharmacy"]  # not the unconnected one, not Madurai (too far)
    first = r["results"][0]
    assert first["pharmacy"]["distance_km"] < 2 and first["pharmacy"]["location_verified"] is True
    assert [(m["name"], m["in_stock"]) for m in first["medicines"]] == [("Dolo 650 mg", True)]
    assert "quantity" not in str(first) and "stock\": 10" not in str(r)  # never the number of units
    # A smaller radius leaves the far one out.
    r = c.get("/api/pharmacies/find/", {"q": "paracetamol", "lat": HERE[0], "lng": HERE[1], "radius_km": 5}).json()
    assert names(r) == ["Near Pharmacy"]


def test_sold_out_expired_and_switched_off_medicines_are_not_found(world):
    c = world["c"]
    assert c.get("/api/pharmacies/find/", {"q": "azithromycin"}).json()["results"] == []
    assert c.get("/api/pharmacies/find/", {"q": "pantoprazole"}).json()["results"] == []


def test_typos_brand_generic_and_synonyms(world):
    c = world["c"]
    assert "Near Pharmacy" in names(c.get("/api/pharmacies/find/", {"q": "paracetmol"}).json())   # typo
    assert names(c.get("/api/pharmacies/find/", {"q": "dolo"}).json()) == ["Near Pharmacy"]       # brand
    assert names(c.get("/api/pharmacies/find/", {"q": "crocn"}).json()) == ["Far Pharmacy"]       # typo in a brand
    assert "Near Pharmacy" in names(c.get("/api/pharmacies/find/", {"q": "acetaminophen"}).json())  # synonym


def test_city_browsing_needs_no_location(world):
    r = world["c"].get("/api/pharmacies/find/", {"q": "paracetamol", "city": "madurai"}).json()
    assert names(r) == ["Madurai Pharmacy"] and r["results"][0]["pharmacy"]["distance_km"] is None


def test_input_is_checked(world):
    c = world["c"]
    assert c.get("/api/pharmacies/find/", {"q": "a"}).status_code == 400
    assert c.get("/api/pharmacies/find/", {"q": "dolo", "lat": 13}).status_code == 400  # lat without lng
    assert c.get("/api/pharmacies/find/", {"q": "dolo", "lat": 95, "lng": 80}).status_code == 400
    assert c.get("/api/pharmacies/find/", {"q": "dolo", "lat": 13, "lng": 80, "radius_km": 500}).status_code == 400
    assert APIClient().get("/api/pharmacies/find/", {"q": "dolo"}).status_code == 401


def test_at_most_fifty_pharmacies(world):
    for n in range(55):
        p = shop(f"Chain {n:02d} Pharmacy", 13.09, 80.21)
        med(p, "Dolo", "Paracetamol")
    documents.rebuild_all(refresh=True)
    r = world["c"].get("/api/pharmacies/find/", {"q": "dolo", "lat": HERE[0], "lng": HERE[1]}).json()
    assert len(r["results"]) == 50


def test_works_without_elasticsearch(world, monkeypatch):
    def down(q):
        raise ESConnectionError("down")

    monkeypatch.setattr(finder, "_es_ids", down)
    r = world["c"].get("/api/pharmacies/find/", {"q": "paracetamol", "lat": HERE[0], "lng": HERE[1], "radius_km": 30}).json()
    assert r["degraded"] is True and names(r) == ["Near Pharmacy", "Far Pharmacy"]


def test_a_pharmacy_sets_its_own_pin(db):
    p = shop("Pinless Pharmacy")
    user = User.objects.create_user("pin@x.com", "pw", role="pharmacy")
    ProviderAccount.objects.create(user=user, provider=p)
    c = APIClient()
    c.force_authenticate(user)
    assert c.patch("/api/provider/profile/", {"latitude": 13.09}, format="json").status_code == 400  # both or neither
    r = c.patch("/api/provider/profile/", {"latitude": 13.09, "longitude": 80.215}, format="json").json()
    assert (r["latitude"], r["longitude"], r["location_verified"]) == (13.09, 80.215, True)  # its own pin is confirmed
    r = c.patch("/api/provider/profile/", {"latitude": None, "longitude": None}, format="json").json()
    assert (r["latitude"], r["location_verified"]) == (None, False)
