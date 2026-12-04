"""Every pharmacy and lab from OpenStreetMap (owner request 2026-12-04, map phase A). OpenStreetMap is faked."""

from datetime import timedelta

import pytest
from django.contrib.gis.geos import Point
from django.utils import timezone

from apps.scraper import overpass

from . import places
from .models import MapPlace, PlaceTile

ITEMS = [
    {"osm_id": "node/1", "kind": "pharmacy", "name": "Apollo Pharmacy", "lat": 13.061, "lng": 80.251, "website": "",
     "phone": "044 1111", "address": "Anna Salai", "city": "Chennai", "state": "", "opening_hours": "24/7"},
    {"osm_id": "way/2", "kind": "lab", "name": "City Diagnostics", "lat": 13.062, "lng": 80.252,
     "website": "https://citydiag.example", "phone": "", "address": "", "city": "Chennai", "state": "", "opening_hours": ""},
]


@pytest.fixture
def fake_overpass(monkeypatch):
    calls = []

    def fake(s, w, n, e):
        calls.append((s, w, n, e))
        return [dict(i) for i in ITEMS]

    monkeypatch.setattr(overpass, "health_places_in_box", fake)
    return calls


class FakeResponse:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


def test_the_overpass_answer_becomes_pharmacies_and_labs(monkeypatch):
    sent = {}

    def post(url, data, timeout, headers):
        sent["query"] = data["data"]
        return FakeResponse({"elements": [
            {"type": "node", "id": 1, "lat": 13.0, "lon": 80.2,
             "tags": {"amenity": "pharmacy", "name": "Lake Medicals", "opening_hours": "Mo-Sa 08:00-22:00",
                      "contact:phone": "044 2000, 044 3000", "website": "lakemedicals.example"}},
            {"type": "way", "id": 2, "center": {"lat": 13.1, "lon": 80.3},
             "tags": {"healthcare": "laboratory", "name": "Quick Labs", "addr:street": "Main Road", "addr:housenumber": "5"}},
            {"type": "node", "id": 3, "lat": 13.0, "lon": 80.2, "tags": {"amenity": "pharmacy"}},  # no name: skipped
            {"type": "node", "id": 1, "lat": 13.0, "lon": 80.2, "tags": {"amenity": "pharmacy", "name": "Lake Medicals"}},  # twice
        ]})

    monkeypatch.setattr(overpass.httpx, "post", post)
    got = overpass.health_places_in_box(13.0, 80.2, 13.1, 80.3)
    assert '"amenity"="pharmacy"' in sent["query"] and '"healthcare"="laboratory"' in sent["query"]
    assert [(g["osm_id"], g["kind"], g["name"]) for g in got] == [("node/1", "pharmacy", "Lake Medicals"), ("way/2", "lab", "Quick Labs")]
    assert got[0]["phone"] == "044 2000" and got[0]["website"] == "https://lakemedicals.example"
    assert got[0]["opening_hours"] == "Mo-Sa 08:00-22:00" and got[1]["address"] == "5 Main Road"


@pytest.mark.django_db
def test_a_square_is_downloaded_once_and_its_places_saved(django_capture_on_commit_callbacks, fake_overpass):
    with django_capture_on_commit_callbacks(execute=True):
        assert places.ensure_place_tiles(13.06, 80.25, 3) is True  # queued (Celery runs eagerly in tests)
    n = len(fake_overpass)
    assert n >= 1 and PlaceTile.objects.filter(status="done").count() == n
    assert {p.osm_id: p.kind for p in MapPlace.objects.all()} == {"node/1": "pharmacy", "way/2": "lab"}
    # Fresh squares aren't downloaded again; the places are refreshed, never doubled.
    with django_capture_on_commit_callbacks(execute=True):
        assert places.ensure_place_tiles(13.06, 80.25, 3) is False
    assert len(fake_overpass) == n and MapPlace.objects.count() == 2
    # After 24 hours a square is refreshed, and changed OpenStreetMap data replaces the old copy.
    PlaceTile.objects.update(synced_at=timezone.now() - timedelta(hours=25))
    ITEMS[0]["phone"] = "044 9999"
    try:
        with django_capture_on_commit_callbacks(execute=True):
            places.ensure_place_tiles(13.06, 80.25, 3)
    finally:
        ITEMS[0]["phone"] = "044 1111"
    assert len(fake_overpass) == 2 * n and MapPlace.objects.get(osm_id="node/1").phone == "044 9999"


@pytest.mark.django_db
def test_a_failed_square_waits_before_trying_again(monkeypatch):
    def down(*a):
        raise RuntimeError("Overpass is busy")

    monkeypatch.setattr(overpass, "health_places_in_box", down)
    tile = PlaceTile.objects.create(key="130_802", south=13.0, west=80.2)
    with pytest.raises(RuntimeError):
        places.sync_place_tile("130_802")
    tile.refresh_from_db()
    assert tile.status == "failed" and places._needs_sync(tile) is False
    PlaceTile.objects.filter(pk=tile.pk).update(updated_at=timezone.now() - timedelta(minutes=11))
    tile.refresh_from_db()
    assert places._needs_sync(tile) is True


def test_same_place_needs_the_same_name_and_a_short_distance():
    here, near, far = Point(80.25, 13.06, srid=4326), Point(80.2505, 13.0605, srid=4326), Point(80.27, 13.06, srid=4326)
    assert places.same_place("Lake Medicals", here, "Lake Pharmacy", near)  # the generic words don't count
    assert places.same_place("City Diagnostics", here, "City Diagnostics Pvt Ltd", near)
    assert not places.same_place("Lake Medicals", here, "Lake Medicals", far)  # ~2 km apart
    assert not places.same_place("Lake Medicals", here, "Hill Medicals", near)
    assert not places.same_place("Pharmacy", here, "Medicals", near)  # nothing distinctive to compare
    assert not places.same_place("Lake Medicals", here, "Lake Medicals", None)
