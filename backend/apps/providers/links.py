"""
Hospital ↔ pharmacy / lab connections (owner request 2026-12-01, phase 1: "Connect Pharmacy", "Connect Labs").

Either side asks; the other side accepts or declines (a note is needed to decline, like MediConnect's own
connection requests); the asker may withdraw while it waits; either side may disconnect (a reason is
needed). The hospital must be connected with MediConnect; any signed-up pharmacy or lab may take part, approved
by MediConnect or not (owner decision 2026-12-04). The rules live in
the functions below; the two views only pick the side.

Hospital account (IsHospitalAdmin, its own hospital only):
  GET   /api/hospital-admin/provider-links/?kind=pharmacy|lab      its links of that kind
  POST  /api/hospital-admin/provider-links/ {provider, message?}   invite a pharmacy or lab
  POST  /api/hospital-admin/provider-links/<id>/accept/ | decline/ {note} | cancel/ | disconnect/ {reason}
  GET   /api/hospital-admin/provider-links/directory/?kind=&q=    connected pharmacies/labs to invite
Lab or pharmacy account (IsProvider, its own business only):
  GET   /api/provider/hospital-links/                              its links
  POST  /api/provider/hospital-links/ {hospital, message?}         ask a hospital
  POST  /api/provider/hospital-links/<id>/accept/ | decline/ | cancel/ | disconnect/
  GET   /api/provider/hospital-links/directory/?q=                 connected hospitals to ask

The details of one connected link (phases 3-4), only while connected, each side its own link only:
  GET   /api/hospital-admin/provider-links/<id>/report/     the hospital's view (no profit)
  GET   /api/hospital-admin/provider-links/<id>/bills/<bill>/  one lab bill or pharmacy sale of a referred customer (2026-12-16)
  GET   /api/provider/hospital-links/<id>/report/           the pharmacy's or lab's view (with its profit)

The profit share (map phase D, shares.py), on both link APIs, connected links only:
  POST  .../<id>/share/ {hospital_percent, note?}            propose the hospital's percentage
  POST  .../<id>/share/accept/ | share/decline/ {note} | share/withdraw/   with {agreement: <id>}
"""

from django.db import IntegrityError, transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.accounts.permissions import IsHospitalAdmin, IsProvider
from apps.hospitals.models import Hospital

from .models import HospitalLink, Provider
from .views import notify

S, SIDE = HospitalLink.Status, HospitalLink.Side
OPEN = (S.PENDING, S.CONNECTED)
DIRECTORY_LIMIT = 30


# ---------------- who is told, and where the link points ----------------

def hospital_users(hospital):
    return [a.user for a in hospital.admins.select_related("user")]


def provider_users(provider):
    return [a.user for a in provider.accounts.select_related("user")]


def hospital_page(kind: str) -> str:
    return "/admin/connect-pharmacy" if kind == Provider.Kind.PHARMACY else "/admin/connect-labs"


def provider_page(kind: str) -> str:
    return "/pharmacy/hospitals" if kind == Provider.Kind.PHARMACY else "/lab/hospitals"


def tell_other_side(link: HospitalLink, side: str, kind: str, title: str, message: str, *, details: bool = False):
    """
    Notify the side that did NOT act. details=True links to this connection's own page (where the profit share is
    proposed and answered), not the list: owner request 2026-12-16.
    """
    if side == SIDE.HOSPITAL:
        page = provider_page(link.provider.kind)
        notify(provider_users(link.provider), kind, title, message, f"{page}/{link.id}" if details else page)
    else:
        page = hospital_page(link.provider.kind)
        notify(hospital_users(link.hospital), kind, title, message, f"{page}/{link.id}" if details else page)


# ---------------- the rules ----------------

def ask(*, hospital: Hospital, provider: Provider, side: str, user, message: str = "") -> HospitalLink:
    if not hospital.is_approved:
        raise ValidationError({"detail": "Only hospitals connected with MediConnect can connect with a pharmacy or lab."})
    message = str(message or "").strip()
    if len(message) > 500:
        raise ValidationError({"message": "Keep the message under 500 characters."})
    try:
        with transaction.atomic():
            link = HospitalLink.objects.create(hospital=hospital, provider=provider, requested_by=side,
                                               message=message, asked_by_user=user)
    except IntegrityError:
        existing = HospitalLink.objects.filter(hospital=hospital, provider=provider, status__in=OPEN).first()
        what = "already connected" if existing and existing.status == S.CONNECTED else "already waiting for an answer"
        raise ValidationError({"detail": f"You're {what} with {provider.name if side == SIDE.HOSPITAL else hospital.name}."})
    asker = hospital.name if side == SIDE.HOSPITAL else provider.name
    tell_other_side(link, side, "hospital_link_request", "Connection request",
                    f"{asker} asks to connect with you." + (f" “{message[:150]}”" if message else ""))
    return link


def _locked(link_id, scope: Q) -> HospitalLink:
    link = HospitalLink.objects.select_for_update().filter(scope, pk=link_id).first()
    if link is None:
        from rest_framework.exceptions import NotFound

        raise NotFound()
    return link


def answer(link_id, *, scope: Q, side: str, user, accept: bool, note: str = "") -> HospitalLink:
    note = str(note or "").strip()[:500]
    with transaction.atomic():
        link = _locked(link_id, scope)
        if link.status != S.PENDING:
            raise ValidationError({"detail": "This request has already been answered."})
        if link.requested_by == side:
            raise ValidationError({"detail": "The other side answers your request."})
        if not accept and not note:
            raise ValidationError({"note": "Tell them why you're declining."})
        link.status = S.CONNECTED if accept else S.DECLINED
        link.decision_note, link.decided_at, link.decided_by_user = note, timezone.now(), user
        link.save()
    me = link.hospital.name if side == SIDE.HOSPITAL else link.provider.name
    if accept:
        tell_other_side(link, side, "hospital_link_accepted", "Connected", f"{me} accepted your connection request.", details=True)
    else:
        tell_other_side(link, side, "hospital_link_declined", "Connection declined", f"{me} declined: {note}")
    return link


def withdraw(link_id, *, scope: Q, side: str) -> HospitalLink:
    with transaction.atomic():
        link = _locked(link_id, scope)
        if link.status != S.PENDING or link.requested_by != side:
            raise ValidationError({"detail": "Only a request you sent and that is still waiting can be withdrawn."})
        link.status, link.ended_at, link.ended_by = S.CANCELLED, timezone.now(), side
        link.save()
    return link


def disconnect(link_id, *, scope: Q, side: str, reason: str) -> HospitalLink:
    reason = str(reason or "").strip()[:500]
    if not reason:
        raise ValidationError({"reason": "Tell them why you're disconnecting."})
    with transaction.atomic():
        link = _locked(link_id, scope)
        if link.status != S.CONNECTED:
            raise ValidationError({"detail": "Only a connected link can be disconnected."})
        link.status, link.end_reason, link.ended_at, link.ended_by = S.DISCONNECTED, reason, timezone.now(), side
        link.save()
    me = link.hospital.name if side == SIDE.HOSPITAL else link.provider.name
    tell_other_side(link, side, "hospital_link_ended", "Disconnected", f"{me} disconnected: {reason}")
    return link


# ---------------- what each side sees ----------------

def link_data(link: HospitalLink, side: str) -> dict:
    mine = link.requested_by == side
    h, p = link.hospital, link.provider
    return {
        "id": link.id, "status": link.status, "status_label": link.get_status_display(),
        "requested_by": link.requested_by, "incoming": not mine,
        "hospital": {"id": h.id, "name": h.name, "city": h.city, "address": h.address, "phone": h.phone},
        "provider": {"id": p.id, "name": p.name, "kind": p.kind, "kind_label": p.get_kind_display(), "city": p.city,
                     "address": p.address, "phone": p.phone},
        "message": link.message, "decision_note": link.decision_note, "end_reason": link.end_reason,
        "ended_by": link.ended_by, "created_at": link.created_at, "decided_at": link.decided_at, "ended_at": link.ended_at,
        "can_answer": link.status == S.PENDING and not mine,
        "can_cancel": link.status == S.PENDING and mine,
        "can_disconnect": link.status == S.CONNECTED,
    }


class _LinkViewSet(viewsets.ViewSet):
    side: str = ""

    def scope(self, request) -> Q:  # pragma: no cover - set by each side
        raise NotImplementedError

    def links(self, request):
        return HospitalLink.objects.filter(self.scope(request)).select_related("hospital", "provider")

    def list(self, request):
        return Response([link_data(x, self.side) for x in self.links(request)])

    def _one(self, request, link):
        return Response(link_data(self.links(request).get(pk=link.pk), self.side))

    @action(detail=True)
    def report(self, request, pk=None):
        """One connected link's details: that hospital's patients at that pharmacy or lab, nothing else."""
        link = self.links(request).filter(pk=pk).first()
        if link is None:
            raise NotFound()
        if link.status != S.CONNECTED:
            raise PermissionDenied("The details show only while you're connected.")
        business_side = self.side == SIDE.PROVIDER
        if link.provider.kind == Provider.Kind.PHARMACY:
            from apps.pharmacy.hospital_report import report

            data = report(link, for_pharmacy=business_side, request=request)
        else:
            from apps.labs.hospital_report import report

            data = report(link, for_lab=business_side, request=request)
        data["share"] = self._shares(link, data["orders"], business_side)
        return Response({"link": link_data(link, self.side), "kind": link.provider.kind, **data})

    def _shares(self, link, rows, business_side):
        """Each bill's share (worked out in the background, shares.py) and the link's agreement (phase D)."""
        from .models import ShareEntry
        from .shares import agreement_data, entry_data, totals

        ids = [r["id"] for r in rows]
        if link.provider.kind == Provider.Kind.PHARMACY:
            entries = {e.sale_id: e for e in ShareEntry.objects.filter(sale_id__in=ids, link__provider=link.provider)}
        else:
            entries = {e.lab_bill.order_id: e for e in ShareEntry.objects.filter(lab_bill__order_id__in=ids, link__provider=link.provider)
                       .exclude(lab_bill__status="cancelled").select_related("lab_bill")}
        for r in rows:
            r["share"] = entry_data(entries.get(r["id"]), business_side)
        return {**agreement_data(link, self.side), "totals": totals(entries.values(), business_side)}

    def _connected(self, request, pk):
        link = self.links(request).filter(pk=pk).first()
        if link is None:
            raise NotFound()
        return link

    @action(detail=True, methods=["post"])
    def share(self, request, pk=None):
        from .shares import agreement_data, propose

        link = self._connected(request, pk)
        propose(link, side=self.side, user=request.user, hospital_percent=request.data.get("hospital_percent"),
                note=request.data.get("note", ""))
        return Response(agreement_data(link, self.side), status=status.HTTP_201_CREATED)

    def _answer(self, request, pk, how):
        from . import shares

        link = self._connected(request, pk)
        scope = HospitalLink.objects.filter(self.scope(request))
        if how == "withdraw":
            shares.withdraw(request.data.get("agreement"), scope_links=scope, side=self.side)
        else:
            shares.answer(request.data.get("agreement"), scope_links=scope, side=self.side, user=request.user,
                          accept=how == "accept", note=request.data.get("note", ""))
        return Response(shares.agreement_data(link, self.side))

    @action(detail=True, methods=["post"], url_path="share/accept")
    def share_accept(self, request, pk=None):
        return self._answer(request, pk, "accept")

    @action(detail=True, methods=["post"], url_path="share/decline")
    def share_decline(self, request, pk=None):
        return self._answer(request, pk, "decline")

    @action(detail=True, methods=["post"], url_path="share/withdraw")
    def share_withdraw(self, request, pk=None):
        return self._answer(request, pk, "withdraw")

    @action(detail=True, methods=["post"])
    def accept(self, request, pk=None):
        return self._one(request, answer(pk, scope=self.scope(request), side=self.side, user=request.user, accept=True))

    @action(detail=True, methods=["post"])
    def decline(self, request, pk=None):
        return self._one(request, answer(pk, scope=self.scope(request), side=self.side, user=request.user, accept=False,
                                         note=request.data.get("note", "")))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        return self._one(request, withdraw(pk, scope=self.scope(request), side=self.side))

    @action(detail=True, methods=["post"])
    def disconnect(self, request, pk=None):
        return self._one(request, disconnect(pk, scope=self.scope(request), side=self.side,
                                             reason=request.data.get("reason", "")))


class HospitalProviderLinkViewSet(_LinkViewSet):
    """The hospital account's Connect Pharmacy / Connect Labs."""

    permission_classes = [IsHospitalAdmin]
    side = SIDE.HOSPITAL

    def scope(self, request):
        return Q(hospital=request.admin_hospital)

    def links(self, request):
        qs = super().links(request)
        kind = request.query_params.get("kind")
        return qs.filter(provider__kind=kind) if kind in Provider.Kind.values else qs

    @action(detail=True, url_path=r"bills/(?P<bill_id>\d+)")
    def bill(self, request, pk=None, bill_id=None):
        """
        Open a bill (owner request 2026-12-16, like Patient Management's Open bill): a lab bill, or a pharmacy sale
        on this hospital's prescription. Only this hospital's referred customers there, and only while connected.
        The same printable bill the business sees, without its profit or purchase prices.
        """
        link = self._connected(request, pk)
        if link.status != S.CONNECTED:
            raise PermissionDenied("The details show only while you're connected.")
        if link.provider.kind == Provider.Kind.PHARMACY:
            from apps.pharmacy.sales import sale_data
            from apps.pharmacy.views import SALE_QS

            sale = SALE_QS.filter(pk=bill_id, pharmacy=link.provider, rx_hospital=link.hospital).first()
            if sale is None:
                raise NotFound()
            return Response(sale_data(sale))
        from apps.labs import billing
        from apps.labs.hospital_report import hospital_orders
        from apps.labs.models import LabBill
        from apps.labs.views import BILL_QS

        bill = BILL_QS.filter(pk=bill_id, lab=link.provider).exclude(status=LabBill.Status.CANCELLED).first()
        if bill is None or not hospital_orders(link.provider, link.hospital).filter(pk=bill.order_id).exists():
            raise NotFound()
        return Response(billing.bill_data(bill))

    def create(self, request):
        provider = get_object_or_404(Provider, pk=request.data.get("provider"))
        link = ask(hospital=request.admin_hospital, provider=provider, side=self.side, user=request.user,
                   message=request.data.get("message", ""))
        return Response(link_data(link, self.side), status=status.HTTP_201_CREATED)

    @action(detail=False)
    def directory(self, request):
        kind = request.query_params.get("kind")
        if kind not in Provider.Kind.values:
            raise ValidationError({"kind": "Choose pharmacy or lab."})
        qs = Provider.objects.filter(kind=kind)  # approved by MediConnect or not (2026-12-04)
        if q := request.query_params.get("q", "").strip():
            qs = qs.filter(Q(name__icontains=q) | Q(city__icontains=q))
        open_links = {x.provider_id: x for x in HospitalLink.objects.filter(hospital=request.admin_hospital, status__in=OPEN)}
        return Response([{"id": p.id, "name": p.name, "city": p.city, "address": p.address,
                          "link_status": open_links[p.id].status if p.id in open_links else None}
                         for p in qs.order_by("name")[:DIRECTORY_LIMIT]])


class ProviderHospitalLinkViewSet(_LinkViewSet):
    """The pharmacy's or lab's Connected Hospitals."""

    permission_classes = [IsProvider]
    side = SIDE.PROVIDER

    def scope(self, request):
        return Q(provider=request.provider)

    def create(self, request):
        hospital = get_object_or_404(Hospital, pk=request.data.get("hospital"))
        link = ask(hospital=hospital, provider=request.provider, side=self.side, user=request.user,
                   message=request.data.get("message", ""))
        return Response(link_data(link, self.side), status=status.HTTP_201_CREATED)

    @action(detail=False)
    def directory(self, request):
        qs = Hospital.objects.filter(is_approved=True)
        if q := request.query_params.get("q", "").strip():
            qs = qs.filter(Q(name__icontains=q) | Q(city__icontains=q))
        open_links = {x.hospital_id: x for x in HospitalLink.objects.filter(provider=request.provider, status__in=OPEN)}
        return Response([{"id": h.id, "name": h.name, "city": h.city, "address": h.address,
                          "link_status": open_links[h.id].status if h.id in open_links else None}
                         for h in qs.order_by("name")[:DIRECTORY_LIMIT]])
