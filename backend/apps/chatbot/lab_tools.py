"""
Chatbot tools for a LAB account (owner request 2026-11-30, lab & pharmacy Step 10). Read-only, and always limited to
the account's own lab (`account_provider`, re-checked in every tool). Numbers come from the same functions as the lab's
pages (labs.views.lab_dashboard), so the chat and the dashboard agree.

Chat messages go to OpenAI, so these tools never send a patient's address, phone, health details or report files:
names, patient IDs, tests and statuses only. The lab sees the rest on its own pages.
"""

from datetime import datetime

from django.db.models import Sum
from django.utils import timezone

from apps.accounts.permissions import account_provider

NO_LAB = {"error": "This account isn't linked to a lab."}
OPEN = ["ordered", "sample_collected", "processing"]

SPECS = [
    {"type": "function", "function": {
        "name": "lab_summary",
        "description": "The lab's numbers now, as on its dashboard: orders to do by step, today's new orders, samples, reports and home visits, average time from sample to report (last 30 days), money paid this month and waiting, finished orders not billed yet, and the most ordered tests this month.",
        "parameters": {"type": "object", "properties": {}}}},
    {"type": "function", "function": {
        "name": "lab_orders",
        "description": "The lab's test orders: by default the ones still to do (ordered, sample collected, processing), newest first; or one status. Patient name and ID, tests, status, sample ID, who ordered.",
        "parameters": {"type": "object", "properties": {
            "status": {"type": "string", "enum": ["open", "ordered", "sample_collected", "processing", "report_ready", "cancelled"],
                       "description": "open = everything still to do (default)"}}}}},
    {"type": "function", "function": {
        "name": "lab_home_visits",
        "description": "Booked home sample collections on one day (default today): time, patient name, tests and the collector. Addresses and phone numbers are not included (they are on the Home Collection page).",
        "parameters": {"type": "object", "properties": {"date": {"type": "string", "description": "YYYY-MM-DD; leave out for today"}}}}},
    {"type": "function", "function": {
        "name": "lab_tests_catalog",
        "description": "The lab's test catalog: name, price, sample, hours to result, home collection, taking orders or not, and the values each test measures with their normal ranges.",
        "parameters": {"type": "object", "properties": {}}}},
    {"type": "function", "function": {
        "name": "lab_bills",
        "description": "The lab's bills: total waiting to be paid, paid this month, and the latest unpaid bills (number, patient, amount, date).",
        "parameters": {"type": "object", "properties": {}}}},
]


def _lab(ctx):
    p = account_provider(ctx.user)
    return p if p and p.kind == "lab" else None


def _when(dt):
    return timezone.localtime(dt).strftime("%a %d %b, %I:%M %p")


def lab_summary(ctx):
    lab = _lab(ctx)
    if not lab:
        return NO_LAB
    from apps.labs.views import lab_dashboard

    d = lab_dashboard(lab)
    return {
        "lab": lab.name, "connected_with_mediconnect": lab.is_approved,
        "orders_to_do": {"waiting_for_a_sample": d["open"]["ordered"], "sample_collected": d["open"]["sample_collected"],
                         "processing": d["open"]["processing"]},
        "today": d["today"],
        "average_hours_from_sample_to_report_last_30_days": d["avg_report_hours"],
        "money_rupees": {k: float(v) if k != "unbilled_orders" else v for k, v in d["money"].items()},
        "most_ordered_tests_this_month": d["top_tests"],
    }


def lab_orders(ctx, status: str = "open"):
    lab = _lab(ctx)
    if not lab:
        return NO_LAB
    from apps.labs.models import LabOrder

    qs = LabOrder.objects.filter(lab=lab).select_related("patient__patient_profile", "ordered_by").prefetch_related("items")
    statuses = OPEN if status in (None, "", "open") else [status]
    if not set(statuses) <= set(LabOrder.Status.values):
        return {"error": "Unknown status."}
    qs = qs.filter(status__in=statuses).order_by("-created_at")
    rows = []
    for o in qs[:15]:
        profile = getattr(o.patient, "patient_profile", None)
        rows.append({"patient": o.patient.get_full_name() or "Patient", "patient_id": profile.patient_id if profile else None,
                     "tests": [i.name for i in o.items.all()], "status": o.get_status_display(), "sample_id": o.sample_id or None,
                     "ordered": _when(o.created_at), "source": o.get_source_display()})
    return {"count": qs.count(), "showing": len(rows), "orders": rows, "where": "Test Orders page"}


def lab_home_visits(ctx, date: str | None = None):
    lab = _lab(ctx)
    if not lab:
        return NO_LAB
    from apps.labs.models import HomeCollection

    try:
        day = datetime.strptime(date, "%Y-%m-%d").date() if date else timezone.localdate()
    except ValueError:
        return {"error": "Date must be YYYY-MM-DD."}
    visits = (HomeCollection.objects.filter(order__lab=lab, status=HomeCollection.Status.BOOKED, slot_start__date=day)
              .select_related("collector", "order__patient").prefetch_related("order__items").order_by("slot_start"))
    return {"date": day.isoformat(), "count": visits.count(), "visits": [
        {"time": timezone.localtime(v.slot_start).strftime("%I:%M %p"), "patient": v.order.patient.get_full_name() or "Patient",
         "tests": [i.name for i in v.order.items.all()], "collector": v.collector.full_name}
        for v in visits[:30]
    ], "addresses": "On the Home Collection page"}


def lab_tests_catalog(ctx):
    lab = _lab(ctx)
    if not lab:
        return NO_LAB
    tests = lab.lab_tests.prefetch_related("parameters").order_by("name")

    def rng(p):
        # float first: a database decimal keeps its zeros ("70.000"); people write 70.
        lo = None if p.normal_low is None else float(p.normal_low)
        hi = None if p.normal_high is None else float(p.normal_high)
        return (f"{lo:g}–{hi:g}" if lo is not None and hi is not None else f"≥ {lo:g}" if lo is not None
                else f"≤ {hi:g}" if hi is not None else "no range")

    return {"tests": [
        {"name": t.name, "price_rupees": float(t.price), "sample": t.get_sample_type_display(),
         "hours_to_result": t.turnaround_hours, "home_collection": t.home_collection, "taking_orders": t.is_active,
         "values": [f"{p.name} ({p.unit}): {rng(p)}" for p in t.parameters.all()]}
        for t in tests[:60]
    ]}


def lab_bills(ctx):
    lab = _lab(ctx)
    if not lab:
        return NO_LAB
    from apps.labs.models import LabBill

    bills = LabBill.objects.filter(lab=lab)
    month_start = timezone.localdate().replace(day=1)
    unpaid = bills.filter(status=LabBill.Status.PENDING).select_related("patient").order_by("-issued_on", "-id")
    return {
        "waiting_to_be_paid_rupees": float(unpaid.aggregate(t=Sum("total"))["t"] or 0),
        "paid_this_month_rupees": float(bills.filter(status=LabBill.Status.COMPLETED, paid_on__gte=month_start)
                                        .aggregate(t=Sum("total"))["t"] or 0),
        "latest_unpaid": [{"number": b.number, "patient": b.patient.get_full_name() or "Patient",
                           "amount_rupees": float(b.total), "date": b.issued_on.isoformat()} for b in unpaid[:10]],
        "where": "Bills page (Edit / mark paid)",
    }


REGISTRY = {
    "lab_summary": lab_summary,
    "lab_orders": lab_orders,
    "lab_home_visits": lab_home_visits,
    "lab_tests_catalog": lab_tests_catalog,
    "lab_bills": lab_bills,
}
