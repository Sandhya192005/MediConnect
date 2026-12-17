"""The platform admin's side of lab and pharmacy connections (same rules as hospitals/connections.py)."""

from django.db import transaction
from django.db.models import Count, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from apps.accounts.permissions import IsPlatformAdmin
from apps.verification.services import documents_data

from .models import Provider, ProviderConnectionRequest
from .serializers import ProviderConnectionRequestSerializer
from .views import area_for, notify


def _accounts(provider):
    from django.contrib.auth import get_user_model

    return get_user_model().objects.filter(provider_account__provider=provider, is_active=True)


class ProviderConnectionRequestViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    serializer_class = ProviderConnectionRequestSerializer
    permission_classes = [IsPlatformAdmin]

    def get_queryset(self):
        qs = ProviderConnectionRequest.objects.select_related("provider__hospital", "requested_by")
        params = self.request.query_params
        if status := params.get("status"):
            qs = qs.filter(status=status)
        if kind := params.get("kind"):
            qs = qs.filter(provider__kind=kind)
        return qs

    def _decide(self, request, pk, approve: bool, changes: bool = False):
        from apps.verification.services import require_documents

        with transaction.atomic():
            req = get_object_or_404(ProviderConnectionRequest.objects.select_for_update().select_related("provider"), pk=pk)
            if req.status != ProviderConnectionRequest.Status.PENDING:
                raise ValidationError({"detail": f"This request is already {req.get_status_display().lower()}."})
            note = str(request.data.get("note", "")).strip()[:500]
            if not approve and not note:
                raise ValidationError({"note": "Tell them what to fix." if changes else "Tell them why, so they can fix it and ask again."})
            if approve:
                require_documents(req.provider)  # never approved without its licence and registrations (2026-12-04)
            req.status = (ProviderConnectionRequest.Status.APPROVED if approve
                          else ProviderConnectionRequest.Status.CHANGES if changes else ProviderConnectionRequest.Status.DECLINED)
            req.admin_note, req.decided_by, req.decided_at = note, request.user, timezone.now()
            req.save()
            if approve:
                req.provider.is_approved = True
                req.provider.save()

        p = req.provider
        word = p.get_kind_display().lower()
        title = (f"Your {word} is connected" if approve
                 else "MediConnect asked for changes" if changes else "Connection request declined")
        msg = (f"{p.name} is now on MediConnect." if approve
               else f"Please fix your documents and send the request again: {note}" if changes
               else f"MediConnect declined the request for {p.name}: {note}")
        notify(_accounts(p), f"provider_{req.status}", title, msg, area_for(p.kind))
        return Response(ProviderConnectionRequestSerializer(req).data)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        return self._decide(request, pk, approve=True)

    @action(detail=True, methods=["post"])
    def decline(self, request, pk=None):
        return self._decide(request, pk, approve=False)

    @action(detail=True, methods=["post"], url_path="ask-changes")
    def ask_changes(self, request, pk=None):
        """The documents need fixing (2026-12-04): the request goes back to the business with the note."""
        return self._decide(request, pk, approve=False, changes=True)


class ConnectedProviderSerializer(serializers.ModelSerializer):
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    account_emails = serializers.SerializerMethodField()
    staff_count = serializers.IntegerField(read_only=True)
    hospital_name = serializers.CharField(source="hospital.name", read_only=True, default=None)

    class Meta:
        model = Provider
        fields = ["id", "kind", "kind_label", "name", "city", "address", "phone", "hospital_name", "approved_at",
                  "account_emails", "staff_count"]

    def get_account_emails(self, p):
        return [a.user.email for a in p.accounts.all()]


def provider_detail(p: Provider) -> dict:
    """
    One connected lab or pharmacy, as the platform admin sees it (owner request 2026-11-30, like hospitals): its
    details and exact map pin as it registered them, employees by role, and real counts of its work. Counts only:
    never salaries, employees' phone numbers, patients' details or individual sales.
    """
    from decimal import Decimal

    from django.db.models import Sum

    from .models import ProviderStaff

    today = timezone.localdate()
    month_start = today.replace(day=1)
    working = ProviderStaff.objects.filter(provider=p).active()
    labels = dict(ProviderStaff.Kind.choices)
    by_kind = {r["kind"]: r["n"] for r in working.order_by().values("kind").annotate(n=Count("id"))}
    loc = p.location
    data = {
        "id": p.id, "kind": p.kind, "kind_label": p.get_kind_display(), "name": p.name, "email": p.email,
        "phone": p.phone, "address": p.address, "city": p.city,
        "latitude": loc.y if loc else None, "longitude": loc.x if loc else None, "location_verified": p.location_verified,
        "hospital_name": p.hospital.name if p.hospital else None, "hospital_id": p.hospital_id,
        "connected": p.is_approved, "approved_at": p.approved_at,
        "account_emails": [a.user.email for a in p.accounts.select_related("user")],
        "employees": {"total": sum(by_kind.values()),
                      "by_role": [{"role": labels[k], "count": n} for k, n in sorted(by_kind.items())]},
        "history": [{"status": r.get_status_display(), "message": r.message, "note": r.admin_note,
                     "asked": r.created_at, "decided": r.decided_at}
                    for r in p.connection_requests.order_by("-created_at")[:5]],
        "documents": documents_data(p),  # checked before approving (owner request 2026-12-17)
        "request_status": p.connection_requests.order_by("-created_at").values_list("status", flat=True).first(),
    }
    if p.kind == Provider.Kind.LAB:
        from apps.labs.models import LabOrder

        orders = LabOrder.objects.filter(lab=p)
        data["work"] = {
            "tests_offered": p.lab_tests.filter(is_active=True).count(),
            "orders_to_do": orders.filter(status__in=["ordered", "sample_collected", "processing"]).count(),
            "orders_this_month": orders.filter(created_at__date__gte=month_start).exclude(status="cancelled").count(),
            "reports_this_month": orders.filter(report_ready_at__date__gte=month_start).count(),
            "home_collection": p.collection_hours.exists(),
            "patients_served": orders.exclude(status="cancelled").values("patient").distinct().count(),
        }
    else:
        from apps.pharmacy.models import Sale
        from apps.pharmacy.views import pharmacy_dashboard

        d = pharmacy_dashboard(p)
        month = Sale.objects.filter(pharmacy=p, status=Sale.Status.COMPLETED, sold_at__date__gte=month_start)
        data["work"] = {
            "medicines_stocked": d["medicines"], "low_stock": d["low_stock"], "out_of_stock": d["out_of_stock"],
            "expiring_in_30_days": d["expiring_batches"], "expired_units": d["expired_units"],
            "sales_this_month": month.count(),
            "sales_total_this_month": float(month.aggregate(t=Sum("total"))["t"] or Decimal("0")),
            "racks": d["racks"],
        }
    return data


class ConnectedProviderViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    serializer_class = ConnectedProviderSerializer
    permission_classes = [IsPlatformAdmin]

    def get_queryset(self):
        today = timezone.localdate()
        active = Q(staff__join_date__lte=today) & (Q(staff__left_on__isnull=True) | Q(staff__left_on__gt=today))
        qs = (Provider.objects.filter(is_approved=True).select_related("hospital")
              .annotate(staff_count=Count("staff", filter=active, distinct=True))
              .prefetch_related("accounts__user").order_by("name"))
        params = self.request.query_params
        if kind := params.get("kind"):
            qs = qs.filter(kind=kind)
        if q := params.get("q", "").strip():
            qs = qs.filter(Q(name__icontains=q) | Q(city__icontains=q))
        return qs

    def retrieve(self, request, pk=None):
        """GET /api/platform/connected-providers/<id>/ — one connected lab's or pharmacy's details and counts."""
        # Also a lab or pharmacy that has only asked to connect: the admin looks at it before approving (2026-12-17).
        p = get_object_or_404(Provider.objects.select_related("hospital").filter(
            Q(is_approved=True) | Q(connection_requests__isnull=False)).distinct(), pk=pk)
        return Response(provider_detail(p))

    @action(detail=True, methods=["post"])
    def disconnect(self, request, pk=None):
        note = str(request.data.get("note", "")).strip()[:500]
        if not note:
            raise ValidationError({"note": "Tell them why, so they can fix it and ask again."})
        with transaction.atomic():
            p = get_object_or_404(Provider.objects.select_for_update(), pk=pk)
            if not p.is_approved:
                raise ValidationError({"detail": "This business isn't connected."})
            p.is_approved = False
            p.save()
            ProviderConnectionRequest.objects.create(
                provider=p, status=ProviderConnectionRequest.Status.DISCONNECTED, admin_note=note,
                decided_by=request.user, decided_at=timezone.now())
        notify(_accounts(p), "provider_disconnected", f"Your {p.get_kind_display().lower()} was disconnected",
               f"MediConnect disconnected {p.name}: {note} Patients can't find it until it's connected again.",
               area_for(p.kind))
        return Response({"id": p.id, "connected": False})
