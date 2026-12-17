"""
Lab and pharmacy accounts (owner request 2026-11-30, Step 1).

The business's own pages, all scoped to `request.provider` (set by IsProvider):
  GET        /api/provider/overview/       numbers for the dashboard (real counts only)
  GET/PATCH  /api/provider/profile/        name, phone, address, city, the hospital it belongs to
  GET/POST   /api/provider/connection/     connected?, latest request / ask to connect {address, phone, message}
  CRUD       /api/provider/staff/          employees (+ GET staff/kinds/ for the form)

Platform admin (superuser), in platform.py:
  GET  /api/platform/provider-requests/?status=&kind=     approve/ {note} · decline/ {note}
  GET  /api/platform/connected-providers/?kind=&q=        disconnect/ {note}
"""

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.db.models import Count, Sum
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsProvider

from .models import STAFF_KINDS_FOR, Provider, ProviderConnectionRequest, ProviderStaff
from .serializers import ProviderConnectionRequestSerializer, ProviderSerializer, ProviderStaffSerializer

User = get_user_model()



def requests_page(kind: str) -> str:
    """The platform admin's request page for a lab or pharmacy (Connect Labs / Connect Pharmacies, 2026-12-17)."""
    return "/admin/connections/labs" if kind == "lab" else "/admin/connections/pharmacies"

def notify(users, kind, title, message, link):
    """In-app notifications, sent once the database change is saved."""
    from apps.notifications.realtime import create_notification

    users = list(users)
    transaction.on_commit(lambda: [create_notification(u, kind, title, message[:300], link=link) for u in users])


def superusers():
    return User.objects.filter(is_superuser=True, is_active=True)


def area_for(kind: str) -> str:
    """The frontend area of a lab or pharmacy account."""
    return "/lab" if kind == "lab" else "/pharmacy"


class ProviderOverviewView(APIView):
    permission_classes = [IsProvider]

    def get(self, request):
        p = request.provider
        active = p.staff.active()
        by_kind = {row["kind"]: row["n"] for row in active.order_by().values("kind").annotate(n=Count("id"))}
        labels = dict(ProviderStaff.Kind.choices)
        latest = p.connection_requests.first()
        reports = None
        if p.kind == "lab":  # Step 2: the lab's own uploads (its copies), real counts only
            from django.utils import timezone

            mine = p.uploaded_records.filter(hidden_for_provider=False)
            month_start = timezone.localdate().replace(day=1)
            reports = {"total": mine.count(), "this_month": mine.filter(created_at__date__gte=month_start).count(),
                       "patients": mine.values("patient").distinct().count(),
                       # Step 3: orders still to do (ordered, sample collected or processing)
                       "orders_open": p.lab_orders.filter(status__in=["ordered", "sample_collected", "processing"]).count(),
                       # Step 4: home visits booked for today
                       "home_today": p.lab_orders.filter(home_visits__status="booked",
                                                         home_visits__slot_start__date=timezone.localdate()).count()}
        return Response({
            "reports": reports,
            "provider": ProviderSerializer(p).data,
            "connected": p.is_approved,
            "request": ProviderConnectionRequestSerializer(latest).data if latest else None,
            "staff": {
                "active": active.count(),
                "left": p.staff.count() - active.count(),
                "monthly_salary": float(active.aggregate(s=Sum("monthly_salary"))["s"] or 0),
                "by_kind": [{"kind": k, "label": labels[k], "count": by_kind.get(k, 0)} for k in STAFF_KINDS_FOR[p.kind]],
            },
        })


class ProviderProfileView(APIView):
    permission_classes = [IsProvider]

    def get(self, request):
        return Response(ProviderSerializer(request.provider).data)

    def patch(self, request):
        p = request.provider
        old_name, old_city = p.name, p.city
        s = ProviderSerializer(p, data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        with transaction.atomic():
            p = s.save()
            # The login's name and phone are the business's (greetings, menus, Settings): one place for each fact.
            User.objects.filter(provider_account__provider=p).update(first_name=p.name[:150], phone=p.phone[:20])
            if p.is_approved and (p.name != old_name or p.city != old_city):
                notify(superusers(), "provider_renamed", f"{p.get_kind_display()} details changed",
                       f"{old_name}, {old_city} is now {p.name}, {p.city}.",
                       f"/admin/labs/{p.id}" if p.kind == "lab" else f"/admin/pharmacies/{p.id}")
        return Response(ProviderSerializer(p).data)


class ProviderConnectionView(APIView):
    """GET: am I connected, and my latest request. POST {address, phone, message}: ask MediConnect to connect me."""

    permission_classes = [IsProvider]

    def get(self, request):
        p = request.provider
        latest = p.connection_requests.first()
        return Response({
            "connected": p.is_approved, "connected_since": p.approved_at,
            "provider": {"name": p.name, "kind": p.kind, "city": p.city, "address": p.address, "phone": p.phone},
            "request": ProviderConnectionRequestSerializer(latest).data if latest else None,
        })

    def post(self, request):
        p = request.provider
        if p.is_approved:
            raise ValidationError({"detail": f"Your {p.get_kind_display().lower()} is already connected with MediConnect."})
        address = " ".join(str(request.data.get("address", "")).split())
        phone = str(request.data.get("phone", "")).strip()
        message = str(request.data.get("message", "")).strip()
        errors = {}
        if len(address) < 5:
            errors["address"] = "Enter the address, so patients can find you."
        if not phone:
            errors["phone"] = "Enter a phone number patients can call."
        if len(address) > 300 or len(phone) > 30 or len(message) > 500:
            errors["detail"] = "That's too long."
        if errors:
            raise ValidationError(errors)
        from apps.verification.services import require_documents

        require_documents(p)  # owner request 2026-12-04: the licence and registrations come with the request
        try:
            with transaction.atomic():
                p.address, p.phone = address, phone
                p.save(update_fields=["address", "phone", "updated_at"])
                again = p.connection_requests.select_for_update().filter(status=ProviderConnectionRequest.Status.CHANGES).first()
                if again:  # MediConnect asked for changes: the same request goes back, fixed
                    again.status, again.message, again.requested_by = ProviderConnectionRequest.Status.PENDING, message, request.user
                    again.decided_by, again.decided_at = None, None
                    again.save()
                    req = again
                else:
                    req = ProviderConnectionRequest.objects.create(provider=p, requested_by=request.user, message=message)
        except IntegrityError:  # the database allows one pending request per business
            raise ValidationError({"detail": "Your request is already waiting for MediConnect."})
        word = p.get_kind_display()
        notify(superusers(), "provider_connect_request",
               f"{word} sent its request again" if again else f"{word} wants to connect",
               f"{p.name}, {p.city} " + ("fixed its documents and sent its request again." if again
                                        else "asked to connect with MediConnect."),
               f"{requests_page(p.kind)}#provider-request-{req.id}")
        return Response(ProviderConnectionRequestSerializer(req).data, status=201)


class ProviderConnectionWithdrawView(APIView):
    """POST /api/provider/connection/withdraw/ — take back a request MediConnect hasn't answered (Settings, 2026-12-17)."""

    permission_classes = [IsProvider]

    def post(self, request):
        p = request.provider
        S = ProviderConnectionRequest.Status
        with transaction.atomic():
            req = p.connection_requests.select_for_update().filter(status__in=[S.PENDING, S.CHANGES]).first()
            if req is None:
                raise ValidationError({"detail": "There's no waiting request to withdraw."})
            req.status, req.decided_at = S.WITHDRAWN, timezone.now()
            req.save(update_fields=["status", "decided_at"])
        word = p.get_kind_display()
        notify(superusers(), "provider_connect_withdrawn", f"{word} withdrew its request",
               f"{p.name}, {p.city} withdrew its request to connect.", f"{requests_page(p.kind)}#provider-request-{req.id}")
        return Response(ProviderConnectionRequestSerializer(req).data)


class ProviderConnectionLeaveView(APIView):
    """
    POST /api/provider/connection/leave/ {reason} — the lab or pharmacy leaves MediConnect itself (Settings, 2026-12-17).
    Same effect as the platform admin's disconnect: invisible to patients until it asks again and is approved.
    """

    permission_classes = [IsProvider]

    def post(self, request):
        reason = " ".join(str(request.data.get("reason", "")).split())[:500]
        if not reason:
            raise ValidationError({"reason": "Tell MediConnect why you're leaving."})
        with transaction.atomic():
            p = Provider.objects.select_for_update().get(pk=request.provider.pk)
            if not p.is_approved:
                raise ValidationError({"detail": f"Your {p.get_kind_display().lower()} isn't connected."})
            p.is_approved = False
            p.save()
            req = ProviderConnectionRequest.objects.create(provider=p, status=ProviderConnectionRequest.Status.LEFT,
                                                           message=reason, requested_by=request.user, decided_at=timezone.now())
        word = p.get_kind_display()
        notify(superusers(), "provider_left", f"{word} left MediConnect", f"{p.name}, {p.city} left MediConnect: {reason}",
               f"{requests_page(p.kind)}#provider-request-{req.id}")
        return Response(ProviderConnectionRequestSerializer(req).data)


class ProviderStaffViewSet(viewsets.ModelViewSet):
    """The business's employees. Only its own: another lab's employee is a 404."""

    serializer_class = ProviderStaffSerializer
    permission_classes = [IsProvider]

    def get_queryset(self):
        qs = self.request.provider.staff.all()
        params = self.request.query_params
        if kind := params.get("kind"):
            qs = qs.filter(kind=kind)
        if params.get("status") == "active":
            qs = qs.active()
        elif params.get("status") == "left":
            qs = qs.exclude(pk__in=self.request.provider.staff.active().values("pk"))
        if q := params.get("q", "").strip():
            qs = qs.filter(full_name__icontains=q)
        return qs

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "provider": self.request.provider}

    def perform_create(self, serializer):
        serializer.save(provider=self.request.provider)

    @action(detail=False, methods=["get"])
    def kinds(self, request):
        labels = dict(ProviderStaff.Kind.choices)
        return Response([{"value": k, "label": labels[k]} for k in STAFF_KINDS_FOR[request.provider.kind]])
