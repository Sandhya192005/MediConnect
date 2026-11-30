"""
Medicine finder for patients (owner request 2026-11-30, lab & pharmacy Step 9).

"Which pharmacy near me has Dolo 650 / paracetamol?"
- Elasticsearch finds the medicines whose brand or generic name matches, even with typos ("paracetmol",
  "dollo"), and generic ↔ brand (the generic name is indexed with each brand).
- PostgreSQL decides what is actually there: only CONNECTED pharmacies (unconnected ones are invisible to
  patients, like hospitals), only active medicines, only UNEXPIRED batches with units left. Elasticsearch never
  holds stock: it changes with every sale.
- Patients see "In stock", never the number of units.
- Near me: PostGIS, a validated point and a radius of at most 50 km, closest first, at most 50 pharmacies.
  Without a location the patient can filter by city (city browsing never needs their location).
- If Elasticsearch is down, a plain database search is used (`degraded: true`), as for hospitals.
"""

import logging

from django.contrib.gis.db.models.functions import Distance
from django.contrib.gis.geos import Point
from django.contrib.gis.measure import D
from django.db.models import Q
from django.utils import timezone
from elasticsearch import ApiError, ConnectionError as ESConnectionError, TransportError

from apps.providers.models import Provider

from .models import Medicine

log = logging.getLogger(__name__)
MAX_PHARMACIES = 50
MAX_MATCHES = 1000


def _es_ids(q: str) -> list[int]:
    from apps.search.indexes import es, index_name

    res = es().search(
        index=index_name("medicines"), size=MAX_MATCHES, source=["id"],
        query={"bool": {
            "should": [
                # whole words, with typos ("paracetmol", "dollo")
                {"multi_match": {"query": q, "fields": ["brand_name^3", "generic_name^2", "manufacturer"], "fuzziness": "AUTO"}},
                # while typing ("parac", "dol")
                {"multi_match": {"query": q, "type": "bool_prefix",
                                 "fields": ["brand_name", "brand_name._2gram", "brand_name._3gram",
                                            "generic_name.suggest", "generic_name.suggest._2gram"]}},
            ],
            "minimum_should_match": 1,
            "filter": [{"term": {"active": True}}],
        }},
    )
    return [h["_source"]["id"] for h in res["hits"]["hits"]]


def _db_ids(q: str) -> list[int]:
    """Without Elasticsearch: every word must appear in the brand, generic name or maker."""
    qs = Medicine.objects.filter(is_active=True)
    for word in q.split():
        qs = qs.filter(Q(brand_name__icontains=word) | Q(generic_name__icontains=word) | Q(manufacturer__icontains=word))
    return list(qs.values_list("id", flat=True)[:MAX_MATCHES])


def find(q: str, *, lat: float | None = None, lng: float | None = None, radius_km: float = 10,
         city: str | None = None) -> dict:
    degraded = False
    try:
        ids = _es_ids(q)
    except (ESConnectionError, TransportError, ApiError) as e:
        log.warning("Medicine search falling back to the database: %s", e)
        ids, degraded = _db_ids(q), True

    today = timezone.localdate()
    in_stock = (Medicine.objects.filter(id__in=ids, is_active=True, pharmacy__kind=Provider.Kind.PHARMACY,
                                        pharmacy__is_approved=True, batches__quantity__gt=0,
                                        batches__expiry_date__gte=today)
                .distinct())
    pharmacies = Provider.objects.filter(id__in=in_stock.values("pharmacy_id"))
    here = None
    if lat is not None and lng is not None:
        here = Point(lng, lat, srid=4326)
        pharmacies = (pharmacies.filter(location__distance_lte=(here, D(km=radius_km)))
                      .annotate(distance=Distance("location", here)).order_by("distance", "name"))
    else:
        if city:
            pharmacies = pharmacies.filter(city__iexact=city.strip())
        pharmacies = pharmacies.order_by("name")
    pharmacies = list(pharmacies[:MAX_PHARMACIES])

    by_shop: dict[int, list] = {}
    for m in in_stock.filter(pharmacy__in=pharmacies).order_by("brand_name", "strength"):
        by_shop.setdefault(m.pharmacy_id, []).append({
            "id": m.id, "name": str(m), "generic_name": m.generic_name, "form": m.get_form_display(),
            "prescription_required": m.prescription_required, "price": m.sale_price,
            "in_stock": True,  # never the number of units
        })
    results = []
    for p in pharmacies:
        loc = p.location
        results.append({
            "pharmacy": {
                "id": p.id, "name": p.name, "address": p.address, "city": p.city, "phone": p.phone,
                "latitude": loc.y if loc else None, "longitude": loc.x if loc else None,
                "location_verified": p.location_verified,
                "distance_km": round(p.distance.km, 1) if here is not None else None,
            },
            "medicines": by_shop.get(p.id, []),
        })
    return {"degraded": degraded, "results": results}
