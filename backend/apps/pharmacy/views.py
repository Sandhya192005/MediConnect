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

    def perform_destroy(self, batch):
        from .models import SaleItemBatch

        if SaleItemBatch.objects.filter(batch=batch).exists():
            raise ValidationError({"detail": "This batch has been sold from, so it stays in the records. Set its units left to 0 instead."})
        batch.delete()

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
        return Response(pharmacy_dashboard(request.provider))


def pharmacy_dashboard(p) -> dict:
    """The pharmacy dashboard's numbers. The chatbot's pharmacy_summary uses this too, so both always agree."""
    from django.db.models import F

    today = timezone.localdate()
    meds = with_stock(p.medicines.filter(is_active=True))
    batches = StockBatch.objects.filter(medicine__pharmacy=p, quantity__gt=0)
    soon = batches.filter(expiry_date__gte=today, expiry_date__lte=today + timedelta(days=EXPIRING_DAYS))
    return {
        "medicines": meds.count(),
        "low_stock": meds.filter(stock__lte=F("reorder_level")).count(),
        "out_of_stock": meds.filter(stock=0).count(),
        "expiring_batches": soon.count(),
        "expiring_units": soon.aggregate(n=Sum("quantity"))["n"] or 0,
        "expired_units": batches.filter(expiry_date__lt=today).aggregate(n=Sum("quantity"))["n"] or 0,
        "no_place": p.medicines.filter(is_active=True, rack__isnull=True).count(),
        "racks": p.racks.count(),
        # Step 7: paid sales (cancelled ones don't count)
        "sales_today": _paid_sales(p, sold_at__date=today),
        "sales_month": _paid_sales(p, sold_at__date__gte=today.replace(day=1)),
    }


def _paid_sales(p, **when):
    from .models import Sale

    qs = Sale.objects.filter(pharmacy=p, status=Sale.Status.COMPLETED, **when)
    return {"count": qs.count(), "total": qs.aggregate(t=Sum("total"))["t"] or 0}


# ---------------- Counter sales (Step 7) ----------------

from django.db.models import Prefetch  # noqa: E402

from apps.accounts.models import PatientProfile  # noqa: E402
from apps.accounts.permissions import role_required  # noqa: E402

from . import sales  # noqa: E402
from .models import Sale, SaleItem  # noqa: E402

SALE_QS = Sale.objects.select_related("pharmacy", "patient__patient_profile", "prescription").prefetch_related(
    Prefetch("items", queryset=SaleItem.objects.prefetch_related("taken__batch")))


class SaleViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
      GET  /api/pharmacy/sales/?day=YYYY-MM-DD&q=&status=    the pharmacy's sales (+ totals of what's listed)
      POST /api/pharmacy/sales/ {items: [{medicine, quantity}], method, discount?, patient_id?, customer_name?,
                                 rx_note? (needed for prescription medicines), notes?}
      GET  /api/pharmacy/sales/<id>/      (the slip shape: printable)
      POST /api/pharmacy/sales/<id>/cancel/ {reason}   puts the units back into the same batches
    """

    permission_classes = [IsPharmacy]

    def get_queryset(self):
        qs = SALE_QS.filter(pharmacy=self.request.provider)
        p = self.request.query_params
        if day := p.get("day"):
            qs = qs.filter(sold_at__date=day)
        if st := p.get("status"):
            qs = qs.filter(status=st)
        if q := p.get("q", "").strip():
            qs = qs.filter(Q(number__icontains=q) | Q(customer_name__icontains=q) | Q(items__name__icontains=q)
                           | Q(patient__patient_profile__patient_id__iexact=q)).distinct()
        return qs

    def list(self, request):
        qs = self.get_queryset()
        paid = qs.filter(status=Sale.Status.COMPLETED)
        return Response({"count": qs.count(), "total": paid.aggregate(t=Sum("total"))["t"] or 0,
                         "sales": [sales.sale_data(s) for s in qs[:200]]})

    def retrieve(self, request, pk=None):
        return Response(sales.sale_data(self.get_object()))

    def create(self, request):
        data = dict(request.data)
        pid = str(request.data.get("patient_id") or "").strip().upper()
        if pid:
            profile = PatientProfile.objects.select_related("user").filter(patient_id=pid, user__is_active=True).first()
            if profile is None:
                raise ValidationError({"patient_id": "No patient with this ID."})
            data["_patient"] = profile.user
        if rx := request.data.get("prescription"):
            from apps.records.models import MedicalRecord

            # Only a prescription the patient keeps (what records_visible_to gives a pharmacy).
            found = MedicalRecord.objects.filter(pk=rx, record_type=MedicalRecord.Type.PRESCRIPTION,
                                                 hidden_for_patient=False).select_related("patient").first()
            if found is None:
                raise ValidationError({"prescription": "That prescription isn't available."})
            data["_prescription"] = found
        sale = sales.sell(request.provider, request.user, data)
        return Response(sales.sale_data(SALE_QS.get(pk=sale.pk)), status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        sale = sales.cancel(self.get_object(), request.data.get("reason"))
        return Response(sales.sale_data(SALE_QS.get(pk=sale.pk)))


class MyPharmacyBillsView(APIView):
    """GET /api/pharmacy/my-bills/ (patients): sales where they gave their patient ID, read-only."""

    permission_classes = [role_required("patient")]

    def get(self, request):
        qs = SALE_QS.filter(patient=request.user)
        if pk := request.query_params.get("id"):
            sale = qs.filter(pk=pk).first()
            if sale is None:
                from rest_framework.exceptions import NotFound

                raise NotFound()
            return Response(sales.sale_data(sale))
        return Response({"sales": [sales.sale_data(s) for s in qs[:200]]})


# ---------------- Prescription fill (Step 8) ----------------

from rest_framework.throttling import ScopedRateThrottle  # noqa: E402

from apps.records.models import RecordAccess  # noqa: E402
from apps.records.serializers import MedicalRecordSerializer  # noqa: E402
from apps.records.services import log_access, records_visible_to  # noqa: E402


class PatientPrescriptionsView(APIView):
    """
    GET /api/pharmacy/patients/<patient_id>/prescriptions/ — who it is (name, ID, age, gender) and the patient's
    prescriptions, each with what THIS pharmacy already sold against it. Limited access (owner decision): never the
    patient's other records or health details. Every lookup is in the patient's access history; throttled like
    doctors' lookups.
    """

    permission_classes = [IsPharmacy]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "record_lookup"

    def get(self, request, patient_id):
        profile = (PatientProfile.objects.select_related("user")
                   .filter(patient_id=str(patient_id).strip().upper(), user__role="patient", user__is_active=True).first())
        if profile is None:
            from rest_framework.exceptions import NotFound

            raise NotFound("No patient with this ID.")
        patient, shop = profile.user, request.provider
        log_access(viewer=request.user, patient=patient, hospital=None, action=RecordAccess.Action.VIEW_LIST, place=shop.name)
        records = records_visible_to(request.user, patient).select_related("uploaded_by_hospital", "uploaded_by_provider") \
            .order_by("-record_date", "-created_at")
        filled = {}
        for s in SALE_QS.filter(pharmacy=shop, prescription__in=records):
            filled.setdefault(s.prescription_id, []).append(
                {"id": s.id, "number": s.number, "sold_at": s.sold_at, "status": s.status, "total": s.total,
                 "items": [f"{i.name} ×{i.quantity}" for i in s.items.all()]})
        return Response({
            "patient": {"patient_id": profile.patient_id, "name": patient.get_full_name() or patient.email,
                        "age": profile.age, "gender": profile.get_gender_display() if profile.gender else ""},
            "prescriptions": [{**MedicalRecordSerializer(r).data, "filled": filled.get(r.id, [])} for r in records],
        })


# ---------------- Medicine finder for patients (Step 9) ----------------

from rest_framework import serializers as drf_serializers  # noqa: E402
from rest_framework.permissions import IsAuthenticated  # noqa: E402

from . import finder  # noqa: E402


class FinderQuery(drf_serializers.Serializer):
    q = drf_serializers.CharField(min_length=2, max_length=80)
    lat = drf_serializers.FloatField(min_value=-90, max_value=90, required=False)
    lng = drf_serializers.FloatField(min_value=-180, max_value=180, required=False)
    radius_km = drf_serializers.FloatField(min_value=0.5, max_value=50, default=10)
    city = drf_serializers.CharField(max_length=80, required=False, allow_blank=True)

    def validate(self, attrs):
        if ("lat" in attrs) != ("lng" in attrs):
            raise drf_serializers.ValidationError({"lat": "Send both lat and lng, or neither."})
        return attrs


class MedicineFinderView(APIView):
    """GET /api/pharmacies/find/?q=&lat=&lng=&radius_km=&city= — connected pharmacies that have it in stock."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        p = FinderQuery(data=request.query_params)
        p.is_valid(raise_exception=True)
        d = p.validated_data
        return Response(finder.find(d["q"].strip(), lat=d.get("lat"), lng=d.get("lng"), radius_km=d["radius_km"],
                                    city=d.get("city") or None))
