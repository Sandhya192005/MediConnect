"""
GET /api/pharmacy/revenue/ — the pharmacy's Revenue page (owner request 2026-12-16, same page as the lab's).

- total = every sale that isn't cancelled (pharmacy sales are paid at the counter, so nothing is pending).
- profit = price minus what the pharmacy paid for the stock, less discounts (units with no purchase price are
  left out and counted in profit_unknown_units). Only the pharmacy sees it.
- A hospital's part = its profit share of the sales on its prescriptions (providers.shares entries). The
  pharmacy keeps the rest of the revenue, so the parts always add up to the total.
"""

from decimal import Decimal

from django.db.models import Prefetch, Q, Sum
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsPharmacy

from .hospital_report import _profit
from .models import Sale, SaleItem, SaleItemBatch

ZERO = Decimal("0")


class PharmacyRevenueView(APIView):
    permission_classes = [IsPharmacy]

    def get(self, request):
        from apps.providers.models import HospitalLink, ShareAgreement, ShareEntry

        shop = request.provider
        sales = Sale.objects.filter(pharmacy=shop, status=Sale.Status.COMPLETED)
        grand = sales.aggregate(t=Sum("total"))["t"] or ZERO
        profit, unknown = ZERO, 0
        for s in sales.prefetch_related(Prefetch("items", queryset=SaleItem.objects.prefetch_related(
                Prefetch("taken", queryset=SaleItemBatch.objects.select_related("batch"))))):
            p, u = _profit(s)
            profit, unknown = profit + p, unknown + u

        live = ShareEntry.objects.filter(sale__pharmacy=shop, sale__status=Sale.Status.COMPLETED, status=ShareEntry.Status.COUNTED)
        links = HospitalLink.objects.filter(provider=shop).filter(
            Q(status=HospitalLink.Status.CONNECTED) | Q(pk__in=live.values("link"))).select_related("hospital").distinct()
        hospitals = []
        for link in links.order_by("hospital__name"):
            active = link.share_agreements.filter(status=ShareAgreement.Status.ACTIVE).first()
            hospitals.append({
                "link": link.id, "hospital": link.hospital.name, "connected": link.status == HospitalLink.Status.CONNECTED,
                "percent": active.hospital_percent if active else None,
                "patients_revenue": sales.filter(rx_hospital=link.hospital).aggregate(t=Sum("total"))["t"] or ZERO,
                "share": live.filter(link=link).aggregate(t=Sum("hospital_share"))["t"] or ZERO,
                "share_waiting": ZERO,
            })
        shared = sum((h["share"] for h in hospitals), ZERO)
        return Response({
            "total": grand, "paid": grand, "pending": ZERO,
            "profit": profit, "profit_unknown_units": unknown,
            "business": {"name": shop.name, "share": grand - shared},
            "hospitals": hospitals,
        })
