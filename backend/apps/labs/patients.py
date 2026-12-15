"""
The lab's Patients page (owner request 2026-12-15), like a hospital's Patient Management: one row per patient the
lab has worked for, with their tests, reports and payment; opening a patient shows the reports and bills together.

  GET  /api/lab/patients/?q=&source=hospital|own    rows + counts {all, hospital, own}
  POST /api/lab/patients/ {first_name, phone, last_name?, address?, email?, date_of_birth?, gender?}
       "Patient without ID" (2026-12-15): a MediConnect patient account without a password, like a hospital's
       New patient; the lab gets the new patient ID and continues with Add report and bill.

A patient is in the list once the lab has an order or a bill for them, has uploaded a report for them, or has
added them (LabPatient: the phone and address the lab's counter collected, 2026-12-15).
"Customers from Hospital" = at least one of their tests came through a hospital (a doctor there recommended it,
or the walk-in's prescription named a connected hospital); everyone else is the lab's own customer.
Name, patient ID, age and gender, plus the phone and address the lab collected (owner decision 2026-12-15; else a
home visit's, else the account's phone). Never health details.
"""

from decimal import Decimal

import uuid

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Prefetch
from rest_framework import serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import NO_EMAIL_DOMAIN, PatientProfile
from apps.accounts.permissions import IsLab
from apps.records.models import MedicalRecord, RecordAccess
from apps.records.services import log_access
from apps.staff.patients import NewPatientSerializer

from .models import HomeCollection, LabBill, LabOrder, LabPatient, LabRecommendation

User = get_user_model()

MAX_ROWS = 300


def remember(lab, patient, *, phone="", address="", by=None) -> None:
    """Keep the phone and address the counter typed (blank answers don't wipe what's there)."""
    phone, address = " ".join(str(phone or "").split())[:20], " ".join(str(address or "").split())[:300]
    row, created = LabPatient.objects.get_or_create(lab=lab, patient=patient, defaults={
        "phone": phone, "address": address, "added_by": by})
    if not created and ((phone and phone != row.phone) or (address and address != row.address)):
        row.phone, row.address = phone or row.phone, address or row.address
        row.save(update_fields=["phone", "address", "updated_at"])


def contact(lab, patient) -> dict:
    """The phone and address the lab has for a patient: its own, else a home visit's, else the patient's own (account phone, profile address)."""
    row = LabPatient.objects.filter(lab=lab, patient=patient).first()
    visit = (HomeCollection.objects.filter(order__lab=lab, order__patient=patient).order_by("-slot_start").first())
    return {"phone": (row and row.phone) or (visit and visit.phone) or patient.phone or "",
            "address": (row and row.address) or (visit and visit.address) or _profile_address(patient),
            "added_by_lab": bool(row and row.created_account)}


def _profile_address(user) -> str:
    profile = getattr(user, "patient_profile", None)
    return profile.address if profile else ""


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
                "phone": "", "address": "", "added_by_lab": False, "account_phone": user.phone or "",
                "account_address": profile.address if profile else "",
                "visit_phone": "", "visit_address": "",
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

    for lp in LabPatient.objects.filter(lab=lab).select_related("patient__patient_profile"):
        r = row(lp.patient)
        r["phone"], r["address"], r["added_by_lab"] = lp.phone, lp.address, lp.created_account
        seen(r, lp.created_at)

    for v in HomeCollection.objects.filter(order__lab=lab).select_related("order").order_by("slot_start"):
        r = rows.get(v.order.patient_id)
        if r is not None:  # the newest visit wins, unless the counter typed something
            r["visit_phone"], r["visit_address"] = v.phone, v.address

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
        account_phone, visit_phone, visit_address = r.pop("account_phone"), r.pop("visit_phone"), r.pop("visit_address")
        account_address = r.pop("account_address")
        r["phone"] = r["phone"] or visit_phone or account_phone
        r["address"] = r["address"] or visit_address or account_address
        out.append({
            **r, "hospitals": hospitals, "source": "hospital" if hospitals else "own",
            "visit": " & ".join(sorted(kinds)) if kinds else ("Added by you" if r["added_by_lab"] else "Report only"),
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
            digits = "".join(c for c in q if c.isdigit())
            rows = [r for r in rows if q in r["name"].lower() or q == (r["patient_id"] or "").lower()
                    or any(q in h.lower() for h in r["hospitals"]) or q in r["address"].lower()
                    or (len(digits) >= 4 and digits in "".join(c for c in r["phone"] if c.isdigit()))]
        return Response({"counts": counts, "patients": rows[:MAX_ROWS]})

    def post(self, request):
        """Patient without ID: create the account (no password) and put them on this lab's list."""
        s = NewLabPatientSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        with transaction.atomic():
            email = d["email"] or f"patient-{uuid.uuid4().hex[:16]}@{NO_EMAIL_DOMAIN}"
            user = User.objects.create_user(email, None, role="patient", first_name=d["first_name"],
                                            last_name=" ".join(d["last_name"].split()), phone=d["phone"])  # no password
            profile = PatientProfile.for_user(user)
            profile.date_of_birth, profile.gender, profile.address = d["date_of_birth"], d["gender"], d["address"]
            profile.save(update_fields=["date_of_birth", "gender", "address"])
            LabPatient.objects.create(lab=request.provider, patient=user, phone=d["phone"], address=d["address"],
                                      created_account=True, added_by=request.user)
        log_access(viewer=request.user, patient=user, hospital=None, action=RecordAccess.Action.VIEW_LIST,
                   place=request.provider.name)
        return Response({"patient_id": profile.patient_id}, status=status.HTTP_201_CREATED)


class NewLabPatientSerializer(NewPatientSerializer):
    address = serializers.CharField(max_length=300, required=False, allow_blank=True, default="")

    def validate_address(self, v):
        return " ".join(v.split())
