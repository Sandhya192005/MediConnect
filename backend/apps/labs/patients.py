"""
The lab's Patients page (owner request 2026-12-15), like a hospital's Patient Management: one row per patient the
lab has worked for, with their tests, reports and payment; opening a patient shows the reports and bills together.

  GET /api/lab/patients/?q=&source=hospital|own    rows + counts {all, hospital, own}

A patient is in the list once the lab has an order or a bill for them, or has uploaded a report for them.
"Customers from Hospital" = at least one of their tests came through a hospital (a doctor there recommended it,
or the walk-in's prescription named a connected hospital); everyone else is the lab's own customer.
Only what the lab already sees elsewhere: name, patient ID, age, gender (never health details or contact data).
"""

from decimal import Decimal

from django.db.models import Prefetch
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsLab
from apps.records.models import MedicalRecord

from .models import LabBill, LabOrder, LabRecommendation

MAX_ROWS = 300


def lab_patients(lab) -> list[dict]:
    rows: dict[int, dict] = {}

    def row(user):
        if user.pk not in rows:
            profile = getattr(user, "patient_profile", None)
            rows[user.pk] = {
                "patient_id": profile.patient_id if profile else None, "name": user.get_full_name() or "Patient",
                "age": profile.age if profile else None,
                "gender": profile.get_gender_display() if profile and profile.gender else "",
                "tests": 0, "last_tests": [], "reports": 0, "hospitals": set(), "kinds": set(), "last_visit": None,
                "pending_amount": Decimal("0"), "paid_amount": Decimal("0"), "bills": 0, "in_progress": 0,
                "last_bill": None,  # the newest bill, for "Open bill" (2026-12-15)
            }
        return rows[user.pk]

    def seen(r, when):
        if when and (r["last_visit"] is None or when > r["last_visit"]):
            r["last_visit"] = when

    orders = (LabOrder.objects.filter(lab=lab).exclude(status=LabOrder.Status.CANCELLED)
              .select_related("patient__patient_profile", "referred_by_hospital")
              .prefetch_related("items", Prefetch("recommendations", queryset=LabRecommendation.objects.select_related("hospital"))))
    for o in orders:
        r = row(o.patient)
        r["tests"] += 1
        if not r["last_tests"]:  # orders come newest first
            r["last_tests"] = [i.name for i in o.items.all()]
        if o.status != LabOrder.Status.REPORT_READY:
            r["in_progress"] += 1
        hospital = o.referred_by_hospital or next((x.hospital for x in o.recommendations.all() if x.hospital_id), None)
        if hospital:
            r["hospitals"].add(hospital.name)
        r["kinds"].add("Walk-in" if o.source == LabOrder.Source.LAB else "Online")
        seen(r, o.created_at)

    for rec in (MedicalRecord.objects.filter(uploaded_by_provider=lab, hidden_for_provider=False)
                .select_related("patient__patient_profile")):
        r = row(rec.patient)
        r["reports"] += 1
        seen(r, rec.created_at)

    for b in LabBill.objects.filter(lab=lab).exclude(status=LabBill.Status.CANCELLED).select_related("patient__patient_profile"):
        r = row(b.patient)
        r["bills"] += 1
        if r["last_bill"] is None or (b.issued_on, b.id) > (r["last_bill"]["issued_on"], r["last_bill"]["id"]):
            r["last_bill"] = {"id": b.id, "number": b.number, "issued_on": b.issued_on}
        r["pending_amount" if b.status == LabBill.Status.PENDING else "paid_amount"] += b.total

    out = []
    for r in rows.values():
        hospitals = sorted(r.pop("hospitals"))
        kinds = r.pop("kinds")
        out.append({
            **r, "hospitals": hospitals, "source": "hospital" if hospitals else "own",
            "visit": " & ".join(sorted(kinds)) if kinds else "Report only",
            "payment": "pending" if r["pending_amount"] else "completed" if r["bills"] else None,
        })
    out.sort(key=lambda x: x["last_visit"].isoformat() if x["last_visit"] else "", reverse=True)
    return out


class LabPatientsView(APIView):
    permission_classes = [IsLab]

    def get(self, request):
        rows = lab_patients(request.provider)
        counts = {"all": len(rows), "hospital": sum(r["source"] == "hospital" for r in rows)}
        counts["own"] = counts["all"] - counts["hospital"]
        if (source := request.query_params.get("source")) in ("hospital", "own"):
            rows = [r for r in rows if r["source"] == source]
        if q := request.query_params.get("q", "").strip().lower():
            rows = [r for r in rows if q in r["name"].lower() or q == (r["patient_id"] or "").lower()
                    or any(q in h.lower() for h in r["hospitals"])]
        return Response({"counts": counts, "patients": rows[:MAX_ROWS]})
