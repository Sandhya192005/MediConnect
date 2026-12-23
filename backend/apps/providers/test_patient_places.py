"""Pharmacies and labs on the patient's map (owner request 2026-12-04, map phase B)."""

import pytest
from django.contrib.auth import get_user_model
from django.contrib.gis.geos import Point
from django.utils import timezone
from rest_framework.test import APIClient

from apps.scraper import geocode

from . import patient_places
from .models import MapPlace, Provider, ProviderAccount

User = get_user_model()
HERE = {"lat": 13.06, "lng": 80.25}


def client_for(user=None):
    c = APIClient()
    if user:
        c.force_authenticate(user)
    return c


def business(kind, name, lng, lat, approved, **extra):
    p = Provider.objects.create(kind=kind, name=name, city="Chennai", email=f"{name.split()[0].lower()}@b.com",
                                location=Point(lng, lat, srid=4326), is_approved=approved, phone="044 5555", **extra)
    u = User.objects.create_user(p.email, "pw", role=kind)
    ProviderAccount.objects.create(user=u, provider=p)
    return p


def osm(osm_id, kind, name, lng, lat, **extra):
    return MapPlace.objects.create(osm_id=osm_id, kind=kind, name=name, location=Point(lng, lat, srid=4326),
                                   last_seen_at=timezone.now(), **extra)


@pytest.fixture
def world(monkeypatch):
    monkeypatch.setattr(patient_places, "ensure_place_tiles", lambda lat, lng, r: False)  # no OpenStreetMap in tests
    lab = business("lab", "City Diagnostics", 80.251, 13.061, approved=True)
    shop = business("pharmacy", "Quiet Pharmacy", 80.252, 13.062, approved=False)
    business("pharmacy", "Far Pharmacy", 80.6, 13.4, approved=True)  # ~50 km away
    osm("node/1", "pharmacy", "Lake Medicals", 80.2505, 13.0605, phone="044 1111", opening_hours="24/7",
        website="https://lake.example")
    osm("node/2", "lab", "City Diagnostics Centre", 80.2511, 13.0611)  # the same lab as the signed-up one
    osm("node/3", "pharmacy", "Hill Pharmacy", 80.27, 13.07)
    patient = User.objects.create_user("p@x.com", "pw")
    return {"lab": lab, "shop": shop, "c": client_for(patient)}


@pytest.mark.django_db
def test_patients_see_every_pharmacy_and_lab_near_them(world):
    data = world["c"].get("/api/places/nearby/", {**HERE, "radius_km": 5}).json()
    names = [r["name"] for r in data["results"]]
    assert names == sorted(names, key=lambda n: next(r["distance_km"] for r in data["results"] if r["name"] == n))
    assert set(names) == {"City Diagnostics", "Quiet Pharmacy", "Lake Medicals", "Hill Pharmacy"}  # not the far one
    rows = {r["name"]: r for r in data["results"]}
    # Approved on MediConnect: orders online. Signed up but not approved: shown, call directly.
    assert (rows["City Diagnostics"]["source"], rows["City Diagnostics"]["can_order"]) == ("mediconnect", True)
    assert (rows["Quiet Pharmacy"]["approved"], rows["Quiet Pharmacy"]["can_order"]) == (False, False)
    # From OpenStreetMap: call or visit, its pin approximate, its phone, hours and website shown.
    lake = rows["Lake Medicals"]
    assert (lake["source"], lake["can_order"], lake["location_verified"]) == ("openstreetmap", False, False)
    assert (lake["phone"], lake["opening_hours"], lake["website"]) == ("044 1111", "24/7", "https://lake.example")
    # The OpenStreetMap copy of the signed-up lab is shown once, as the business; never a business's email.
    assert "City Diagnostics Centre" not in names and "@b.com" not in str(data)


@pytest.mark.django_db
def test_filters_city_search_and_checks(world, monkeypatch):
    c = world["c"]
    only_labs = c.get("/api/places/nearby/", {**HERE, "kind": "lab"}).json()["results"]
    assert [r["name"] for r in only_labs] == ["City Diagnostics"]
    assert [r["name"] for r in c.get("/api/places/nearby/", {**HERE, "q": "lake"}).json()["results"]] == ["Lake Medicals"]
    assert len(c.get("/api/places/nearby/", {**HERE, "limit": 2}).json()["results"]) == 2
    # Inputs are checked; results never more than 50; signed-in users only.
    for bad in ({"lat": 200, "lng": 80}, {**HERE, "radius_km": 500}, {**HERE, "limit": 51}, {**HERE, "kind": "hospital"}):
        assert c.get("/api/places/nearby/", bad).status_code == 400
    assert client_for().get("/api/places/nearby/", HERE).status_code == 401
    # By city, without the patient's location.
    monkeypatch.setattr(geocode, "find_place", lambda name: {"lat": 13.06, "lng": 80.25, "name": "Chennai"})
    data = c.get("/api/places/city/", {"name": "Chennai", "kind": "pharmacy"}).json()
    assert data["place"]["name"] == "Chennai" and {r["name"] for r in data["results"]} == {"Quiet Pharmacy", "Lake Medicals", "Hill Pharmacy"}
    monkeypatch.setattr(geocode, "find_place", lambda name: None)
    assert c.get("/api/places/city/", {"name": "Nowhere"}).status_code == 404


@pytest.mark.django_db
def test_a_signed_up_business_without_a_map_pin_is_found_by_name_or_city(world, monkeypatch):
    """Owner request 2026-12-04 ("I cannot see PQR Pharmacy"): no pin, but still found when searched."""
    c = world["c"]
    pqr = Provider.objects.create(kind="pharmacy", name="PQR Pharmacy", city="Chennai", email="pqr@b.com", phone="044 7777")
    near = c.get("/api/places/nearby/", {**HERE, "radius_km": 5}).json()["results"]
    assert "PQR Pharmacy" not in [r["name"] for r in near]  # Near me alone can't measure it
    row = next(r for r in c.get("/api/places/nearby/", {**HERE, "q": "pqr"}).json()["results"] if r["name"] == "PQR Pharmacy")
    assert (row["latitude"], row["distance_km"], row["can_order"], row["phone"]) == (None, None, False, "044 7777")
    monkeypatch.setattr(geocode, "find_place", lambda name: {"lat": 13.06, "lng": 80.25, "name": "Chennai"})
    by_city = c.get("/api/places/city/", {"name": "Chennai"}).json()["results"]
    assert by_city[-1]["name"] == "PQR Pharmacy" and by_city[-1]["distance_km"] is None  # after the measured ones
    assert "pqr@b.com" not in str(by_city)
    # Never cut off by the 50 nearest map places.
    assert c.get("/api/places/city/", {"name": "Chennai", "limit": 1}).json()["results"][-1]["name"] == "PQR Pharmacy"
    pqr.is_approved = True
    pqr.save()
    assert next(r for r in c.get("/api/places/nearby/", {**HERE, "q": "pqr"}).json()["results"])["can_order"] is True


@pytest.mark.django_db
def test_search_by_name_alone_needs_no_location(world):
    """Owner report 2026-12-04: typing "PQR" with no Near me or city showed nothing."""
    c = world["c"]
    Provider.objects.create(kind="pharmacy", name="PQR Pharmacy", city="Chennai", email="pqr@b.com", phone="044 7777")
    rows = c.get("/api/places/search/", {"q": "pqr"}).json()["results"]
    assert [(r["name"], r["distance_km"], r["latitude"]) for r in rows] == [("PQR Pharmacy", None, None)]
    # Pinned businesses and OpenStreetMap places too, the business first; its OpenStreetMap twin shown once.
    names = [r["name"] for r in c.get("/api/places/search/", {"q": "city"}).json()["results"]]
    assert names == ["City Diagnostics"]
    assert [r["name"] for r in c.get("/api/places/search/", {"q": "medicals"}).json()["results"]] == ["Lake Medicals"]
    assert [r["name"] for r in c.get("/api/places/search/", {"q": "pharmacy", "kind": "pharmacy"}).json()["results"]] == [
        "Far Pharmacy", "PQR Pharmacy", "Quiet Pharmacy", "Hill Pharmacy"]
    assert c.get("/api/places/search/", {"q": "p"}).status_code == 400  # two letters at least
    assert "pqr@b.com" not in str(rows)


@pytest.mark.django_db
def test_a_place_page_like_a_hospitals(world):
    """Owner request 2026-12-04: a page for each pharmacy and lab; online options only when approved (rule A)."""
    from datetime import timedelta

    from apps.labs.models import LabTest
    from apps.pharmacy.models import Medicine, StockBatch

    c = world["c"]
    LabTest.objects.create(lab=world["lab"], name="CBC", price=400)
    LabTest.objects.create(lab=world["lab"], name="Old test", price=1, is_active=False)
    lab = c.get(f"/api/places/item/mc-{world['lab'].id}/").json()
    assert (lab["name"], lab["can_order"], [t["name"] for t in lab["tests"]]) == ("City Diagnostics", True, ["CBC"])
    # Patients book on this page (2026-12-23): the lab's id and its collection hours, never its email.
    assert lab["lab_id"] == world["lab"].id and lab["collection_hours"] == [] and lab["home_collection"] is False
    assert "connected_since" in lab and "email" not in lab
    # A pharmacy, approved or not: patients never see its stock (owner decision 2026-12-08).
    shop = world["shop"]
    m = Medicine.objects.create(pharmacy=shop, brand_name="Dolo", strength="650 mg", sale_price="2.00")
    StockBatch.objects.create(medicine=m, batch_no="B", expiry_date=timezone.localdate() + timedelta(days=90), quantity=7,
                              received_quantity=7, received_on=timezone.localdate())
    for approved in (False, True):
        shop.is_approved = approved
        shop.save()
        page = c.get(f"/api/places/item/mc-{shop.id}/").json()
        assert page["can_order"] is approved and "medicines" not in page and "Dolo" not in str(page)
    # From OpenStreetMap: its own details; no business email anywhere; unknown keys are 404.
    lake = MapPlace.objects.get(name="Lake Medicals")
    page = c.get(f"/api/places/item/osm-{lake.id}/").json()
    assert (page["source"], page["website"], page["can_order"]) == ("openstreetmap", "https://lake.example", False)
    assert "@b.com" not in str(c.get(f"/api/places/item/mc-{shop.id}/").json())
    for bad in ("mc-999999", "osm-999999", "x-1", "mc-abc"):
        assert c.get(f"/api/places/item/{bad}/").status_code == 404



@pytest.mark.django_db
def test_a_signed_up_business_shows_its_logo(world):
    from io import BytesIO

    from django.core.files.uploadedfile import SimpleUploadedFile
    from PIL import Image

    from apps.accounts.photos import save_photo

    raw = BytesIO()
    Image.new("RGB", (50, 50), (0, 90, 160)).save(raw, "PNG")
    save_photo(world["lab"].accounts.get().user, SimpleUploadedFile("logo.png", raw.getvalue()))
    rows = {r["name"]: r for r in world["c"].get("/api/places/nearby/", {**HERE, "radius_km": 5}).json()["results"]}
    assert rows["City Diagnostics"]["logo_url"].startswith("/api/photos/")
    assert rows["Quiet Pharmacy"]["logo_url"] is None and rows["Lake Medicals"]["logo_url"] is None  # no logo / map place
