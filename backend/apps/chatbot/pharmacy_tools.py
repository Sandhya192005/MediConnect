"""
Chatbot tools for a PHARMACY account (owner request 2026-11-30, lab & pharmacy Step 10). Read-only, and always
limited to the account's own pharmacy (`account_provider`, re-checked in every tool). Numbers come from the same
code as the pharmacy's pages (pharmacy.views.pharmacy_dashboard / with_stock / search), so the chat and the pages agree.
It never sells, cancels or changes stock. No patient health details or prescriptions are sent to the chat.
"""

from datetime import datetime, timedelta

from django.db.models import Count, F, Sum
from django.utils import timezone

from apps.accounts.permissions import account_provider

NO_PHARMACY = {"error": "This account isn't linked to a pharmacy."}

SPECS = [
    {"type": "function", "function": {
        "name": "pharmacy_summary",
        "description": "The pharmacy's numbers now, as on its dashboard: sales today and this month, medicines stocked, low and out of stock, units expiring in 30 days, expired units, medicines without a shelf place.",
        "parameters": {"type": "object", "properties": {}}}},
    {"type": "function", "function": {
        "name": "find_on_shelf",
        "description": "Where a medicine is on the shelves (rack-row-column, e.g. A-3-2 = rack A, 3rd row from the top, 2nd box from the left) and how many units are in stock, by brand or generic name.",
        "parameters": {"type": "object", "properties": {"query": {"type": "string", "description": "brand or generic name, e.g. dolo or paracetamol"}},
                       "required": ["query"]}}},
    {"type": "function", "function": {
        "name": "low_stock",
        "description": "Medicines at or below their 'warn when stock is at' level (including out of stock), lowest first, with their shelf place.",
        "parameters": {"type": "object", "properties": {}}}},
    {"type": "function", "function": {
        "name": "expiring_stock",
        "description": "Batches with units left that expire within the next N days (default 30, at most 180), soonest first, and expired units still on the shelf.",
        "parameters": {"type": "object", "properties": {"days": {"type": "integer", "description": "1 to 180, default 30"}}}}},
    {"type": "function", "function": {
        "name": "pharmacy_sales",
        "description": "Counter sales on one day (default today): number of bills, total paid, cancelled sales, payment methods and the most sold medicines.",
        "parameters": {"type": "object", "properties": {"date": {"type": "string", "description": "YYYY-MM-DD; leave out for today"}}}}},
]


def _shop(ctx):
    p = account_provider(ctx.user)
    return p if p and p.kind == "pharmacy" else None


def pharmacy_summary(ctx):
    p = _shop(ctx)
    if not p:
        return NO_PHARMACY
    from apps.pharmacy.views import pharmacy_dashboard

    d = pharmacy_dashboard(p)
    money = lambda s: {"bills": s["count"], "total_rupees": float(s["total"])}  # noqa: E731
    return {
        "pharmacy": p.name, "connected_with_mediconnect": p.is_approved,
        "sales_today": money(d["sales_today"]), "sales_this_month": money(d["sales_month"]),
        "medicines_stocked": d["medicines"], "low_stock": d["low_stock"], "out_of_stock": d["out_of_stock"],
        "expiring_in_30_days": {"batches": d["expiring_batches"], "units": d["expiring_units"]},
        "expired_units_to_remove": d["expired_units"], "medicines_without_a_shelf_place": d["no_place"],
    }


def find_on_shelf(ctx, query: str = ""):
    p = _shop(ctx)
    if not p:
        return NO_PHARMACY
    query = " ".join(str(query or "").split())
    if len(query) < 2:
        return {"error": "Give at least 2 letters of the name."}
    from apps.pharmacy.views import search, with_stock

    meds = search(with_stock(p.medicines.select_related("rack")), query).order_by("-is_active", "brand_name")[:10]
    found = [{"medicine": str(m), "generic": m.generic_name or None, "place": m.place or "no place yet",
              "units_in_stock": m.stock, "unit": m.unit, "next_expiry": m.next_expiry.isoformat() if m.next_expiry else None,
              "needs_prescription": m.prescription_required, "stocked": m.is_active} for m in meds]
    return {"found": found} if found else {"found": [], "note": "No medicine with that name in your list."}


def low_stock(ctx):
    p = _shop(ctx)
    if not p:
        return NO_PHARMACY
    from apps.pharmacy.views import with_stock

    meds = (with_stock(p.medicines.filter(is_active=True).select_related("rack"))
            .filter(stock__lte=F("reorder_level")).order_by("stock", "brand_name"))
    return {"count": meds.count(), "medicines": [
        {"medicine": str(m), "units_in_stock": m.stock, "warn_at": m.reorder_level, "place": m.place or "no place yet"}
        for m in meds[:25]
    ], "where": "Medicines page, Low stock filter"}


def expiring_stock(ctx, days: int = 30):
    p = _shop(ctx)
    if not p:
        return NO_PHARMACY
    from apps.pharmacy.models import StockBatch

    try:
        days = min(max(int(days or 30), 1), 180)
    except (TypeError, ValueError):
        days = 30
    today = timezone.localdate()
    batches = StockBatch.objects.filter(medicine__pharmacy=p, quantity__gt=0).select_related("medicine__rack")
    soon = batches.filter(expiry_date__gte=today, expiry_date__lte=today + timedelta(days=days)).order_by("expiry_date")
    return {
        "within_days": days,
        "batches": [{"medicine": str(b.medicine), "batch": b.batch_no, "expires": b.expiry_date.isoformat(),
                     "units": b.quantity, "place": b.medicine.place or "no place yet"} for b in soon[:25]],
        "expired_units_still_on_the_shelf": batches.filter(expiry_date__lt=today).aggregate(n=Sum("quantity"))["n"] or 0,
    }


def pharmacy_sales(ctx, date: str | None = None):
    p = _shop(ctx)
    if not p:
        return NO_PHARMACY
    from apps.pharmacy.models import Sale, SaleItem

    try:
        day = datetime.strptime(date, "%Y-%m-%d").date() if date else timezone.localdate()
    except ValueError:
        return {"error": "Date must be YYYY-MM-DD."}
    sales = Sale.objects.filter(pharmacy=p, sold_at__date=day)
    paid = sales.filter(status=Sale.Status.COMPLETED)
    from apps.billing.models import PaymentSlip

    labels = dict(PaymentSlip.Method.choices)
    by_method = {labels.get(r["method"], r["method"]): float(r["t"]) for r in paid.values("method").annotate(t=Sum("total"))}
    top = (SaleItem.objects.filter(sale__in=paid).values("name").annotate(units=Sum("quantity"), n=Count("id"))
           .order_by("-units")[:5])
    return {
        "date": day.isoformat(), "bills": paid.count(), "total_rupees": float(paid.aggregate(t=Sum("total"))["t"] or 0),
        "cancelled": sales.filter(status=Sale.Status.CANCELLED).count(), "paid_by": by_method,
        "most_sold": [{"medicine": t["name"], "units": t["units"]} for t in top],
    }


REGISTRY = {
    "pharmacy_summary": pharmacy_summary,
    "find_on_shelf": find_on_shelf,
    "low_stock": low_stock,
    "expiring_stock": expiring_stock,
    "pharmacy_sales": pharmacy_sales,
}
