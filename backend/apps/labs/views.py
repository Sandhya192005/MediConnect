"""
Lab Tests and orders (owner request 2026-11-30, lab & pharmacy Step 3).

The lab's own side (IsLab, everything limited to request.provider):
  CRUD  /api/lab/tests/                           its catalog, with the values each test measures
  GET   /api/lab/orders/?status=&q=               its orders;  POST {patient_id, tests: [ids], notes, hospital?}
  POST  /api/lab/orders/<id>/collect/ {collected_by?}   ordered → sample collected (gives the sample ID)
  POST  /api/lab/orders/<id>/process/                    → processing
  PUT   /api/lab/orders/<id>/results/ {results: [...]}   enter / correct the values
  POST  /api/lab/orders/<id>/ready/  (multipart: file, title?, verified_by?, notes?)   → report ready
  POST  /api/lab/orders/<id>/cancel/ {reason}

Patients and doctors (connected labs only):
  GET   /api/labs/?q=                              connected labs with their tests
  GET   /api/labs/orders/                          the patient's own orders / for a doctor: orders from their
                                                   recommendations (and the orders doctors placed before 2026-12-01)
  POST  /api/labs/orders/ {lab, tests, notes, recommendation?}   patients only: doctors recommend tests
                                                   instead (recommend.py, owner decision 2026-12-01)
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

from . import home, recommend, services
from .models import HomeCollection, LabOrder, LabOrderItem, LabResultValue, LabTest
from .serializers import LabOrderSerializer, LabTestSerializer, PublicLabTestSerializer


def _patient_by_id(patient_id):
    profile = (PatientProfile.objects.select_related("user")
               .filter(patient_id=str(patient_id or "").strip().upper(), user__role="patient", user__is_active=True).first())
    if profile is None:
        raise ValidationError({"patient_id": "No patient with this ID."})
    return profile.user


def _orders():
    return (LabOrder.objects.select_related("lab", "referred_by_hospital", "patient__patient_profile", "ordered_by", "collected_by",
                                            "verified_by", "report")
            .prefetch_related(Prefetch("items", queryset=LabOrderItem.objects.select_related("test")
                                       .prefetch_related("results", "test__parameters")),
                              Prefetch("home_visits", queryset=HomeCollection.objects.select_related("collector")),
                              "bills"))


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


# An order from a hospital's customer (owner request 2026-12-16): a doctor's recommendation, or a walk-in's
# prescription naming a connected hospital. The same rule as the bills' "Customers from Hospital" (FROM_HOSPITAL).
ORDER_FROM_HOSPITAL = Q(referred_by_hospital__isnull=False) | Q(recommendations__hospital__isnull=False)


def by_source(qs, source: str):
    """?source=hospital|own on a LabOrder queryset (anything else: all)."""
    if source not in ("hospital", "own"):
        return qs
    ids = qs.filter(ORDER_FROM_HOSPITAL).values("pk")
    return qs.filter(pk__in=ids) if source == "hospital" else qs.exclude(pk__in=ids)


class LabOrderViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    GET /api/lab/orders/?online=1&status=&q=&source=hospital|own   the lab's orders
    GET /api/lab/orders/counts/?(same filters, no source)            {all, hospital, own} for the Test Orders tabs
    """

    serializer_class = LabOrderSerializer
    permission_classes = [IsLab]

    def get_queryset(self):
        return by_source(self._filtered(), self.request.query_params.get("source", ""))

    @action(detail=False)
    def counts(self, request):
        qs = self._filtered()
        return Response({"all": qs.count(), "hospital": by_source(qs, "hospital").count(), "own": by_source(qs, "own").count()})

    def _filtered(self):
        qs = _orders().filter(lab=self.request.provider)
        p = self.request.query_params
        if s := p.get("status"):
            qs = qs.filter(status__in=s.split(","))
        if p.get("online"):
            # Test Orders (2026-12-14): orders from patients and doctors, plus older walk-in orders still in
            # progress. Walk-in reports are finished at once and live in Patient Reports and Bills.
            # A walk-in order with chat messages is listed too (2026-12-23): otherwise the lab could never see the
            # patient's messages on it.
            with_chat = LabOrder.objects.filter(lab=self.request.provider, source=LabOrder.Source.LAB,
                                                messages__hidden_for_lab=False).values("id")
            qs = qs.filter(Q(source__in=[LabOrder.Source.PATIENT, LabOrder.Source.DOCTOR])
                           | Q(source=LabOrder.Source.LAB, status__in=[LabOrder.Status.ORDERED, LabOrder.Status.SAMPLE_COLLECTED,
                                                                        LabOrder.Status.PROCESSING])
                           | Q(id__in=with_chat))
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
        """A walk-in patient: the patient ID, the tests, and the connected hospital their prescription names (if any)."""
        lab = request.provider
        patient = _patient_by_id(request.data.get("patient_id"))
        order = services.create_order(lab=lab, patient=patient, source=LabOrder.Source.LAB, by=request.user,
                                      test_ids=request.data.get("tests"), notes=request.data.get("notes", ""),
                                      referred_by=services.connected_hospital(lab, request.data.get("hospital")))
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
    """Connected Labs (unconnected ones are invisible) and their active tests, for ordering."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        labs = (Provider.objects.filter(kind=Provider.Kind.LAB, is_approved=True).select_related("hospital")
                .prefetch_related(Prefetch("lab_tests", queryset=LabTest.objects.filter(is_active=True)), "collection_hours")
                .order_by("name"))
        if q := request.query_params.get("q", "").strip():
            labs = labs.filter(Q(name__icontains=q) | Q(city__icontains=q) | Q(lab_tests__name__icontains=q)).distinct()
        return Response([_public_lab(lab) for lab in labs[:50]])


def _public_lab(lab) -> dict:
    """What a patient sees of a connected lab: the list card and its profile (2026-12-23: logo, since, pin, hours)."""
    from apps.accounts.photos import provider_logo_url

    hours = list(lab.collection_hours.all())
    return {
        "id": lab.id, "name": lab.name, "city": lab.city, "address": lab.address, "phone": lab.phone,
        "hospital_name": lab.hospital.name if lab.hospital else None,
        "home_collection": bool(hours),  # Step 4: it has home-collection hours
        "collection_hours": [{"weekday": h.weekday, "start": h.start_time.strftime("%H:%M"), "end": h.end_time.strftime("%H:%M")}
                             for h in hours],
        "logo_url": provider_logo_url(lab),
        "connected_since": lab.approved_at,
        "latitude": lab.location.y if lab.location else None,
        "longitude": lab.location.x if lab.location else None,
        "location_verified": lab.location_verified,
        "tests": PublicLabTestSerializer(lab.lab_tests.all(), many=True).data,
    }


IsPatientOrDoctor = role_required("patient", "doctor")


class MyLabOrderViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """A patient's own orders; a doctor's are the orders that fulfil their recommendations (plus older ones they placed)."""

    serializer_class = LabOrderSerializer
    permission_classes = [IsPatientOrDoctor]

    def get_queryset(self):
        user = self.request.user
        if user.role == "patient":
            return _orders().filter(patient=user)
        return _orders().filter(Q(source=LabOrder.Source.DOCTOR, ordered_by=user) | Q(recommendations__doctor=user)).distinct()

    def create(self, request):
        user = request.user
        if user.role != "patient":
            # Owner decision 2026-12-01: a doctor recommends tests (recommend.py); the patient picks the lab.
            raise ValidationError({"detail": "Doctors recommend tests on Recommend Tests; the patient books them at a lab."})
        lab = Provider.objects.filter(pk=request.data.get("lab"), kind=Provider.Kind.LAB, is_approved=True).first()
        if lab is None:
            raise ValidationError({"lab": "Choose a lab on MediConnect."})
        visit = request.data.get("home")
        rec_id = request.data.get("recommendation")
        with transaction.atomic():  # with a home visit or a recommendation: all or nothing
            order = services.create_order(lab=lab, patient=user, source=LabOrder.Source.PATIENT, by=user,
                                          test_ids=request.data.get("tests"), notes=request.data.get("notes", ""))
            if rec_id:
                recommend.link_order(rec_id, patient=user, order=order)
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


# ---------------- Bills and the dashboard (Step 5) ----------------

from decimal import Decimal  # noqa: E402

from django.db.models import Count, Sum  # noqa: E402

from . import billing  # noqa: E402
from .models import LabBill, LabRecommendation  # noqa: E402

BILL_QS = (LabBill.objects.select_related("lab", "patient__patient_profile", "order__referred_by_hospital",
                                          "order__ordered_by", "order__report")
           .prefetch_related("items", "order__items", "order__home_visits",
                             Prefetch("order__recommendations",
                                      queryset=LabRecommendation.objects.select_related("hospital", "doctor"))))
FROM_HOSPITAL = Q(order__referred_by_hospital__isnull=False) | Q(order__recommendations__hospital__isnull=False)


def _bill_totals(qs) -> dict:
    def total(status):
        return qs.filter(status=status).aggregate(t=Sum("total"))["t"] or Decimal("0")
    return {"pending": total(LabBill.Status.PENDING), "completed": total(LabBill.Status.COMPLETED)}


class LabBillViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    The lab's bills (its own only).
      GET  /api/lab/bills/?status=&q=&source=hospital|own   list + totals + counts per source (2026-12-14:
           All Customers / Customers from Hospital / My Own Customers)
      POST /api/lab/bills/ {order, items?, discount?, notes?, status?, method?, paid_on?}   (no items = one line per test)
      GET/PATCH /api/lab/bills/<id>/          (PATCH: pending bills only)
      POST …/<id>/complete/ {method, paid_on?} · …/<id>/reopen/ {reason} · …/<id>/cancel/ {reason?}
    """

    permission_classes = [IsLab]

    def get_queryset(self):
        qs = BILL_QS.filter(lab=self.request.provider)
        p = self.request.query_params
        if s := p.get("status"):
            qs = qs.filter(status=s)
        if q := p.get("q", "").strip():
            qs = qs.filter(Q(number__icontains=q) | Q(patient__patient_profile__patient_id__iexact=q)
                           | Q(patient__first_name__icontains=q) | Q(patient__last_name__icontains=q))
        if order := p.get("order"):
            qs = qs.filter(order_id=order)
        return qs

    def list(self, request):
        every = self.get_queryset()
        hospital_ids = every.filter(FROM_HOSPITAL).values("id")
        counts = {"all": every.count(), "hospital": every.filter(id__in=hospital_ids).count()}
        counts["own"] = counts["all"] - counts["hospital"]
        qs = every
        source = request.query_params.get("source", "")
        if source == "hospital":
            qs = qs.filter(id__in=hospital_ids)
        elif source == "own":
            qs = qs.exclude(id__in=hospital_ids)
        return Response({"totals": _bill_totals(qs), "counts": counts, "bills": [billing.bill_data(b) for b in qs[:200]]})

    def retrieve(self, request, pk=None):
        return Response(billing.bill_data(self.get_object()))

    def create(self, request):
        bill = billing.create(request.provider, request.data.get("order"), request.user, request.data)
        return Response(billing.bill_data(BILL_QS.get(pk=bill.pk)), status=status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        return Response(billing.bill_data(billing.update(self.get_object(), request.data)))

    @action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        return Response(billing.bill_data(billing.complete(self.get_object(), request.data)))

    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        return Response(billing.bill_data(billing.reopen(self.get_object(), request.data)))

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        return Response(billing.bill_data(billing.cancel(self.get_object(), request.data)))


class MyLabBillViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """The patient's own lab bills, read-only (GET /api/labs/bills/ and /api/labs/bills/<id>/)."""

    permission_classes = [role_required("patient")]

    def get_queryset(self):
        return BILL_QS.filter(patient=self.request.user)

    def list(self, request):
        qs = self.get_queryset()
        return Response({"totals": _bill_totals(qs), "bills": [billing.bill_data(b) for b in qs[:200]]})

    def retrieve(self, request, pk=None):
        return Response(billing.bill_data(self.get_object()))


class LabDashboardView(APIView):
    """
    GET /api/lab/dashboard/ — the lab's numbers, from its own tables only (never invented):
    today's work, open orders by step, average time from sample to report (last 30 days), money,
    reports ready per day (last 14 days) and the most ordered tests this month.
    """

    permission_classes = [IsLab]

    def get(self, request):
        return Response(lab_dashboard(request.provider))


def _bills_by_source(bills, source: str):
    ids = bills.filter(FROM_HOSPITAL).values("pk")
    return bills.filter(pk__in=ids) if source == "hospital" else bills.exclude(pk__in=ids)


def _money(bills, month_start) -> dict:
    return {
        "paid_this_month": bills.filter(status=LabBill.Status.COMPLETED, paid_on__gte=month_start)
                                .aggregate(t=Sum("total"))["t"] or Decimal("0"),
        "pending": bills.filter(status=LabBill.Status.PENDING).aggregate(t=Sum("total"))["t"] or Decimal("0"),
    }


def _hospital_shares(lab) -> list[dict]:
    """
    Each connected hospital: its referred patients' bills here (revenue = paid + pending) and the
    profit share worked out from them (providers.shares: a % of each paid bill). Same rules as the link's page.
    """
    from apps.providers.models import HospitalLink, ShareAgreement, ShareEntry

    from .hospital_report import hospital_orders

    out = []
    links = HospitalLink.objects.filter(provider=lab, status=HospitalLink.Status.CONNECTED).select_related("hospital")
    for link in links.order_by("hospital__name"):
        orders = hospital_orders(lab, link.hospital).exclude(status=LabOrder.Status.CANCELLED).values("pk")
        live = LabBill.objects.filter(lab=lab, order__in=orders).exclude(status=LabBill.Status.CANCELLED)
        entries = ShareEntry.objects.filter(link=link, lab_bill__isnull=False).exclude(lab_bill__status=LabBill.Status.CANCELLED)
        counted = entries.filter(status=ShareEntry.Status.COUNTED).aggregate(h=Sum("hospital_share"), b=Sum("business_share"))
        active = link.share_agreements.filter(status=ShareAgreement.Status.ACTIVE).first()
        out.append({
            "link": link.id, "hospital": link.hospital.name,
            "percent": active.hospital_percent if active else None,
            "revenue": live.aggregate(t=Sum("total"))["t"] or Decimal("0"),
            "hospital_share": counted["h"] or Decimal("0"),
            "your_share": counted["b"] or Decimal("0"),
            "hospital_share_waiting": entries.filter(status=ShareEntry.Status.WAITING).aggregate(t=Sum("hospital_share"))["t"] or Decimal("0"),
        })
    return out


def _request_counts(qs) -> dict:
    S = LabOrder.Status
    live = qs.exclude(status=S.CANCELLED)
    return {"total": live.count(), "in_progress": live.filter(status__in=[S.ORDERED, S.SAMPLE_COLLECTED, S.PROCESSING]).count(),
            "completed": live.filter(status=S.REPORT_READY).count()}


def lab_dashboard(lab) -> dict:
    """The lab dashboard's numbers. The chatbot's lab_summary uses this too, so both always agree."""
    now = timezone.now()
    today = timezone.localdate(now)
    month_start = today.replace(day=1)
    orders = LabOrder.objects.filter(lab=lab)
    S = LabOrder.Status

    ready_30 = orders.filter(status=S.REPORT_READY, report_ready_at__gte=now - timezone.timedelta(days=30),
                             sample_collected_at__isnull=False).values_list("sample_collected_at", "report_ready_at")
    hours = [(done - taken).total_seconds() / 3600 for taken, done in ready_30]
    days = [today - timezone.timedelta(days=n) for n in range(13, -1, -1)]
    per_day = dict(orders.filter(status=S.REPORT_READY, report_ready_at__date__gte=days[0])
                   .values_list("report_ready_at__date").annotate(n=Count("id")).values_list("report_ready_at__date", "n"))
    bills = LabBill.objects.filter(lab=lab)
    top = (LabOrderItem.objects.filter(order__lab=lab, order__created_at__date__gte=month_start)
           .exclude(order__status=S.CANCELLED).values("name").annotate(n=Count("id")).order_by("-n", "name")[:5])
    return {
        "today": {
            "orders": orders.filter(created_at__date=today).count(),
            "samples": orders.filter(sample_collected_at__date=today).count(),
            "reports": orders.filter(report_ready_at__date=today).count(),
            "home_visits": HomeCollection.objects.filter(order__lab=lab, status=HomeCollection.Status.BOOKED,
                                                         slot_start__date=today).count(),
        },
        "open": {s: orders.filter(status=s).count() for s in (S.ORDERED, S.SAMPLE_COLLECTED, S.PROCESSING)},
        "avg_report_hours": round(sum(hours) / len(hours), 1) if hours else None,
        "reports_counted": len(hours),
        # Test requests split by where the customer came from (owner request 2026-12-16).
        "requests": {name: _request_counts(by_source(orders, name)) for name in ("all", "hospital", "own")},
        # Revenue split (owner request 2026-12-16): the same two numbers for hospital customers and own customers.
        "money_split": {name: _money(_bills_by_source(bills, name), month_start) for name in ("hospital", "own")},
        # One row per connected hospital: its patients' revenue here and the profit share (owner request 2026-12-16).
        "hospitals": _hospital_shares(lab),
        "money": {
            "paid_this_month": bills.filter(status=LabBill.Status.COMPLETED, paid_on__gte=month_start)
                                    .aggregate(t=Sum("total"))["t"] or Decimal("0"),
            "pending": bills.filter(status=LabBill.Status.PENDING).aggregate(t=Sum("total"))["t"] or Decimal("0"),
            # Finished orders nobody has billed yet (a reminder, not money).
            "unbilled_orders": orders.filter(status=S.REPORT_READY)
                                     .exclude(bills__status__in=[LabBill.Status.PENDING, LabBill.Status.COMPLETED]).count(),
        },
        "daily_reports": {"labels": [f"{d:%d %b}" for d in days], "values": [per_day.get(d, 0) for d in days]},
        "top_tests": [{"name": t["name"], "count": t["n"]} for t in top],
    }


class LabRevenueView(APIView):
    """
    GET /api/lab/revenue/ — Revenue page (owner request 2026-12-16): the lab's total revenue and how it splits
    between the lab and each hospital it shares with.

    - total = every live (not cancelled) bill, paid and pending, from all customers.
    - A hospital's part = its profit share of its patients' bills (providers.shares entries: counted = paid,
      waiting = still pending). Bills made before an agreement, or with no agreement, have no share.
    - The lab keeps the rest (total - every hospital's part), so the parts always add up to the total.
    """

    permission_classes = [IsLab]

    def get(self, request):
        from apps.providers.models import HospitalLink, ShareAgreement, ShareEntry

        from .hospital_report import hospital_orders

        lab = request.provider
        bills = LabBill.objects.filter(lab=lab).exclude(status=LabBill.Status.CANCELLED)

        def total(qs):
            return qs.aggregate(t=Sum("total"))["t"] or Decimal("0")

        grand, paid = total(bills), total(bills.filter(status=LabBill.Status.COMPLETED))
        live = ShareEntry.objects.filter(lab_bill__lab=lab, status__in=[ShareEntry.Status.COUNTED, ShareEntry.Status.WAITING]) \
                                 .exclude(lab_bill__status=LabBill.Status.CANCELLED)
        # Connected hospitals, plus any earlier one whose share still counts.
        links = HospitalLink.objects.filter(provider=lab).filter(
            Q(status=HospitalLink.Status.CONNECTED) | Q(pk__in=live.values("link"))).select_related("hospital").distinct()
        hospitals = []
        for link in links.order_by("hospital__name"):
            entries = live.filter(link=link)
            orders = hospital_orders(lab, link.hospital).values("pk")
            active = link.share_agreements.filter(status=ShareAgreement.Status.ACTIVE).first()
            hospitals.append({
                "link": link.id, "hospital": link.hospital.name, "connected": link.status == HospitalLink.Status.CONNECTED,
                "percent": active.hospital_percent if active else None,
                "patients_revenue": total(bills.filter(order__in=orders)),
                "share": entries.aggregate(t=Sum("hospital_share"))["t"] or Decimal("0"),
                "share_waiting": entries.filter(status=ShareEntry.Status.WAITING).aggregate(t=Sum("hospital_share"))["t"] or Decimal("0"),
            })
        shared = sum((h["share"] for h in hospitals), Decimal("0"))
        return Response({
            "total": grand, "paid": paid, "pending": grand - paid,
            "business": {"name": lab.name, "share": grand - shared},
            "hospitals": hospitals,
        })
