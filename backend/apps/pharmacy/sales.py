"""
Counter sales (owner request 2026-11-30, lab & pharmacy Step 7).

Selling takes stock FIRST-EXPIRY-FIRST-OUT: from the unexpired batch that expires soonest, then the next.
Integrity lives in PostgreSQL, like booking an appointment:
- one transaction for the whole sale;
- the pharmacy row is locked (one sale number at a time) and every batch it touches is locked
  (select_for_update), so two counters selling the last strip at once can't both get it: the second one
  waits, then sees the stock is gone and is refused;
- a batch's quantity can never go below zero (a database check), as a last guard.
Expired batches are never sold. Cancelling puts back exactly what each line took (SaleItemBatch).
"""

from decimal import Decimal

from django.db import transaction
from django.db.models import F
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.billing.models import PaymentSlip
from apps.billing.services import PAISA, money
from apps.providers.models import Provider

from .models import Medicine, Sale, SaleItem, SaleItemBatch, StockBatch

MAX_LINES = 40
METHOD_LABELS = dict(PaymentSlip.Method.choices)


def _prefix(p: Provider) -> str:
    import re

    words = re.findall(r"[A-Za-z0-9]+", p.name)
    return ("".join(w[0] for w in words)[:4] or "PH").upper()


def next_number(p: Provider, on) -> str:
    start = f"{_prefix(p)}-{on.year}-"
    last = Sale.objects.filter(pharmacy=p, number__startswith=start).order_by("-number").values_list("number", flat=True).first()
    n = int(last.rsplit("-", 1)[1]) + 1 if last else 1
    return f"{start}{n:04d}"


def _lines(pharmacy: Provider, rows):
    """[{medicine, quantity}] → [(Medicine, qty)], one row per medicine (repeats are added up)."""
    if not isinstance(rows, list) or not rows:
        raise ValidationError({"items": "Add at least one medicine."})
    if len(rows) > MAX_LINES:
        raise ValidationError({"items": f"At most {MAX_LINES} lines in one sale."})
    wanted: dict[int, int] = {}
    for n, row in enumerate(rows, 1):
        try:
            mid, qty = int(row.get("medicine")), int(row.get("quantity"))
        except (TypeError, ValueError, AttributeError):
            raise ValidationError({"items": f"Line {n}: choose a medicine and a whole number of units."})
        if not 1 <= qty <= 10000:
            raise ValidationError({"items": f"Line {n}: the quantity must be 1 to 10000."})
        wanted[mid] = wanted.get(mid, 0) + qty
    meds = {m.id: m for m in Medicine.objects.filter(pharmacy=pharmacy, id__in=wanted)}
    if len(meds) != len(wanted):
        raise ValidationError({"items": "Some of these medicines aren't in your list."})
    for m in meds.values():
        if not m.is_active:
            raise ValidationError({"items": f"{m} is switched off (not stocked)."})
    return [(meds[mid], qty) for mid, qty in wanted.items()]


def sell(pharmacy: Provider, user, data) -> Sale:
    method = str(data.get("method") or "")
    if method not in METHOD_LABELS:
        raise ValidationError({"method": "Choose how it was paid: cash, card, UPI, insurance or other."})
    lines = _lines(pharmacy, data.get("items"))
    rx_note = " ".join(str(data.get("rx_note") or "").split())[:300]
    patient = data.get("_patient")  # found by the view from the patient ID, if one was given
    prescription = data.get("_prescription")  # Step 8: checked by the view (the patient's, visible to pharmacies)
    if prescription is not None:
        if patient is not None and patient.pk != prescription.patient_id:
            raise ValidationError({"prescription": "That prescription belongs to another patient."})
        patient = prescription.patient
    if any(m.prescription_required for m, _ in lines) and prescription is None and len(rx_note) < 3:
        names = ", ".join(str(m) for m, _ in lines if m.prescription_required)
        raise ValidationError({"rx_note": f"{names} needs a prescription: link the patient's prescription, "
                                          "or write whose prescription you saw (doctor, date)."})
    today = timezone.localdate()

    with transaction.atomic():
        Provider.objects.select_for_update().get(pk=pharmacy.pk)
        sale = Sale(pharmacy=pharmacy, patient=patient, sold_by=user, method=method, rx_note=rx_note, prescription=prescription,
                    rx_hospital_id=prescription.issued_by_hospital_id if prescription else None,
                    customer_name=" ".join(str(data.get("customer_name") or "").split())[:120],
                    customer_phone=" ".join(str(data.get("customer_phone") or "").split())[:20],
                    customer_address=" ".join(str(data.get("customer_address") or "").split())[:300],
                    notes=" ".join(str(data.get("notes") or "").split())[:300], subtotal=0, total=0)
        plan = []
        for med, qty in lines:
            batches = list(StockBatch.objects.select_for_update()
                           .filter(medicine=med, quantity__gt=0, expiry_date__gte=today).order_by("expiry_date", "id"))
            have = sum(b.quantity for b in batches)
            if have < qty:
                raise ValidationError({"items": f"Only {have} {med.unit}{'' if have == 1 else 's'} of {med} in stock (unexpired)."})
            taken, left = [], qty
            for b in batches:
                if left == 0:
                    break
                n = min(left, b.quantity)
                taken.append((b, n))
                left -= n
            plan.append((med, qty, taken))
        sale.subtotal = sum((m.sale_price * q for m, q, _ in plan), Decimal("0")).quantize(PAISA)
        sale.discount = money(data.get("discount", 0), "discount")
        if sale.discount > sale.subtotal:
            raise ValidationError({"discount": "The discount can't be more than the bill."})
        sale.total = sale.subtotal - sale.discount
        sale.number = next_number(pharmacy, today)
        sale.save()
        for med, qty, taken in plan:
            item = SaleItem.objects.create(
                sale=sale, medicine=med, quantity=qty, unit_price=med.sale_price,
                amount=(med.sale_price * qty).quantize(PAISA), prescription_required=med.prescription_required,
                name=f"{med} ({med.get_form_display()})")
            for b, n in taken:
                StockBatch.objects.filter(pk=b.pk).update(quantity=F("quantity") - n)  # the DB check stops below zero
                SaleItemBatch.objects.create(item=item, batch=b, quantity=n)
    if patient is not None:
        _tell_patient(sale)
    return sale


def cancel(sale: Sale, reason: str) -> Sale:
    reason = " ".join(str(reason or "").split())[:300]
    if not reason:
        raise ValidationError({"reason": "Say why (e.g. returned unopened, billed by mistake)."})
    with transaction.atomic():
        sale = Sale.objects.select_for_update().get(pk=sale.pk)
        if sale.status != Sale.Status.COMPLETED:
            raise ValidationError({"detail": "This sale is already cancelled."})
        for t in SaleItemBatch.objects.filter(item__sale=sale).select_related("batch"):
            StockBatch.objects.filter(pk=t.batch_id).update(quantity=F("quantity") + t.quantity)
        sale.status, sale.cancel_reason, sale.cancelled_at = Sale.Status.CANCELLED, reason, timezone.now()
        sale.save()
    return sale


def _tell_patient(sale: Sale) -> None:
    from apps.notifications.realtime import create_notification

    amount = f"₹{sale.total:,.2f}".replace(".00", "")
    transaction.on_commit(lambda: create_notification(
        sale.patient, "pharmacy_bill", "Pharmacy bill", f"{sale.pharmacy.name}: {sale.number}, {amount} (paid).",
        f"/patient/payments/pharmacy/{sale.id}"))


def _doctor_name(rx) -> str:
    """The doctor who added the prescription, as "Dr. First Last" (empty when there is none)."""
    user = rx.uploaded_by if rx is not None else None
    if user is None or user.role != "doctor":
        return ""
    return f"Dr. {user.get_full_name() or user.email}"


def sale_data(s: Sale) -> dict:
    """The hospital slip's shape (billing.views.slip_data), so the slip page shows and prints it."""
    p = s.patient
    profile = getattr(p, "patient_profile", None) if p else None
    shop = s.pharmacy
    paid = s.status == Sale.Status.COMPLETED
    return {
        "id": s.id, "number": s.number, "issued_on": timezone.localtime(s.sold_at).date(), "sold_at": s.sold_at,
        "status": "completed" if paid else "cancelled", "status_label": s.get_status_display(),
        "items": [{"description": i.name, "quantity": i.quantity, "unit_price": i.unit_price, "amount": i.amount,
                   "prescription_required": i.prescription_required,
                   "batches": [{"batch_no": t.batch.batch_no, "expiry_date": t.batch.expiry_date, "quantity": t.quantity}
                               for t in i.taken.all()]}
                  for i in s.items.all()],
        "subtotal": s.subtotal, "discount": s.discount, "total": s.total,
        "notes": "; ".join(x for x in (
            s.prescription_id and s.prescription and f"Prescription: {s.prescription.title}"
            + (f" ({s.prescription.record_date:%d %b %Y})" if s.prescription.record_date else ""),
            s.rx_note and f"Prescription: {s.rx_note}", s.notes) if x),
        "prescription": s.prescription_id,
        "method": s.method, "method_label": METHOD_LABELS.get(s.method, ""),
        "paid_on": timezone.localtime(s.sold_at).date() if paid else None,
        "reopen_reason": "", "cancel_reason": s.cancel_reason, "appointment": None, "visit": None,
        "hospital": {"name": shop.name, "address": shop.address, "city": shop.city, "state": "", "phone": shop.phone,
                     "email": shop.email},
        "patient": {"name": (p.get_full_name() if p else "") or s.customer_name or "Walk-in customer",
                    "patient_id": profile.patient_id if profile else None,
                    "phone": s.customer_phone or (p.phone if p else ""), "address": s.customer_address},
        # Where the customer came from (owner request 2026-12-14): a sale on a prescription from a hospital or
        # its doctors is a "Customer from Hospital"; every other sale is the pharmacy's own customer.
        "source": "hospital" if s.rx_hospital_id else "own",
        "rx_hospital": s.rx_hospital.name if s.rx_hospital_id and s.rx_hospital else None,
        "rx_doctor": _doctor_name(s.prescription),
        "rx_title": s.prescription.title if s.prescription_id and s.prescription else "",
        "rx_date": s.prescription.record_date if s.prescription_id and s.prescription else None,
        "rx_note": s.rx_note,
        "created_at": s.sold_at,
    }


# ---- Daily stock alerts (Celery Beat, every morning) ----

def stock_alert_text(pharmacy: Provider) -> str | None:
    """One short summary of what needs attention, or None when all is well."""
    from datetime import timedelta

    from django.db.models import Sum

    from .views import with_stock

    today = timezone.localdate()
    meds = with_stock(pharmacy.medicines.filter(is_active=True))
    low = list(meds.filter(stock__lte=F("reorder_level")).order_by("stock", "brand_name"))
    out = [m for m in low if m.stock == 0]
    batches = StockBatch.objects.filter(medicine__pharmacy=pharmacy, quantity__gt=0)
    exp30 = batches.filter(expiry_date__gte=today, expiry_date__lte=today + timedelta(days=30))
    exp90 = batches.filter(expiry_date__gt=today + timedelta(days=30), expiry_date__lte=today + timedelta(days=90))
    expired_units = batches.filter(expiry_date__lt=today).aggregate(n=Sum("quantity"))["n"] or 0
    parts = []
    if low:
        names = ", ".join(str(m) for m in low[:4]) + (f" and {len(low) - 4} more" if len(low) > 4 else "")
        parts.append(f"{len(low)} low on stock ({len(out)} out): {names}.")
    if exp30.exists():
        parts.append(f"{exp30.count()} batch{'es' if exp30.count() != 1 else ''} expire within 30 days.")
    if exp90.exists():
        parts.append(f"{exp90.count()} more within 90 days.")
    if expired_units:
        parts.append(f"{expired_units} expired units to take off the shelf.")
    return " ".join(parts) or None
