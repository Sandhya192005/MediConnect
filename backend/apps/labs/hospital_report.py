"""
A connected hospital's referred patients at a lab (owner request 2026-12-01, connections phase 4).

"Referred by the hospital" = an order the patient booked from a test recommendation made by a doctor of that
hospital (LabRecommendation.hospital, saved when it was made: phase 2), or a walk-in whose prescription names the
hospital, as the lab recorded it at its counter (LabOrder.referred_by_hospital, 2026-12-02; `referral` keeps the
two apart). Other walk-ins, orders patients booked on their own, and other hospitals' referrals are never included.

Both sides see the test requests, patients, tests, test status (In Progress / Completed / Cancelled), payment
status (from the order's live lab bill: Pending / Completed, or no bill yet), the reports and the total
revenue (what the bills add up to). The money detail is the lab's own: labs record no cost per test, so
(owner decision) the lab's figures come from its bills: Received (paid bills) and Pending (unpaid bills).
"""

from decimal import Decimal

from django.db.models import Prefetch, Q

from apps.records.serializers import MedicalRecordSerializer

from .models import LabBill, LabOrder, LabOrderItem, LabRecommendation

ZERO = Decimal("0")
S = LabOrder.Status
IN_PROGRESS = (S.ORDERED, S.SAMPLE_COLLECTED, S.PROCESSING)


def hospital_orders(lab, hospital):
    return (LabOrder.objects.filter(Q(recommendations__hospital=hospital) | Q(referred_by_hospital=hospital), lab=lab).distinct()
            .select_related("patient__patient_profile", "report__uploaded_by_provider", "report__issued_by_hospital")
            .prefetch_related(Prefetch("items", queryset=LabOrderItem.objects.order_by("id")),
                              Prefetch("bills", queryset=LabBill.objects.exclude(status=LabBill.Status.CANCELLED)),
                              Prefetch("recommendations", queryset=LabRecommendation.objects.select_related("doctor")))
            .order_by("-created_at", "-id"))


def _test_status(o) -> tuple[str, str]:
    if o.status == S.REPORT_READY:
        return "completed", "Completed"
    if o.status == S.CANCELLED:
        return "cancelled", "Cancelled"
    return "in_progress", "In Progress"


def report(link, *, for_lab: bool, request) -> dict:
    from .patients import contact

    orders = list(hospital_orders(link.provider, link.hospital))
    rows, billed, received, pending = [], ZERO, ZERO, ZERO
    contacts = {}  # the phone and address the lab has (owner request 2026-12-16: the hospital sees them too)
    for o in orders:
        profile = getattr(o.patient, "patient_profile", None)
        if o.patient_id not in contacts:
            c = contact(link.provider, o.patient)
            contacts[o.patient_id] = {"phone": c["phone"], "address": c["address"]}
        bill = next(iter(o.bills.all()), None)  # at most one live bill per order (a database rule)
        rec = next((r for r in o.recommendations.all() if r.hospital_id == link.hospital_id), None)
        status, status_label = _test_status(o)
        # The report, when the viewer may still open it (the lab keeps its copy; the hospital sees what the patient keeps).
        rep = o.report
        visible = rep is not None and (not rep.hidden_for_provider if for_lab else not rep.hidden_for_patient)
        rows.append({
            "id": o.id, "created_at": o.created_at, "sample_id": o.sample_id,
            "patient": {"name": o.patient.get_full_name() or "Patient", "patient_id": profile.patient_id if profile else None,
                        "age": profile.age if profile else None,
                        "gender": profile.get_gender_display() if profile and profile.gender else "",
                        **contacts[o.patient_id]},
            "tests": [{"name": i.name, "price": str(i.price)} for i in o.items.all()],
            "test_status": status, "test_status_label": status_label, "step_label": o.get_status_display(),
            "report_ready_at": o.report_ready_at, "cancel_reason": o.cancel_reason,
            "payment_status": bill.status if bill else "none",
            "payment_status_label": bill.get_status_display() if bill else "No bill yet",
            "bill": {"id": bill.id, "number": bill.number, "total": str(bill.total), "issued_on": bill.issued_on} if bill else None,
            "referral": "recommendation" if rec else "prescription",
            "recommended_by": f"Dr. {rec.doctor.get_full_name()}" if rec and rec.doctor else None,
            "recommended_on": rec.created_at if rec else None,
            "report": MedicalRecordSerializer(rep, context={"request": request}).data if visible else None,
        })
        if bill and o.status != S.CANCELLED:
            billed += bill.total
            if bill.status == LabBill.Status.COMPLETED:
                received += bill.total
            else:
                pending += bill.total

    live = [o for o in orders if o.status != S.CANCELLED]
    totals = {
        "requests": len(live), "in_progress": sum(o.status in IN_PROGRESS for o in orders),
        "completed": sum(o.status == S.REPORT_READY for o in orders), "cancelled": len(orders) - len(live),
        "patients": len({o.patient_id for o in live}), "tests": sum(len(o.items.all()) for o in live),
        "revenue": str(billed),
    }
    if for_lab:
        totals["received"], totals["pending"] = str(received), str(pending)
    return {"totals": totals, "orders": rows}
