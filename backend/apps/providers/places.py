"""
Every pharmacy and lab on the map (owner request 2026-12-04), the same way as the hospital directory
(scraper/directory.py): a patient's map search covers ~11 km squares; a square not refreshed in 24 h is
queued as one background job, never twice; the job downloads its pharmacies and labs from OpenStreetMap and
saves them as MapPlace. A signed-up pharmacy or lab is a Provider; same_place() tells when an OpenStreetMap
entry is that same business, so the patient's map shows it once.
"""

import re
from datetime import timedelta

from django.conf import settings
from django.contrib.gis.geos import Point
from django.db import transaction
from django.utils import timezone

from apps.scraper import overpass
from apps.scraper.directory import TILE, tiles_for

from .models import MapPlace, PlaceTile

STUCK_AFTER = timedelta(minutes=10)
RETRY_FAILED_AFTER = timedelta(minutes=10)
SAME_PLACE_METRES = 200
# Words every pharmacy or lab name shares: left out when telling two names apart.
GENERIC = {"the", "pharmacy", "pharmacies", "pharma", "medical", "medicals", "medicines", "chemist", "chemists",
           "druggist", "drug", "drugs", "store", "stores", "shop", "lab", "labs", "laboratory", "laboratories",
           "diagnostic", "diagnostics", "centre", "center", "clinic", "pvt", "ltd", "private", "limited", "and"}


def _needs_sync(tile: PlaceTile) -> bool:
    now = timezone.now()
    if tile.status in ("pending", "running"):
        return now - tile.updated_at > STUCK_AFTER  # a crashed job: allow a retry
    if tile.status == "done" and tile.synced_at:
        return now - tile.synced_at > timedelta(hours=settings.SCRAPER_FRESH_HOURS)
    if tile.status == "failed":
        return now - tile.updated_at > RETRY_FAILED_AFTER  # don't hammer Overpass while it's down
    return True  # new


def _set(tile_pk, **fields):
    return PlaceTile.objects.filter(pk=tile_pk).update(updated_at=timezone.now(), **fields)


def ensure_place_tiles(lat: float, lng: float, radius_km: float) -> bool:
    """Queue background downloads for stale squares. Returns True while any square is still loading."""
    from apps.scraper.tasks import sync_place_tile_task

    loading = False
    for key, south, west in tiles_for(lat, lng, radius_km):
        tile, _ = PlaceTile.objects.get_or_create(key=key, defaults={"south": south, "west": west})
        if _needs_sync(tile):
            # A conditional update is the lock: only the request that still sees the old state queues the job.
            claimed = PlaceTile.objects.filter(pk=tile.pk, status=tile.status, updated_at=tile.updated_at).update(
                status="pending", updated_at=timezone.now())
            if claimed:
                transaction.on_commit(lambda k=key: sync_place_tile_task.delay(k))
            loading = True
        elif tile.status in ("pending", "running"):
            loading = True
    return loading


def sync_place_tile(key: str) -> int:
    tile = PlaceTile.objects.get(key=key)
    _set(tile.pk, status="running")
    try:
        items = overpass.health_places_in_box(tile.south, tile.west, round(tile.south + TILE, 1), round(tile.west + TILE, 1))
    except Exception:
        _set(tile.pk, status="failed")
        raise
    upsert_places(items)
    _set(tile.pk, status="done", synced_at=timezone.now(), places_found=len(items))
    return len(items)


def upsert_places(items: list[dict]) -> int:
    """Create or refresh each OpenStreetMap entry by its id (its data is OpenStreetMap's, so it's updated in full)."""
    now = timezone.now()
    for it in items:
        fields = {k: it[k] for k in ("kind", "name", "address", "city", "state", "phone", "website", "opening_hours")}
        MapPlace.objects.update_or_create(
            osm_id=it["osm_id"],
            defaults={**fields, "location": Point(it["lng"], it["lat"], srid=4326), "last_seen_at": now})
    return len(items)


def name_words(name: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]+", (name or "").lower()) if w not in GENERIC}


def same_place(a_name: str, a_point, b_name: str, b_point) -> bool:
    """The same business: within SAME_PLACE_METRES and the same distinctive name words (one may have fewer)."""
    if a_point is None or b_point is None:
        return False
    a, b = name_words(a_name), name_words(b_name)
    if not a or not b or not (a <= b or b <= a):
        return False
    return a_point.distance(b_point) * 111_320 <= SAME_PLACE_METRES  # degrees → metres (good enough at this scale)
