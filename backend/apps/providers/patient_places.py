"""
Pharmacies and labs on the patient's map (owner request 2026-12-04, map phase B).

Every pharmacy and lab near the patient, or around a city: the ones signed up on MediConnect (approved or not)
and every one from OpenStreetMap (providers.places). Only a MediConnect-approved lab takes test bookings and
only an approved pharmacy shows medicine stock ("can_order"); every other one is "call or visit", like the
hospitals that aren't partners. An OpenStreetMap entry that is a signed-up business (same_place) shows once,
as the business. Never a business's email, staff or patients; results are capped, inputs validated.

  GET /api/places/nearby/?lat=&lng=&radius_km=&kind=pharmacy|lab&q=&limit=
  GET /api/places/city/?name=Chennai&radius_km=&kind=&q=&limit=
  POST /api/places/<place_id>/read-website/      "Read their website" (phase C, place_sites.py)
"""

from django.contrib.gis.db.models.functions import Distance
from django.contrib.gis.geos import Point
from django.contrib.gis.measure import D
from django.db.models import Q
from rest_framework import serializers
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import MapPlace, Provider
from .place_sites import request_read, site_data
from .places import ensure_place_tiles, same_place

KINDS = ("pharmacy", "lab")


class _Filters(serializers.Serializer):
    kind = serializers.ChoiceField(choices=KINDS, required=False)
    q = serializers.CharField(required=False, allow_blank=True, max_length=80)
    limit = serializers.IntegerField(min_value=1, max_value=50, default=50)


class NearbyPlacesQuery(_Filters):
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lng = serializers.FloatField(min_value=-180, max_value=180)
    radius_km = serializers.FloatField(min_value=0.5, max_value=20, default=5)


class CityPlacesQuery(_Filters):
    name = serializers.CharField(min_length=2, max_length=80)
    radius_km = serializers.FloatField(min_value=1, max_value=20, default=6)


def _km(d) -> float:
    return round(d.km, 2)


def places_near(lat: float, lng: float, p: dict, city: str = "") -> dict:
    here = Point(lng, lat, srid=4326)
    near = {"location__distance_lte": (here, D(km=p["radius_km"]))}
    kinds = [p["kind"]] if p.get("kind") else list(KINDS)
    q = (p.get("q") or "").strip()
    named = Q(name__icontains=q) if q else Q()
    loading = ensure_place_tiles(lat, lng, p["radius_km"])  # refresh stale map squares in the background

    businesses = list(Provider.objects.filter(named, kind__in=kinds, location__isnull=False, **near)
                      .annotate(d=Distance("location", here)).order_by("d")[:200])
    osm = list(MapPlace.objects.filter(named, kind__in=kinds, **near).select_related("site")
               .annotate(d=Distance("location", here)).order_by("d")[:400])

    rows = []
    for b in businesses:
        rows.append({
            "key": f"mc-{b.id}", "source": "mediconnect", "kind": b.kind, "name": b.name,
            "address": b.address, "city": b.city, "latitude": b.location.y, "longitude": b.location.x,
            "location_verified": b.location_verified, "distance_km": _km(b.d),
            "phone": b.phone, "website": "", "opening_hours": "",
            "approved": b.is_approved, "can_order": b.is_approved,
        })
    for m in osm:
        if any(b.kind == m.kind and same_place(b.name, b.location, m.name, m.location) for b in businesses):
            continue  # the same shop, signed up on MediConnect: shown once, as the business
        rows.append({
            "key": f"osm-{m.id}", "place_id": m.id, "source": "openstreetmap", "kind": m.kind, "name": m.name,
            "address": m.address, "city": m.city, "latitude": m.location.y, "longitude": m.location.x,
            # A community map pin, not checked by MediConnect or the business (like hospitals from OpenStreetMap).
            "location_verified": False, "distance_km": _km(m.d),
            "phone": m.phone, "website": m.website, "opening_hours": m.opening_hours,
            "approved": False, "can_order": False,
            "site": site_data(getattr(m, "site", None)),  # what its own website says, once read (phase C)
        })
    # A signed-up business that hasn't placed its map pin can't be measured or drawn, but patients still find it
    # by its name, or by its city (owner request 2026-12-04: every pharmacy and lab visible when searched).
    rows.sort(key=lambda r: (r["distance_km"], r["name"]))
    rows = rows[: p["limit"]]  # the map's 50; the unpinned ones below come on top, so they're never cut off
    unpinned = Q(name__icontains=q) if q else (Q(city__icontains=city.strip()) if city.strip() else None)
    if unpinned is not None:
        for b in Provider.objects.filter(unpinned, kind__in=kinds, location__isnull=True).order_by("name")[:20]:
            rows.append({
                "key": f"mc-{b.id}", "source": "mediconnect", "kind": b.kind, "name": b.name,
                "address": b.address, "city": b.city, "latitude": None, "longitude": None,
                "location_verified": False, "distance_km": None, "phone": b.phone, "website": "", "opening_hours": "",
                "approved": b.is_approved, "can_order": b.is_approved,
            })

    return {"center": {"lat": lat, "lng": lng}, "radius_km": p["radius_km"], "count": len(rows),
            "loading_more": loading, "results": rows}


class NearbyPlacesView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        s = NearbyPlacesQuery(data=request.query_params)
        s.is_valid(raise_exception=True)
        p = s.validated_data
        return Response(places_near(p["lat"], p["lng"], p))


class CityPlacesView(APIView):
    """Around a city's centre: no patient location needed."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        from apps.scraper.geocode import find_place

        s = CityPlacesQuery(data=request.query_params)
        s.is_valid(raise_exception=True)
        p = s.validated_data
        try:
            place = find_place(p["name"])
        except Exception:
            return Response({"detail": "Map search is busy. Please try again in a minute."}, status=503)
        if not place:
            return Response({"detail": f"We couldn't find a place called “{p['name']}”. Check the spelling."}, status=404)
        data = places_near(place["lat"], place["lng"], p, city=p["name"])
        data["place"] = place
        return Response(data)


class ReadWebsiteView(APIView):
    """POST: read a place's own website in the background (one at a time, fresh copies kept 24 h, 10 an hour)."""

    permission_classes = [IsAuthenticated]

    def post(self, request, place_id):
        from django.shortcuts import get_object_or_404

        site = request_read(request.user, get_object_or_404(MapPlace, pk=place_id))
        return Response(site_data(site))
