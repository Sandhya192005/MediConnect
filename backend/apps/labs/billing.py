"""
Lab bills (owner request 2026-11-30, lab & pharmacy Step 5): the same rules as a hospital's payment slip.

- One bill per order (cancel it to make another). New bills start with one line per test at the price copied
  onto the order; the lab can add lines (e.g. a home-collection charge), a discount and a note.
- Pending → Completed (paid: method + date). Pending bills can be edited or cancelled; a completed bill is
  locked like a receipt and goes back to Pending only with a reason, which stays on the bill.
- Numbered per lab and year, e.g. "CD-2026-0001", under a lock on the lab's row, so two bills made at the same
  moment never get the same number (the database also refuses a duplicate).
The money checks and the line cleaning are the hospital slip's own (apps/billing/services.py).
"""

from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.billing.models import PaymentSlip
from apps.billing.services import _clean_items, money
from apps.providers.models import Provider

from .models import LabBill, LabBillItem, LabOrder
from .services import _prefix

METHODS = PaymentSlip.Method  # cash, card, UPI, insurance, other
METHOD_LABELS = dict(METHODS.choices)


def next_number(lab: Provider, on) -> str:
    """The next bill number for this lab and year. Call inside a transaction that locked the lab row."""
    start = f"{_prefix(lab)}-{on.year}-"
    last = (LabBill.objects.filter(lab=lab, number__startswith=start)
            .order_by("-number").values_list("number", flat=True).first())
    n = int(last.rsplit("-", 1)[1]) + 1 if last else 1
    return f"{start}{n:04d}"


def _date(value, field: str):
    try:
        d = timezone.datetime.fromisoformat(str(value)).date()
    except ValueError:
        raise ValidationError({field: "Use a date like 2026-11-30."})
    if d > timezone.localdate():
        raise ValidationError({field: "The date can't be in the future."})
    return d


def _apply(bill: LabBill, data, *, creating: bool) -> None:
    items = None
    if creating and not data.get("items"):
        items = [{"description": i.name, "quantity": 1, "unit_price": i.price, "amount": i.price}
                 for i in bill.order.items.all()]
    elif creating or "items" in data:
        items = _clean_items(data.get("items"))
    if items is not None:
        bill.subtotal = sum((Decimal(i["amount"]) for i in items), Decimal("0"))
    if creating or "discount" in data:
        bill.discount = money(data.get("discount", 0), "discount")
    if bill.discount > bill.subtotal:
        raise ValidationError({"discount": "The discount can't be more than the bill."})
    bill.total = bill.subtotal - bill.discount
    if "notes" in data:
        bill.notes = " ".join(str(data.get("notes") or "").split())[:500]
    if data.get("issued_on"):
        bill.issued_on = _date(data["issued_on"], "issued_on")
    bill.save()
    if items is not None:
        bill.items.all().delete()
        LabBillItem.objects.bulk_create([LabBillItem(bill=bill, position=n, **i) for n, i in enumerate(items)])


def _paid(bill: LabBill, data) -> None:
    method = str(data.get("method") or "")
    if method not in METHODS.values:
        raise ValidationError({"method": "Choose how it was paid: cash, card, UPI, insurance or other."})
    bill.status, bill.method = LabBill.Status.COMPLETED, method
    bill.paid_on = _date(data["paid_on"], "paid_on") if data.get("paid_on") else timezone.localdate()


def create(lab: Provider, order_id, user, data) -> LabBill:
    with transaction.atomic():
        Provider.objects.select_for_update().get(pk=lab.pk)  # one number at a time per lab
        order = LabOrder.objects.filter(pk=order_id, lab=lab).select_related("patient").first()
        if order is None:
            raise ValidationError({"order": "Choose one of your lab's orders."})
        if order.status == LabOrder.Status.CANCELLED:
            raise ValidationError({"order": "This order was cancelled: there's nothing to bill."})
        if order.bills.exclude(status=LabBill.Status.CANCELLED).exists():
            raise ValidationError({"order": "This order already has a bill. Open it, or cancel it to make a new one."})
        bill = LabBill(lab=lab, order=order, patient=order.patient, created_by=user, issued_on=timezone.localdate())
        _apply(bill, data, creating=True)
        bill.number = next_number(lab, bill.issued_on)
        if data.get("status") == LabBill.Status.COMPLETED:
            _paid(bill, data)
        bill.save()
    _tell_patient(bill, "created")
    return bill


def update(bill: LabBill, data) -> LabBill:
    if bill.status != LabBill.Status.PENDING:
        raise ValidationError({"status": "Only a pending bill can be changed. Set a completed bill back to pending first."})
    with transaction.atomic():
        _apply(bill, data, creating=False)
    return bill


def complete(bill: LabBill, data) -> LabBill:
    if bill.status != LabBill.Status.PENDING:
        raise ValidationError({"status": "Only a pending bill can be marked as paid."})
    _paid(bill, data)
    bill.save(update_fields=["status", "method", "paid_on", "updated_at"])
    _tell_patient(bill, "paid")
    return bill


def reopen(bill: LabBill, data) -> LabBill:
    reason = " ".join(str(data.get("reason") or "").split())[:300]
    if bill.status != LabBill.Status.COMPLETED:
        raise ValidationError({"status": "Only a completed bill can be set back to pending."})
    if not reason:
        raise ValidationError({"reason": "Say why it's no longer paid; the reason is shown on the bill."})
    bill.status, bill.method, bill.paid_on, bill.reopen_reason = LabBill.Status.PENDING, "", None, reason
    bill.save(update_fields=["status", "method", "paid_on", "reopen_reason", "updated_at"])
    return bill


def cancel(bill: LabBill, data) -> LabBill:
    if bill.status != LabBill.Status.PENDING:
        raise ValidationError({"status": "Only a pending bill can be cancelled."})
    bill.status = LabBill.Status.CANCELLED
    bill.cancel_reason = " ".join(str(data.get("reason") or "").split())[:300]
    bill.save(update_fields=["status", "cancel_reason", "updated_at"])
    return bill


def _tell_patient(bill: LabBill, what: str) -> None:
    from apps.notifications.realtime import create_notification

    amount = f"₹{bill.total:,.2f}".replace(".00", "")
    if what == "created":
        title, msg = "New lab bill", f"{bill.lab.name}: {bill.number}, {amount} ({bill.get_status_display().lower()})."
    else:
        title, msg = "Payment received", f"{bill.lab.name} marked {bill.number} ({amount}) as paid."
    transaction.on_commit(lambda: create_notification(bill.patient, f"lab_bill_{what}", title, msg, f"/patient/payments/lab/{bill.id}"))


def bill_source(order: LabOrder) -> dict:
    """
    Where the customer came from (owner request 2026-12-14). "hospital": the tests were recommended by a doctor
    at a hospital, or a walk-in's prescription names a connected hospital; "own": every other customer.
    Needs the order's recommendations (and their doctor) and home visits prefetched for lists.
    """
    recs = list(order.recommendations.all())
    rec = next((r for r in recs if r.hospital_id), recs[0] if recs else None)
    hospital = order.referred_by_hospital or (rec.hospital if rec and rec.hospital_id else None)
    doctor = rec.doctor if rec and rec.doctor_id else (order.ordered_by if order.source == LabOrder.Source.DOCTOR else None)
    visit = next((v for v in order.home_visits.all() if v.status != "cancelled"), None)
    kind = ("Walk-in" if order.source == LabOrder.Source.LAB
            else "Home collection" if visit else "Ordered by a doctor" if order.source == LabOrder.Source.DOCTOR
            else "Booked online")
    report = order.report
    return {
        "source": "hospital" if hospital else "own",
        "source_hospital": hospital.name if hospital else None,
        "source_doctor": f"Dr. {doctor.get_full_name() or doctor.email}" if doctor else "",
        "order_kind": kind,
        "address": visit.address if visit else "",
        "tests": [i.name for i in order.items.all()],
        "report": {"id": report.id, "title": report.title} if report else None,
    }


def bill_data(b: LabBill) -> dict:
    """The same shape as a hospital slip (billing.views.slip_data), so the slip page can show and print it.
    `hospital` holds the lab's details here; `order` links back to the tests."""
    lab, p = b.lab, b.patient
    profile = getattr(p, "patient_profile", None)
    return {
        "id": b.id, "number": b.number, "issued_on": b.issued_on, "status": b.status, "status_label": b.get_status_display(),
        "items": [{"description": i.description, "quantity": i.quantity, "unit_price": i.unit_price, "amount": i.amount}
                  for i in b.items.all()],
        "subtotal": b.subtotal, "discount": b.discount, "total": b.total, "notes": b.notes,
        "method": b.method, "method_label": METHOD_LABELS.get(b.method, ""), "paid_on": b.paid_on,
        "reopen_reason": b.reopen_reason, "cancel_reason": b.cancel_reason,
        "appointment": None, "visit": None, "order": b.order_id,
        "hospital": {"name": lab.name, "address": lab.address, "city": lab.city, "state": "", "phone": lab.phone,
                     "email": lab.email},
        "patient": {"name": p.get_full_name() or "Patient", "patient_id": profile.patient_id if profile else None,
                    "phone": p.phone},
        "created_at": b.created_at,
        **bill_source(b.order),
    }
