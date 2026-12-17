"""
A doctor's connection with MediConnect (owner request 2026-12-17), the same flow as a hospital's:

- the doctor uploads their documents (verification app: medical council registration, degree, photo ID; specialist
  degree optional) and asks MediConnect to connect them; they may withdraw the request while it waits;
- the platform admin approves, declines (with a reason) or asks for changes; later it may disconnect the doctor;
- a connected doctor may leave MediConnect from Settings, with a reason.

Until connected, patients can't book the doctor (DoctorProfile.is_bookable) and the doctor can't open patients'
records (records.services.may_open_records). Doctors who had an account before this rule stay connected.

  GET/POST /api/doctors/me/connection/            status and latest request / ask to connect {message}
  POST     /api/doctors/me/connection/withdraw/   take back a waiting request
  POST     /api/doctors/me/connection/leave/      {reason}
  GET      /api/platform/doctor-requests/?status= the platform admin's list; approve/ decline/ ask-changes/ {note}
  GET      /api/platform/connected-doctors/?q=    every connected doctor (also those kept connected from before)
  GET      /api/platform/connected-doctors/<id>/  one doctor's details and real counts of their work
  POST     /api/platform/connected-doctors/<id>/disconnect/ {note}
"""

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsDoctor, IsPlatformAdmin

from .models import DoctorConnectionRequest, DoctorProfile

User = get_user_model()
S = DoctorConnectionRequest.Status


def _notify(users, kind, title, message, link):
    from apps.notifications.realtime import create_notification

    users = list(users)
    transaction.on_commit(lambda: [create_notification(u, kind, title, message[:300], link=link) for u in users])


def _superusers():
    return User.objects.filter(is_superuser=True, is_active=True)


def _name(d: DoctorProfile) -> str:
    return f"Dr. {d.user.get_full_name() or d.user.email}"


class DoctorConnectionRequestSerializer(serializers.ModelSerializer):
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    doctor_name = serializers.SerializerMethodField()
    doctor_email = serializers.EmailField(source="doctor.user.email", read_only=True)
    doctor_phone = serializers.CharField(source="doctor.user.phone", read_only=True)
    specialization = serializers.CharField(source="doctor.specialization", read_only=True)
    qualification = serializers.CharField(source="doctor.qualification", read_only=True)
    hospital_name = serializers.CharField(source="doctor.hospital.name", read_only=True, default=None)
    connected = serializers.BooleanField(source="doctor.is_verified", read_only=True)
    documents = serializers.SerializerMethodField()
    missing_documents = serializers.SerializerMethodField()

    class Meta:
        model = DoctorConnectionRequest
        fields = ["id", "doctor", "doctor_name", "doctor_email", "doctor_phone", "specialization", "qualification",
                  "hospital_name", "connected", "message", "status", "status_label", "admin_note", "decided_at",
                  "created_at", "documents", "missing_documents"]

    def get_doctor_name(self, r):
        return _name(r.doctor)

    def get_documents(self, r):
        from apps.verification.services import documents_data

        return documents_data(r.doctor)

    def get_missing_documents(self, r):
        from apps.verification.services import missing_required

        return missing_required(r.doctor)


REQ_QS = DoctorConnectionRequest.objects.select_related("doctor__user", "doctor__hospital")


def _me(request) -> DoctorProfile:
    return DoctorProfile.objects.select_related("user").get_or_create(user=request.user)[0]


class MyDoctorConnectionView(APIView):
    permission_classes = [IsDoctor]

    def get(self, request):
        d = _me(request)
        latest = REQ_QS.filter(doctor=d).first()
        return Response({"connected": d.is_verified, "connected_since": d.verified_at,
                         "request": DoctorConnectionRequestSerializer(latest).data if latest else None})

    def post(self, request):
        from apps.verification.services import require_documents

        d = _me(request)
        if d.is_verified:
            raise ValidationError({"detail": "Your account is already connected with MediConnect."})
        message = str(request.data.get("message", "")).strip()
        if len(message) > 500:
            raise ValidationError({"message": "That's too long."})
        require_documents(d)
        try:
            with transaction.atomic():
                again = d.connection_requests.select_for_update().filter(status=S.CHANGES).first()
                if again:  # MediConnect asked for changes: the same request goes back, fixed
                    again.status, again.message, again.requested_by = S.PENDING, message, request.user
                    again.decided_by, again.decided_at = None, None
                    again.save()
                    req = again
                else:
                    req = DoctorConnectionRequest.objects.create(doctor=d, requested_by=request.user, message=message)
        except IntegrityError:  # the database allows one waiting request per doctor
            raise ValidationError({"detail": "Your request is already waiting for MediConnect."})
        _notify(_superusers(), "doctor_connect_request",
                "Doctor sent the request again" if again else "Doctor wants to connect",
                f"{_name(d)} " + ("fixed the documents and sent the request again." if again else "asked to connect with MediConnect."),
                f"/admin/connections#doctor-request-{req.id}")
        return Response(DoctorConnectionRequestSerializer(req).data, status=201)


class MyDoctorConnectionWithdrawView(APIView):
    permission_classes = [IsDoctor]

    def post(self, request):
        d = _me(request)
        with transaction.atomic():
            req = d.connection_requests.select_for_update().filter(status__in=[S.PENDING, S.CHANGES]).first()
            if req is None:
                raise ValidationError({"detail": "There's no waiting request to withdraw."})
            req.status, req.decided_at = S.WITHDRAWN, timezone.now()
            req.save(update_fields=["status", "decided_at"])
        _notify(_superusers(), "doctor_connect_withdrawn", "Doctor withdrew the request",
                f"{_name(d)} withdrew the request to connect.", f"/admin/connections#doctor-request-{req.id}")
        return Response(DoctorConnectionRequestSerializer(req).data)


class MyDoctorConnectionLeaveView(APIView):
    permission_classes = [IsDoctor]

    def post(self, request):
        reason = " ".join(str(request.data.get("reason", "")).split())[:500]
        if not reason:
            raise ValidationError({"reason": "Tell MediConnect why you're leaving."})
        with transaction.atomic():
            d = DoctorProfile.objects.select_for_update().select_related("user").get(user=request.user)
            if not d.is_verified:
                raise ValidationError({"detail": "Your account isn't connected."})
            d.is_verified, d.verified_at = False, None
            d.save()  # no longer bookable; the search signal re-indexes the doctor
            req = DoctorConnectionRequest.objects.create(doctor=d, status=S.LEFT, message=reason,
                                                         requested_by=request.user, decided_at=timezone.now())
        _notify(_superusers(), "doctor_left", "Doctor left MediConnect", f"{_name(d)} left MediConnect: {reason}",
                f"/admin/connections#doctor-request-{req.id}")
        return Response(DoctorConnectionRequestSerializer(req).data)


class DoctorConnectionRequestViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """The platform admin's doctor requests (Connection Requests → Doctors), with approve / decline / ask for changes."""

    serializer_class = DoctorConnectionRequestSerializer
    permission_classes = [IsPlatformAdmin]

    def get_queryset(self):
        qs = REQ_QS.all()  # a fresh copy: the shared queryset would keep its first results in this process
        if status := self.request.query_params.get("status"):
            qs = qs.filter(status=status)
        return qs

    def _decide(self, request, pk, approve: bool, changes: bool = False):
        from apps.verification.services import require_documents

        with transaction.atomic():
            req = get_object_or_404(REQ_QS.select_for_update(of=("self",)), pk=pk)
            if req.status != S.PENDING:
                raise ValidationError({"detail": f"This request is already {req.get_status_display().lower()}."})
            note = str(request.data.get("note", "")).strip()[:500]
            if not approve and not note:
                raise ValidationError({"note": "Tell the doctor what to fix." if changes
                                       else "Tell the doctor why, so they can fix it and ask again."})
            d = req.doctor
            if approve:
                require_documents(d)  # never approve while a required document is missing
                d.is_verified, d.verified_at = True, timezone.now()
                d.save()  # bookable again (if their hospital is connected); re-indexed by the search signal
            req.status = S.APPROVED if approve else S.CHANGES if changes else S.DECLINED
            req.admin_note, req.decided_by, req.decided_at = note, request.user, timezone.now()
            req.save()
        if approve:
            title, msg = "You're connected", "MediConnect checked your documents. Patients can book you, and you can open patients' records."
        elif changes:
            title, msg = "MediConnect asked for changes", f"Fix your documents and send the request again: {note}"
        else:
            title, msg = "Connection request declined", f"MediConnect declined your request: {note}"
        _notify([d.user], f"doctor_connection_{req.status}", title, msg, "/settings")
        return Response(DoctorConnectionRequestSerializer(req).data)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        return self._decide(request, pk, approve=True)

    @action(detail=True, methods=["post"])
    def decline(self, request, pk=None):
        return self._decide(request, pk, approve=False)

    @action(detail=True, methods=["post"], url_path="ask-changes")
    def ask_changes(self, request, pk=None):
        return self._decide(request, pk, approve=False, changes=True)


class ConnectedDoctorSerializer(serializers.ModelSerializer):
    name = serializers.SerializerMethodField()
    email = serializers.EmailField(source="user.email", read_only=True)
    phone = serializers.CharField(source="user.phone", read_only=True)
    hospital_name = serializers.CharField(source="hospital.name", read_only=True, default=None)
    department = serializers.CharField(source="department.name", read_only=True, default=None)
    photo = serializers.SerializerMethodField()

    class Meta:
        model = DoctorProfile
        fields = ["id", "name", "email", "phone", "specialization", "qualification", "experience_years", "hospital_id",
                  "hospital_name", "department", "verified_at", "photo"]

    def get_name(self, d):
        return _name(d)

    def get_photo(self, d):
        from apps.accounts.photos import public_photo_url

        return public_photo_url(d.user)


class ConnectedDoctorViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """
    Connected Doctors (owner request 2026-12-17), the same page as Connected Hospitals / Pharmacies / Labs: every
    doctor connected with MediConnect, including those kept connected when the rule started (they have no request).
    """

    serializer_class = ConnectedDoctorSerializer
    permission_classes = [IsPlatformAdmin]

    def get_queryset(self):
        from django.db.models import Q

        qs = (DoctorProfile.objects.filter(is_verified=True, user__is_active=True)
              .select_related("user", "hospital", "department").order_by("user__first_name", "user__last_name"))
        if q := self.request.query_params.get("q", "").strip():
            qs = qs.filter(Q(user__first_name__icontains=q) | Q(user__last_name__icontains=q) | Q(user__email__icontains=q)
                           | Q(specialization__icontains=q) | Q(hospital__name__icontains=q) | Q(hospital__city__icontains=q))
        return qs

    def retrieve(self, request, pk=None):
        """One connected doctor: profile, documents, connection history and real counts of their work."""
        from apps.appointments.models import Appointment
        from apps.records.models import RecordAccess
        from apps.verification.services import documents_data

        # Also a doctor who has only asked to connect: the admin looks at them before approving (2026-12-17).
        from django.db.models import Q

        d = get_object_or_404(DoctorProfile.objects.select_related("user", "hospital", "department").filter(
            Q(is_verified=True) | Q(connection_requests__isnull=False), user__is_active=True).distinct(), pk=pk)
        now = timezone.now()
        month_start = timezone.localdate().replace(day=1)
        visits = Appointment.objects.filter(doctor=d)
        A = Appointment.Status
        data = ConnectedDoctorSerializer(d).data
        data.update({
            "fee": d.fee, "slot_minutes": d.slot_minutes, "bio": d.bio, "is_active": d.is_active,
            "hospital_connected": bool(d.hospital_id and d.hospital.is_approved),
            "bookable": d.is_bookable, "has_hours": d.availability.exists(),
            "joined": d.user.date_joined, "connected": d.is_verified,
            "request_status": d.connection_requests.values_list("status", flat=True).first(),
            "documents": documents_data(d),
            "history": [{"status": r.get_status_display(), "message": r.message, "note": r.admin_note,
                         "asked": r.created_at, "decided": r.decided_at} for r in d.connection_requests.all()[:5]],
            "work": {
                "upcoming": visits.filter(status=A.BOOKED, start__gte=now).count(),
                "this_month": visits.filter(start__date__gte=month_start).exclude(status=A.CANCELLED).count(),
                "completed": visits.filter(status=A.COMPLETED).count(),
                "patients": visits.exclude(status=A.CANCELLED).values("patient").distinct().count(),
                "records_opened": RecordAccess.objects.filter(viewer=d.user).count(),
            },
        })
        return Response(data)

    @action(detail=True, methods=["post"])
    def disconnect(self, request, pk=None):
        """Disconnect a connected doctor, with a reason the doctor sees."""
        note = str(request.data.get("note", "")).strip()[:500]
        if not note:
            raise ValidationError({"note": "Tell the doctor why, so they can fix it and ask again."})
        with transaction.atomic():
            d = get_object_or_404(DoctorProfile.objects.select_for_update().select_related("user"), pk=pk)
            if not d.is_verified:
                raise ValidationError({"detail": "This doctor isn't connected."})
            d.is_verified, d.verified_at = False, None
            d.save()  # not bookable any more; re-indexed by the search signal
            DoctorConnectionRequest.objects.create(doctor=d, status=S.DISCONNECTED, admin_note=note,
                                                   decided_by=request.user, decided_at=timezone.now())
        _notify([d.user], "doctor_disconnected", "You were disconnected",
                f"MediConnect disconnected your account: {note} Patients can't book you until you're connected again.",
                "/settings")
        return Response({"id": d.id, "connected": False})
