"""Reading a pharmacy's or lab's own website (owner request 2026-12-04, map phase C). The browser is faked."""

from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.contrib.gis.geos import Point
from django.utils import timezone
from rest_framework.test import APIClient

from apps.scraper import browser

from . import patient_places, place_sites
from .models import MapPlace, PlaceWebsite

User = get_user_model()

LAB_PAGES = [
    {"url": "https://lab.example/", "title": "City Labs", "links": [],
     "text": "City Labs\nNABL accredited. Home sample collection available.\nDownload your reports online."},
    {"url": "https://lab.example/tests", "title": "Tests", "links": [],
     "text": "Complete Blood Count (CBC) – ₹350\nFasting Blood Sugar – Rs. 120\nThyroid Profile (T3, T4, TSH) – ₹ 1,050\n"
             "Free parking for all visitors – ₹0\nComplete Blood Count (CBC) – ₹350"},
    {"url": "https://lab.example/contact", "title": "Contact", "links": [],
     "text": "Phone: 044 4000 1234\nTimings: Mon-Sat 7:00 am - 8:00 pm\nAddress: 12 Test Street, Mock Nagar, Chennai\n"
             "Since 12-05-2010"},
]
SHOP_PAGES = [{"url": "https://shop.example/", "title": "Care Pharmacy", "links": [],
               "text": "Open 24 x 7. Free home delivery.\nUpload your prescription to order online.\nCall us: +91 98400 12345\n"
                       "Paracetamol 650 mg strip – ₹30"}]


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def place(kind, name, website="https://lab.example/"):
    return MapPlace.objects.create(osm_id=f"node/{name}", kind=kind, name=name, website=website,
                                   location=Point(80.25, 13.06, srid=4326), last_seen_at=timezone.now())


@pytest.fixture(autouse=True)
def fake_dns(monkeypatch):
    """Made-up .example names resolve to a public test address; an IP address stays itself (the real check runs)."""
    import ipaddress
    import socket

    def resolve(host, port):
        try:
            ip = str(ipaddress.ip_address(host))
        except ValueError:
            ip = "93.184.216.34"
        return [(None, None, None, None, (ip, 0))]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)


@pytest.fixture
def fake_browser(monkeypatch):
    calls = []

    def fetch(url, max_pages=None, useful=None, use_sitemap=True):
        calls.append({"url": url, "max_pages": max_pages, "sitemap": use_sitemap, "follows_tests": bool(useful.search("tests"))})
        return LAB_PAGES if "lab" in url else SHOP_PAGES

    monkeypatch.setattr(browser, "fetch_pages", fetch)
    return calls


def test_the_rules_read_a_labs_and_a_pharmacys_pages():
    lab = place_sites.read_text(LAB_PAGES, "lab")
    assert lab["phones"] == ["044 4000 1234"]  # not the date
    assert lab["hours"] == "Timings: Mon-Sat 7:00 am - 8:00 pm"
    assert lab["address"] == "12 Test Street, Mock Nagar, Chennai"
    assert lab["services"] == ["Home sample collection", "Online reports", "NABL accredited"]
    assert lab["tests"] == [{"name": "Complete Blood Count (CBC)", "price": "350"}, {"name": "Fasting Blood Sugar", "price": "120"},
                            {"name": "Thyroid Profile (T3, T4, TSH)", "price": "1050"}]  # once each; never "Free parking"
    shop = place_sites.read_text(SHOP_PAGES, "pharmacy")
    assert shop["hours"] == "Open 24 hours" and shop["phones"] == ["+91 98400 12345"]
    assert shop["services"] == ["Home delivery", "Open 24 hours", "Online orders"]
    assert shop["tests"] == []  # a pharmacy's prices are medicines, never tests


@pytest.mark.django_db
def test_a_patient_asks_and_everyone_sees_the_details_with_their_source(fake_browser, monkeypatch, django_capture_on_commit_callbacks):
    monkeypatch.setattr(patient_places, "ensure_place_tiles", lambda lat, lng, r: False)
    lab = place("lab", "City Labs")
    me, other = User.objects.create_user("p@x.com", "pw"), User.objects.create_user("q@x.com", "pw")
    with django_capture_on_commit_callbacks(execute=True):
        r = client_for(me).post(f"/api/places/{lab.id}/read-website/")
    assert r.status_code == 200
    assert fake_browser == [{"url": "https://lab.example/", "max_pages": 4, "sitemap": False, "follows_tests": True}]
    rows = client_for(other).get("/api/places/nearby/", {"lat": 13.06, "lng": 80.25, "radius_km": 1}).json()["results"]
    site = rows[0]["site"]
    assert (site["status"], site["source_url"], site["hours"]) == ("done", "https://lab.example/", "Timings: Mon-Sat 7:00 am - 8:00 pm")
    assert site["read_at"] and len(site["tests"]) == 3 and rows[0]["can_order"] is False  # information only
    # Fresh for 24 hours: pressing again (anyone) doesn't read it again.
    with django_capture_on_commit_callbacks(execute=True):
        client_for(other).post(f"/api/places/{lab.id}/read-website/")
    assert len(fake_browser) == 1
    PlaceWebsite.objects.filter(place=lab).update(read_at=timezone.now() - timedelta(hours=25))
    with django_capture_on_commit_callbacks(execute=True):
        client_for(other).post(f"/api/places/{lab.id}/read-website/")
    assert len(fake_browser) == 2 and PlaceWebsite.objects.count() == 1


@pytest.mark.django_db
def test_robots_unsafe_addresses_limits_and_places_without_a_website(fake_browser, monkeypatch, django_capture_on_commit_callbacks):
    me = User.objects.create_user("p@x.com", "pw")
    c = client_for(me)
    assert c.post(f"/api/places/{place('pharmacy', 'No Site', website='').id}/read-website/").status_code == 400
    assert c.post("/api/places/999999/read-website/").status_code == 404
    # A private address is never visited.
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post(f"/api/places/{place('lab', 'Inside', website='http://10.0.0.5/').id}/read-website/")
    assert r.json()["status"] in ("pending", "blocked") and PlaceWebsite.objects.get(place__name="Inside").status == "blocked"
    assert fake_browser == []

    def blocked(*a, **k):
        raise browser.RobotsBlocked("no")

    monkeypatch.setattr(browser, "fetch_pages", blocked)
    with django_capture_on_commit_callbacks(execute=True):
        c.post(f"/api/places/{place('lab', 'Private Lab').id}/read-website/")
    row = PlaceWebsite.objects.get(place__name="Private Lab")
    assert row.status == "blocked" and "robots.txt" in row.message and row.read_at is None
    # 10 reads an hour per patient.
    PlaceWebsite.objects.filter(requested_by=me).update(requested_at=timezone.now())
    for i in range(8):
        PlaceWebsite.objects.create(place=place("lab", f"Lab {i}"), url="https://lab.example/", requested_by=me, status="done",
                                    read_at=timezone.now())
    assert c.post(f"/api/places/{place('lab', 'One More').id}/read-website/").status_code == 429
    assert client_for(User.objects.create_user("q@x.com", "pw")).post(
        f"/api/places/{MapPlace.objects.get(name='One More').id}/read-website/").status_code == 200
