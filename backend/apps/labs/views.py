"""
Lab tests and orders (owner request 2026-11-30, lab & pharmacy Step 3).

The lab's own side (IsLab, everything limited to request.provider):
  CRUD  /api/lab/tests/                           its catalog, with the values each test measures
  GET   /api/lab/orders/?status=&q=               its orders;  POST {patient_id, tests: [ids], notes}
  POST  /api/lab/orders/<id>/collect/ {collected_by?}   ordered → sample collected (gives the sample ID)
  POST  /api/lab/orders/<id>/process/                    → processing
  PUT   /api/lab/orders/<id>/results/ {results: [...]}   enter / correct the values
  POST  /api/lab/orders/<id>/ready/  (multipart: file, title?, verified_by?, notes?)   → report ready
  POST  /api/lab/orders/<id>/cancel/ {reason}

Patients and doctors (connected labs only):
  GET   /api/labs/?q=                              connected labs with their tests
  GET   /api/labs/orders/                          the patient's own orders / the orders a doctor placed
  POST  /api/labs/orders/ {lab, tests, notes} (patient) or {lab, tests, patient_id, notes} (doctor)
  POST  /api/labs/orders/<id>/cancel/              while the lab hasn't taken the sample yet
  GET   /api/labs/trends/                          the patient's own values over time, per value name
"""

from django.db import IntegrityError, transaction
from django.utils import timezone
from django.db.models import Prefetch, Q
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import PatientProfile
from apps.accounts.permissions import IsLab, role_required
from apps.providers.models import Provider
from apps.records.models import RecordAccess
from apps.records.services import log_access

from . import home, services
from .models import HomeCollection, LabOrder, LabOrderItem, LabResultValue, LabTest
from .serializers import LabOrderSerializer, LabTestSerializer, PublicLabTestSerializer


def _patient_by_id(patient_id):
    profile = (PatientProfile.objects.select_related("user")
               .filter(patient_id=str(patient_id or "").strip().upper(), user__role="patient", user__is_active=True).first())
    if profile is None:
        raise ValidationError({"patient_id": "No patient with this ID."})
    return profile.user


def _orders():
    return (LabOrder.objects.select_related("lab", "patient__patient_profile", "ordered_by", "collected_by",
                                            "verified_by", "report")
            .prefetch_related(Prefetch("items", queryset=LabOrderItem.objects.select_related("test")
                                       .prefetch_related("results", "test__parameters")),
                              Prefetch("home_visits", queryset=HomeCollection.objects.select_related("collector"))))


# ---------------- The lab's side ----------------

class LabTestViewSet(viewsets.ModelViewSet):
    serializer_class = LabTestSerializer
    permission_classes = [IsLab]

    def get_queryset(self):
        qs = self.request.provider.lab_tests.prefetch_related("parameters")
        if q := self.request.query_params.get("q", "").strip():
            qs = qs.filter(Q(name__icontains=q) | Q(code__iexact=q))
        if self.request.query_params.get("active") == "1":
            qs = qs.filter(is_active=True)
        return qs

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "lab": self.request.provider}

    def perform_create(self, serializer):
        self._save(serializer)

    def perform_update(self, serializer):
        self._save(serializer)

    def _save(self, serializer):
        try:
            serializer.save()
        except IntegrityError:  # e.g. two values swapped names in one edit
            raise ValidationError({"parameters": "Two values ended up with the same name. Save once more after renaming."})


class LabOrderViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    serializer_class = LabOrderSerializer
    permission_classes = [IsLab]

    def get_queryset(self):
        qs = _orders().filter(lab=self.request.provider)
        p = self.request.query_params
        if s := p.get("status"):
            qs = qs.filter(status__in=s.split(","))
        if q := p.get("q", "").strip():
            qs = qs.filter(Q(sample_id__iexact=q) | Q(patient__patient_profile__patient_id__iexact=q)
                           | Q(patient__first_name__icontains=q) | Q(patient__last_name__icontains=q))
        return qs

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "as_lab": True}

    def _out(self, order, code=200):
        return Response(LabOrderSerializer(_orders().get(pk=order.pk), context=self.get_serializer_context()).data,
                         status=code)

    def create(self, request):
        """A walk-in patient: the lab enters the patient ID and the tests."""
        lab = request.provider
        patient = _patient_by_id(request.data.get("patient_id"))
        order = services.create_order(lab=lab, patient=patient, source=LabOrder.Source.LAB, by=request.user,
                                      test_ids=request.data.get("tests"), notes=request.data.get("notes", ""))
        # The lab learned who the patient is from their ID: in the patient's access history, as in Step 2.
        log_access(viewer=request.user, patient=patient, hospital=None, action=RecordAccess.Action.VIEW_LIST,
                   place=lab.name)
        return self._out(order, 201)

    @action(detail=True, methods=["post"])
    def collect(self, request, pk=None):
        return self._out(services.collect_sample(int(pk), request.provider, request.data.get("collected_by")))

    @action(detail=True, methods=["post"])
    def process(self, request, pk=None):
        return self._out(services.start_processing(int(pk), request.provider))

    @action(detail=True, methods=["put"])
    def results(self, request, pk=None):
        return self._out(services.save_results(int(pk), request.provider, request.data.get("results")))

    @action(detail=True, methods=["post"], parser_classes=[MultiPartParser, FormParser, JSONParser])
    def ready(self, request, pk=None):
        return self._out(services.mark_ready(int(pk), request.provider, request=request, data=request.data))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        order = self.get_object()
        return self._out(services.cancel(order, by=request.user, reason=request.data.get("reason"), as_lab=True))

    @action(detail=True, methods=["post"], url_path="home-cancel")
    def home_cancel(self, request, pk=None):
        """The lab can't make the visit: the order stays open; the patient books another time or comes in."""
        order = self.get_object()
        visit = home.booked_visit(order)
        if visit is None:
            raise NotFound("This order has no booked home visit.")
        home.cancel_home(visit, reason=request.data.get("reason"), by_lab=True)
        return self._out(order)


class LabHomeHoursView(APIView):
    """GET / PUT {hours: [{weekday, start_time, end_time}]}: the lab's weekly home-collection hours."""

    permission_classes = [IsLab]

    def _out(self, lab):
        hours = [{"weekday": h.weekday, "start_time": h.start_time.strftime("%H:%M"), "end_time": h.end_time.strftime("%H:%M")}
                 for h in lab.collection_hours.all()]
        people = home.collectors(lab, timezone.localdate())
        return Response({"hours": hours,
                         "collectors": [{"id": p.id, "name": p.full_name, "kind": p.get_kind_display()} for p in people]})

    def get(self, request):
        return self._out(request.provider)

    def put(self, request):
        home.set_hours(request.provider, request.data.get("hours"))
        return self._out(request.provider)


class LabHomeVisitsView(APIView):
    """GET ?when=upcoming|past: the lab's home visits, with the order and the patient's address and phone."""

    permission_classes = [IsLab]

    def get(self, request):
        qs = (HomeCollection.objects.filter(order__lab=request.provider)
              .select_related("collector", "order__patient__patient_profile").prefetch_related("order__items"))
        now = timezone.now()
        if request.query_params.get("when") == "past":
            qs = qs.filter(Q(slot_start__lt=now) | ~Q(status=HomeCollection.Status.BOOKED)).order_by("-slot_start")
        else:
            qs = qs.filter(status=HomeCollection.Status.BOOKED, slot_start__gte=now - home.SLOT).order_by("slot_start")
        out = []
        for v in qs[:200]:
            o = v.order
            profile = getattr(o.patient, "patient_profile", None)
            out.append({"id": v.id, "order": o.id, "slot_start": v.slot_start, "slot_end": v.slot_end,
                        "status": v.status, "status_label": v.get_status_display(), "collector_name": v.collector.full_name,
                        "address": v.address, "phone": v.phone, "cancel_reason": v.cancel_reason,
                        "patient": {"name": o.patient.get_full_name() or o.patient.email,
                                    "patient_id": profile.patient_id if profile else None},
                        "tests": [i.name for i in o.items.all()], "order_status": o.status})
        return Response(out)


# ---------------- Patients and doctors ----------------

class ConnectedLabsView(APIView):
    """Connected labs (unconnected ones are invisible) and their active tests, for ordering."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        labs = (Provider.objects.filter(kind=Provider.Kind.LAB, is_approved=True).select_related("hospital")
                .prefetch_related(Prefetch("lab_tests", queryset=LabTest.objects.filter(is_active=True)))
                .order_by("name"))
        if q := request.query_params.get("q", "").strip():
            labs = labs.filter(Q(name__icontains=q) | Q(city__icontains=q) | Q(lab_tests__name__icontains=q)).distinct()
        return Response([
            {"id": lab.id, "name": lab.name, "city": lab.city, "address": lab.address, "phone": lab.phone,
             "hospital_name": lab.hospital.name if lab.hospital else None,
             "home_collection": lab.collection_hours.exists(),  # Step 4: it has home-collection hours
             "tests": PublicLabTestSerializer(lab.lab_tests.all(), many=True).data}
            for lab in labs[:50]
        ])


IsPatientOrDoctor = role_required("patient", "doctor")


class MyLabOrderViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """A patient's own orders, or the orders a doctor placed. Never anyone else's."""

    serializer_class = LabOrderSerializer
    permission_classes = [IsPatientOrDoctor]

    def get_queryset(self):
        user = self.request.user
        if user.role == "patient":
            return _orders().filter(patient=user)
        return _orders().filter(source=LabOrder.Source.DOCTOR, ordered_by=user)

    def create(self, request):
        user = request.user
        lab = Provider.objects.filter(pk=request.data.get("lab"), kind=Provider.Kind.LAB, is_approved=True).first()
        if lab is None:
            raise ValidationError({"lab": "Choose a lab on MediConnect."})
        if user.role == "patient":
            patient, source = user, LabOrder.Source.PATIENT
        else:
            patient, source = _patient_by_id(request.data.get("patient_id")), LabOrder.Source.DOCTOR
        visit = request.data.get("home") if user.role == "patient" else None
        with transaction.atomic():  # with a home visit: both or neither
            order = services.create_order(lab=lab, patient=patient, source=source, by=user,
                                          test_ids=request.data.get("tests"), notes=request.data.get("notes", ""))
            if isinstance(visit, dict):
                home.book_home(order, slot_start=visit.get("slot_start"), address=visit.get("address"),
                               phone=visit.get("phone"), by=user)
        return Response(LabOrderSerializer(_orders().get(pk=order.pk), context={"request": request}).data,
                        status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post", "delete"])
    def home(self, request, pk=None):
        """The patient books (POST {slot_start, address, phone}) or cancels (DELETE) the home visit."""
        order = self.get_object()
        if order.patient_id != request.user.id:
            raise ValidationError({"detail": "Only the patient can book or cancel a home visit."})
        if request.method == "DELETE":
            visit = home.booked_visit(order)
            if visit is None:
                raise NotFound("No home visit is booked for this order.")
            home.cancel_home(visit, by_lab=False)
        else:
            home.book_home(order, slot_start=request.data.get("slot_start"), address=request.data.get("address"),
                           phone=request.data.get("phone"), by=request.user)
        return Response(LabOrderSerializer(_orders().get(pk=order.pk), context={"request": request}).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        order = self.get_object()
        if not services.may_cancel(order, request.user):
            raise ValidationError({"detail": "The lab has already taken the sample: ask the lab to cancel it."})
        order = services.cancel(order, by=request.user, reason="", as_lab=False)
        return Response(LabOrderSerializer(_orders().get(pk=order.pk), context={"request": request}).data)


class MyTrendsView(APIView):
    """
    The patient's own measured values over time, one series per value name (e.g. "Fasting glucose"),
    from finished reports only. Each point keeps the range it was judged against.
    """

    permission_classes = [role_required("patient")]

    def get(self, request):
        rows = (LabResultValue.objects
                .filter(item__order__patient=request.user, item__order__status=LabOrder.Status.REPORT_READY)
                .select_related("item__order__lab").order_by("item__order__report_ready_at", "id"))
        series: dict[str, dict] = {}
        for r in rows:
            key = r.name.lower()
            s = series.setdefault(key, {"name": r.name, "unit": r.unit, "points": []})
            s["unit"] = r.unit or s["unit"]
            s["points"].append({"date": r.item.order.report_ready_at, "value": str(r.value), "flag": r.flag,
                                "normal_low": None if r.normal_low is None else str(r.normal_low),
                                "normal_high": None if r.normal_high is None else str(r.normal_high),
                                "test": r.item.name, "lab": r.item.order.lab.name})
        out = sorted(series.values(), key=lambda s: (-len(s["points"]), s["name"]))
        for s in out:
            last = s["points"][-1]
            s["latest"] = last
        return Response(out)


class HomeSlotsView(APIView):
    """GET /api/labs/<lab_id>/home-slots/?date=YYYY-MM-DD: free home-visit times at a connected lab."""

    permission_classes = [IsAuthenticated]

    def get(self, request, lab_id):
        from datetime import date

        lab = Provider.objects.filter(pk=lab_id, kind=Provider.Kind.LAB, is_approved=True).first()
        if lab is None:
            raise NotFound("No such lab on MediConnect.")
        try:
            day = date.fromisoformat(request.query_params.get("date", ""))
        except ValueError:
            raise ValidationError({"date": "Use a date like 2026-12-01."})
        return Response([{"start": s["start"], "end": s["end"]} for s in home.home_slots(lab, day) if s["free"] > 0])
