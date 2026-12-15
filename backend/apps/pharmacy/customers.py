"""
The pharmacy's Customers (owner request 2026-12-15), like a hospital's Patient Management: one list of everyone
the pharmacy sold to, and one page per customer with their details, prescriptions and bills. It replaces the
separate Sales & Bills and Prescriptions pages.

  GET /api/pharmacy/customers/?q=&source=hospital|own    rows + counts {all, hospital, own}
  GET /api/pharmacy/customers/<key>/                     the customer and all their sales (bills)

Who is one customer (owner decision 2026-12-15):
  - a MediConnect patient (the sale had a patient ID): key = the patient ID, e.g. "P123456";
  - anyone else is grouped by the phone typed at the counter: key = "phone-<digits>";
  - a sale with neither stands alone: key = "sale-<id>".
Phone and address are what the counter typed (the newest one given), else the patient account's phone.
"Customers from Hospital" = at least one of their purchases filled a prescription from a hospital or its doctors.
"""

import re
from decimal import Decimal

from rest_framework.exceptions import NotFound
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsPharmacy

from . import sales
from .models import Sale

MAX_ROWS = 300


def _digits(phone: str) -> str:
    return re.sub(r"\D", "", phone or "")[-10:]  # the last 10 digits: "+91 98400 12345" = "9840012345"


def customer_key(s: Sale) -> str:
    profile = getattr(s.patient, "patient_profile", None) if s.patient_id else None
    if profile:
        return profile.patient_id
    if d := _digits(s.customer_phone):
        return f"phone-{d}"
    return f"sale-{s.id}"


def _rows(shop) -> dict[str, dict]:
    from .views import SALE_QS

    rows: dict[str, dict] = {}
    for s in SALE_QS.filter(pharmacy=shop).order_by("-sold_at", "-id"):  # newest first: the first value seen wins
        key = customer_key(s)
        p = s.patient
        r = rows.get(key)
        if r is None:
            profile = getattr(p, "patient_profile", None) if p else None
            r = rows[key] = {
                "key": key, "patient_id": profile.patient_id if profile else None,
                "name": "", "phone": "", "address": "", "hospitals": set(), "medicines": [],
                "bills": 0, "cancelled": 0, "total_spent": Decimal("0"), "last_visit": s.sold_at,
                "last_bill": {"id": s.id, "number": s.number}, "sales": [],
            }
        r["sales"].append(s)
        r["name"] = r["name"] or s.customer_name or (p.get_full_name() if p else "")
        r["phone"] = r["phone"] or s.customer_phone
        r["address"] = r["address"] or s.customer_address
        if s.status == Sale.Status.CANCELLED:
            r["cancelled"] += 1
            continue
        r["bills"] += 1
        r["total_spent"] += s.total
        if s.rx_hospital_id:
            r["hospitals"].add(s.rx_hospital.name)
        for i in s.items.all():
            if i.name not in r["medicines"]:
                r["medicines"].append(i.name)
    for r in rows.values():
        first = r["sales"][0]
        r["name"] = r["name"] or "Walk-in customer"
        r["phone"] = r["phone"] or (first.patient.phone if first.patient_id else "")
        r["hospitals"] = sorted(r["hospitals"])
        r["source"] = "hospital" if r["hospitals"] else "own"
    return rows


def _public(r: dict) -> dict:
    return {k: v for k, v in r.items() if k != "sales"} | {"medicines": r["medicines"][:6]}


class CustomersView(APIView):
    permission_classes = [IsPharmacy]

    def get(self, request):
        rows = list(_rows(request.provider).values())
        counts = {"all": len(rows), "hospital": sum(r["source"] == "hospital" for r in rows)}
        counts["own"] = counts["all"] - counts["hospital"]
        if (source := request.query_params.get("source")) in ("hospital", "own"):
            rows = [r for r in rows if r["source"] == source]
        if q := request.query_params.get("q", "").strip().lower():
            qd = _digits(q)
            rows = [r for r in rows if q in r["name"].lower() or q == (r["patient_id"] or "").lower()
                    or (len(qd) >= 4 and qd in _digits(r["phone"])) or any(q in m.lower() for m in r["medicines"])
                    or any(q in h.lower() for h in r["hospitals"]) or q in r["address"].lower()]
        return Response({"counts": counts, "customers": [_public(r) for r in rows[:MAX_ROWS]]})


class CustomerView(APIView):
    permission_classes = [IsPharmacy]

    def get(self, request, key):
        key = key.strip()
        if re.fullmatch(r"[pP]\d+", key):
            key = key.upper()
        r = _rows(request.provider).get(key)
        if r is None:
            raise NotFound("No customer with this ID or phone at your pharmacy yet.")
        return Response({"customer": _public(r), "sales": [sales.sale_data(s) for s in r["sales"]]})
