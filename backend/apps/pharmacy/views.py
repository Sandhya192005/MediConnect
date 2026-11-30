"""
Pharmacy medicines, shelves and stock (owner request 2026-11-30, lab & pharmacy Step 6). Pharmacy accounts only,
everything limited to request.provider.

  CRUD /api/pharmacy/racks/                    racks (DELETE refused while medicines sit on it)
  GET  /api/pharmacy/racks/<id>/grid/          the rack box by box, with what is in each box
  CRUD /api/pharmacy/medicines/?q=&rack=&show=low|expiring|expired|no_place|off
  GET/POST /api/pharmacy/medicines/<id>/batches/   stock batches / receive a new batch
  PATCH/DELETE /api/pharmacy/batches/<id>/     correct or remove a batch (a mistake)
  GET  /api/pharmacy/find/?q=                  "where is it?": matching medicines with their place and stock
  GET  /api/pharmacy/dashboard/                counts for the dashboard
"""

from datetime import timedelta

from django.db.models import Count, IntegerField, Min, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsPharmacy

from .models import Medicine, Rack, StockBatch
from .serializers import BatchSerializer, MedicineSerializer, RackSerializer

EXPIRING_DAYS = 30


def with_stock(qs):
    """Adds stock (unexpired units), expired_stock and next_expiry (earliest unexpired batch with units left)."""
    today = timezone.localdate()
    live = Q(batches__expiry_date__gte=today, batches__quantity__gt=0)
    return qs.annotate(
        stock=Coalesce(Sum("batches__quantity", filter=live), Value(0), output_field=IntegerField()),
        expired_stock=Coalesce(Sum("batches__quantity", filter=Q(batches__expiry_date__lt=today)), Value(0),
                               output_field=IntegerField()),
        next_expiry=Min("batches__expiry_date", filter=live),
    )


def search(qs, q: str):
    for word in q.split():
        qs = qs.filter(Q(brand_name__icontains=word) | Q(generic_name__icontains=word) | Q(manufacturer__icontains=word))
    return qs


class RackViewSet(viewsets.ModelViewSet):
    serializer_class = RackSerializer
    permission_classes = [IsPharmacy]

    def get_queryset(self):
        return self.request.provider.racks.annotate(medicine_count=Count("medicines"))

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "pharmacy": self.request.provider}

    def perform_create(self, serializer):
        serializer.save(pharmacy=self.request.provider)

    def destroy(self, request, pk=None):
        rack = self.get_object()
        if rack.medicines.exists():
            raise ValidationError({"detail": f"Move the {rack.medicines.count()} medicines on rack {rack.name} first."})
        rack.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True)
    def grid(self, request, pk=None):
        rack = self.get_object()
        meds = with_stock(rack.medicines.all())
        cells: dict[tuple, list] = {}
        for m in meds:
            cells.setdefault((m.shelf_row, m.shelf_column), []).append(
                {"id": m.id, "name": str(m), "generic_name": m.generic_name, "stock": m.stock,
                 "low": m.is_active and m.stock <= m.reorder_level, "active": m.is_active})
        return Response({
            "rack": RackSerializer(rack).data,
            "cells": [{"row": r, "column": c, "medicines": cells.get((r, c), [])}
                      for r in range(1, rack.rows + 1) for c in range(1, rack.columns + 1)],
        })


class MedicineViewSet(viewsets.ModelViewSet):
    serializer_class = MedicineSerializer
    permission_classes = [IsPharmacy]

    def get_queryset(self):
        qs = with_stock(self.request.provider.medicines.select_related("rack"))
        p = self.request.query_params
        if q := p.get("q", "").strip():
            qs = search(qs, q)
        if rack := p.get("rack"):
            qs = qs.filter(rack_id=rack)
        show = p.get("show")
        today = timezone.localdate()
        if show == "low":
            from django.db.models import F

            qs = qs.filter(is_active=True, stock__lte=F("reorder_level"))
        elif show == "expiring":
            qs = qs.filter(batches__quantity__gt=0, batches__expiry_date__gte=today,
                           batches__expiry_date__lte=today + timedelta(days=EXPIRING_DAYS)).distinct()
        elif show == "expired":
            qs = qs.filter(expired_stock__gt=0)
        elif show == "no_place":
            qs = qs.filter(rack__isnull=True)
        elif show == "off":
            qs = qs.filter(is_active=False)
        return qs

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "pharmacy": self.request.provider}

    def _out(self, med, code=200):
        return Response(MedicineSerializer(with_stock(Medicine.objects.filter(pk=med.pk)).select_related("rack").get()).data,
                        status=code)

    def create(self, request):
        s = self.get_serializer(data=request.data)
        s.is_valid(raise_exception=True)
        return self._out(s.save(pharmacy=request.provider), 201)

    def update(self, request, pk=None, partial=False):
        s = self.get_serializer(self.get_object(), data=request.data, partial=partial)
        s.is_valid(raise_exception=True)
        return self._out(s.save())

    def partial_update(self, request, pk=None):
        return self.update(request, pk, partial=True)

    def destroy(self, request, pk=None):
        med = self.get_object()
        if med.batches.filter(quantity__gt=0).exists():
            raise ValidationError({"detail": "It still has stock. Switch it off instead (Not stocked any more)."})
        med.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["get", "post"])
    def batches(self, request, pk=None):
        med = self.get_object()
        if request.method == "POST":
            s = BatchSerializer(data=request.data, context={"medicine": med})
            s.is_valid(raise_exception=True)
            s.save(medicine=med)
            return Response(BatchSerializer(med.batches.all(), many=True).data, status=201)
        return Response(BatchSerializer(med.batches.all(), many=True).data)


class BatchViewSet(mixins.UpdateModelMixin, mixins.DestroyModelMixin, viewsets.GenericViewSet):
    """Correct a batch (wrong count, typo in the batch number or date) or remove one entered by mistake."""

    serializer_class = BatchSerializer
    permission_classes = [IsPharmacy]

    def get_queryset(self):
        return StockBatch.objects.filter(medicine__pharmacy=self.request.provider).select_related("medicine")

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        if "pk" in self.kwargs:
            batch = self.get_queryset().filter(pk=self.kwargs["pk"]).first()
            if batch:
                ctx["medicine"] = batch.medicine
        return ctx


class FindView(APIView):
    """Where is it? Matching medicines (brand, generic or maker) with their place on the shelves and stock."""

    permission_classes = [IsPharmacy]

    def get(self, request):
        q = request.query_params.get("q", "").strip()
        if len(q) < 2:
            return Response([])
        meds = search(with_stock(request.provider.medicines.select_related("rack")), q).order_by("-is_active", "brand_name")[:20]
        return Response([{"id": m.id, "name": str(m), "generic_name": m.generic_name, "form": m.get_form_display(),
                          "place": m.place, "rack": m.rack_id, "row": m.shelf_row, "column": m.shelf_column,
                          "stock": m.stock, "unit": m.unit, "active": m.is_active,
                          "prescription_required": m.prescription_required} for m in meds])


class PharmacyDashboardView(APIView):
    permission_classes = [IsPharmacy]

    def get(self, request):
        from django.db.models import F

        p = request.provider
        today = timezone.localdate()
        meds = with_stock(p.medicines.filter(is_active=True))
        batches = StockBatch.objects.filter(medicine__pharmacy=p, quantity__gt=0)
        soon = batches.filter(expiry_date__gte=today, expiry_date__lte=today + timedelta(days=EXPIRING_DAYS))
        return Response({
            "medicines": meds.count(),
            "low_stock": meds.filter(stock__lte=F("reorder_level")).count(),
            "out_of_stock": meds.filter(stock=0).count(),
            "expiring_batches": soon.count(),
            "expiring_units": soon.aggregate(n=Sum("quantity"))["n"] or 0,
            "expired_units": batches.filter(expiry_date__lt=today).aggregate(n=Sum("quantity"))["n"] or 0,
            "no_place": p.medicines.filter(is_active=True, rack__isnull=True).count(),
            "racks": p.racks.count(),
        })
