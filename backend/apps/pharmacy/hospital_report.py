"""
A connected hospital's patients at a pharmacy (owner request 2026-12-01, connections phase 3).

Only sales filled against a prescription that comes from that hospital (Sale.rx_hospital, saved at the sale from
MedicalRecord.issued_by_hospital: the hospital's own upload, or one of its doctors' prescriptions). Sales without
a prescription, and other hospitals' prescriptions, are never included. A sale stays in the report if its
prescription is deleted; the prescription itself is shown only to a side that may still see it
(records_visible_to), else it is null.

Both sides see the orders, patients, medicines, prescriptions, payment status and total sales. Profit is
the pharmacy's own: it's in the report only for the pharmacy (owner decision: profit stays private).
Profit = what was charged − the purchase price of the batch each unit came from (first to expire first),
less discounts; units whose batch has no purchase price are left out and counted, never guessed.
"""

from decimal import Decimal

from django.db.models import Prefetch

from apps.records.serializers import MedicalRecordSerializer
from apps.records.services import records_visible_to

from .customers import customer_key
from .models import Sale, SaleItem, SaleItemBatch

ZERO = Decimal("0")


def hospital_sales(pharmacy, hospital):
    return (Sale.objects.filter(pharmacy=pharmacy, rx_hospital=hospital)
            .select_related("patient__patient_profile", "prescription__patient", "prescription__uploaded_by", "prescription__issued_by_hospital",
                            "prescription__uploaded_by_hospital", "prescription__uploaded_by_provider")
            .prefetch_related(Prefetch("items", queryset=SaleItem.objects.prefetch_related(
                Prefetch("taken", queryset=SaleItemBatch.objects.select_related("batch")))))
            .order_by("-sold_at", "-id"))


def _profit(sale) -> tuple[Decimal, int]:
    """(profit on the units whose cost is known, less the sale's discount; units without a purchase price)."""
    profit, unknown = ZERO, 0
    for item in sale.items.all():
        for t in item.taken.all():
            if t.batch.purchase_price is None:
                unknown += t.quantity
            else:
                profit += t.quantity * (item.unit_price - t.batch.purchase_price)
    return profit - (sale.discount or ZERO), unknown


def report(link, *, for_pharmacy: bool, request) -> dict:
    sales = list(hospital_sales(link.provider, link.hospital))
    done = [s for s in sales if s.status == Sale.Status.COMPLETED]
    # The prescriptions this viewer may still see (a patient or hospital may have removed theirs since).
    patients = {s.prescription.patient for s in sales if s.prescription}
    rx_ids = [s.prescription_id for s in sales if s.prescription_id]
    visible = {pk for p in patients
               for pk in records_visible_to(request.user, p).filter(pk__in=rx_ids).values_list("pk", flat=True)}
    orders = []
    for s in sales:
        profile = getattr(s.patient, "patient_profile", None) if s.patient else None
        row = {
            "id": s.id, "number": s.number, "sold_at": s.sold_at,
            "payment_status": "completed" if s.status == Sale.Status.COMPLETED else "cancelled",
            "payment_status_label": "Completed" if s.status == Sale.Status.COMPLETED else "Cancelled",
            "method": s.method, "total": str(s.total), "discount": str(s.discount),
            # key/age/gender/phone/address (2026-12-16): the hospital opens each of its customers, like Patient
            # Management. Phone and address as the counter typed them, else the patient's own.
            "patient": {"name": (s.patient.get_full_name() if s.patient else "") or s.customer_name or "Patient",
                        "patient_id": profile.patient_id if profile else None, "key": customer_key(s),
                        "age": profile.age if profile else None,
                        "gender": profile.get_gender_display() if profile and profile.gender else "",
                        "phone": s.customer_phone or (s.patient.phone if s.patient else ""),
                        "address": s.customer_address or (profile.address if profile else "")},
            "medicines": [{"name": i.name, "quantity": i.quantity, "unit_price": str(i.unit_price), "amount": str(i.amount)}
                          for i in s.items.all()],
            "prescription": (MedicalRecordSerializer(s.prescription, context={"request": request}).data
                             if s.prescription_id in visible else None),
            "cancel_reason": s.cancel_reason,
        }
        if for_pharmacy and s.status == Sale.Status.COMPLETED:
            p, unknown = _profit(s)
            row["profit"], row["units_without_cost"] = str(p), unknown
        orders.append(row)

    totals = {
        "orders": len(done), "cancelled": len(sales) - len(done),
        "patients": len({s.patient_id or f"walk-in {s.id}" for s in done}),
        "medicines_sold": sum(i.quantity for s in done for i in s.items.all()),
        "sales_total": str(sum((s.total for s in done), ZERO)),
    }
    if for_pharmacy:
        profits = [_profit(s) for s in done]
        totals["profit"] = str(sum((p for p, _ in profits), ZERO))
        totals["units_without_cost"] = sum(u for _, u in profits)
    return {"totals": totals, "orders": orders}
