"""
Doctor-recommended lab tests (owner decision 2026-12-01, "option 2").

In real life the doctor writes "take these tests" and the patient goes to a lab of their choice. So a doctor
no longer places a lab order: they recommend tests, and the patient books them at any lab (its page in Pharmacies & Labs).

  GET   /api/labs/recommendations/                 doctor: the ones they wrote; patient: their own
  POST  /api/labs/recommendations/ {patient_id, tests: [names], notes, place?}      doctor only; place (2026-12-22)
        "hospital" (default: the doctor's hospital, which gets the lab's profit share) or "clinic" (own clinic: none)
  POST  /api/labs/recommendations/<id>/close/ {note?}   doctor withdraws, or the patient had it done elsewhere
  GET   /api/labs/test-names/?q=                   test names labs on MediConnect offer (the doctor's suggestions)

Booking one: the patient's POST /api/labs/orders/ takes {recommendation: <id>} (link_order below).
"""

from django.db import transaction
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import role_required
from apps.providers.models import Provider

from .models import LabOrder, LabRecommendation, LabTest
from .services import _notify

MAX_TESTS = 20
R = LabRecommendation.Status


def doctor_name(user) -> str:
    return f"Dr. {user.get_full_name() or user.email}" if user else "Your doctor"


def clean_tests(raw) -> list[str]:
    if not isinstance(raw, list):
        raise ValidationError({"tests": "Name at least one test."})
    names, seen = [], set()
    for x in raw:
        name = " ".join(str(x or "").split())[:120]
        if name and name.lower() not in seen:
            seen.add(name.lower())
            names.append(name)
    if not names:
        raise ValidationError({"tests": "Name at least one test."})
    if len(names) > MAX_TESTS:
        raise ValidationError({"tests": f"At most {MAX_TESTS} tests at once."})
    return names


def recommend(*, doctor, patient, tests, notes="", place="hospital") -> LabRecommendation:
    names = clean_tests(tests)
    notes = str(notes or "").strip()
    if len(notes) > 500:
        raise ValidationError({"notes": "Keep the note under 500 characters."})
    if place not in ("hospital", "clinic"):
        raise ValidationError({"place": "Choose your hospital or your own clinic."})
    from apps.records.services import staff_hospital

    # Written at the doctor's own clinic (owner request 2026-12-22): no hospital, so no hospital share.
    rec = LabRecommendation.objects.create(doctor=doctor, patient=patient, tests=names, notes=notes,
                                           hospital=staff_hospital(doctor) if place == "hospital" else None)
    _notify([patient], "lab_recommended", "Tests recommended",
            f"{doctor_name(doctor)} recommends: {', '.join(names)}. Find a lab in Pharmacies & Labs to book them.", f"/patient/lab-tests#lab-rec-{rec.id}")
    return rec


def link_order(rec_id, *, patient, order: LabOrder) -> None:
    """The patient booked an open recommendation: link the order and tell the doctor. Inside the order's transaction."""
    rec = LabRecommendation.objects.select_for_update().filter(pk=rec_id, patient=patient).first()
    if rec is None:
        raise ValidationError({"recommendation": "This recommendation isn't yours."})
    if rec.status != R.OPEN:
        raise ValidationError({"recommendation": "This recommendation is already booked or closed."})
    rec.order, rec.status = order, R.BOOKED
    rec.save(update_fields=["order", "status", "updated_at"])
    if not order.notes and rec.doctor:
        order.notes = f"Recommended by {doctor_name(rec.doctor)}"[:500]
        order.save(update_fields=["notes"])
    # Doctors get no lab notifications (owner decision 2026-12-15: in India the doctor isn't told about a patient's
    # lab work); the doctor can still look at the status on Patient Prescription & Tests.


class LabRecommendationSerializer(serializers.ModelSerializer):
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    doctor_name = serializers.SerializerMethodField()
    hospital_name = serializers.CharField(source="hospital.name", read_only=True, default=None)
    patient = serializers.SerializerMethodField()
    order = serializers.SerializerMethodField()

    class Meta:
        model = LabRecommendation
        fields = ["id", "tests", "notes", "status", "status_label", "doctor_name", "hospital_name", "patient", "order",
                  "closed_note", "created_at", "updated_at"]

    def get_doctor_name(self, r):
        return doctor_name(r.doctor)

    def get_patient(self, r):
        profile = getattr(r.patient, "patient_profile", None)
        return {"name": r.patient.get_full_name() or "Patient", "patient_id": profile.patient_id if profile else None}

    def get_order(self, r):
        o = r.order
        if o is None:
            return None
        return {"id": o.id, "lab_name": o.lab.name, "status": o.status, "status_label": o.get_status_display(),
                "tests": [i.name for i in o.items.all()], "report_ready_at": o.report_ready_at}


class LabRecommendationViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    serializer_class = LabRecommendationSerializer
    permission_classes = [role_required("patient", "doctor")]

    def get_queryset(self):
        user = self.request.user
        qs = (LabRecommendation.objects.select_related("doctor", "hospital", "patient__patient_profile", "order__lab")
              .prefetch_related("order__items"))
        return qs.filter(patient=user) if user.role == "patient" else qs.filter(doctor=user)

    def create(self, request):
        if request.user.role != "doctor":
            raise ValidationError({"detail": "Only a doctor recommends tests. Book them yourself at a lab in Pharmacies & Labs."})
        from .views import _patient_by_id

        rec = recommend(doctor=request.user, patient=_patient_by_id(request.data.get("patient_id")),
                        tests=request.data.get("tests"), notes=request.data.get("notes", ""),
                        place=str(request.data.get("place") or "hospital"))
        return Response(self.get_serializer(self.get_queryset().get(pk=rec.pk)).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        """The doctor withdraws it, or the patient says it was done elsewhere / isn't needed. Only while open."""
        note = str(request.data.get("note", "")).strip()[:200]
        with transaction.atomic():
            rec = self.get_queryset().select_for_update(of=("self",)).filter(pk=pk).first()
            if rec is None:
                from rest_framework.exceptions import NotFound

                raise NotFound()
            if rec.status != R.OPEN:
                raise ValidationError({"detail": "Only an open recommendation can be closed."})
            rec.status = R.CLOSED
            rec.closed_note = note or ("Withdrawn by the doctor" if request.user.role == "doctor" else "Done elsewhere or not needed")
            rec.save(update_fields=["status", "closed_note", "updated_at"])
        # No notification to the doctor when the patient closes it (owner decision 2026-12-15).
        return Response(self.get_serializer(self.get_queryset().get(pk=rec.pk)).data)


class TestNamesView(APIView):
    """Names of the tests connected labs offer: suggestions for the doctor (any name may still be typed)."""

    permission_classes = [role_required("doctor")]

    def get(self, request):
        qs = LabTest.objects.filter(is_active=True, lab__is_approved=True, lab__kind=Provider.Kind.LAB)
        if q := request.query_params.get("q", "").strip():
            qs = qs.filter(name__icontains=q)
        seen, names = set(), []
        for n in qs.order_by("name").values_list("name", flat=True):
            if n.lower() not in seen:
                seen.add(n.lower())
                names.append(n)
            if len(names) >= 200:
                break
        return Response(names)
