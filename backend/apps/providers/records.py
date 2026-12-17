"""
Lab reports into patients' medical records (owner request 2026-11-30, lab & pharmacy Step 2).

A lab enters a patient's ID, sees who it is (name, age, gender) and the reports IT uploaded for them,
and uploads new ones. An upload appears in the patient's My Medical Records ("Uploaded by <lab>"), where
the patient's doctors and hospitals can open it too. Owner decisions:
- any signed-up lab may upload (connected with MediConnect or not): labs keep their own records here;
- limited access: a lab never sees the patient's other records or health details;
- every lookup and every file a lab opens is written to the patient's access history.

  GET    /api/provider/patients/<patient_id>/                   who it is + this lab's reports (logged)
  POST   /api/provider/patients/<patient_id>/records/           upload (multipart: file, title, record_type, ...)
  DELETE /api/provider/patients/<patient_id>/records/<id>/      this lab's copy only; the patient keeps theirs
  GET    /api/provider/reports/?q=                              this lab's latest uploads, for every patient
"""

from django.db import transaction
from django.db.models import Q
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.accounts.models import PatientProfile
from apps.accounts.permissions import IsLab
from apps.records.models import MedicalRecord, RecordAccess
from apps.records.serializers import MedicalRecordSerializer
from apps.records.services import delete_for_provider, log_access, records_visible_to

# What a lab may upload: its own kinds of report (never a prescription or a discharge summary).
LAB_RECORD_TYPES = {MedicalRecord.Type.LAB_REPORT, MedicalRecord.Type.SCAN, MedicalRecord.Type.XRAY,
                    MedicalRecord.Type.OTHER}


def _profile(patient_id: str) -> PatientProfile:
    profile = (PatientProfile.objects.select_related("user")
               .filter(patient_id=str(patient_id).strip().upper(), user__role="patient", user__is_active=True).first())
    if profile is None:
        raise NotFound("No patient with this ID.")
    return profile


def _patient_card(profile: PatientProfile) -> dict:
    """Only what a lab needs to be sure it's the right person (and for normal ranges): never health details."""
    user = profile.user
    return {"patient_id": profile.patient_id, "name": user.get_full_name() or user.email,
            "age": profile.age, "gender": profile.get_gender_display() if profile.gender else ""}


class LabPatientView(APIView):
    permission_classes = [IsLab]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "record_lookup"  # same limit as doctors' lookups (30 a minute)

    def get(self, request, patient_id):
        profile = _profile(patient_id)
        lab = request.provider
        log_access(viewer=request.user, patient=profile.user, hospital=None, action=RecordAccess.Action.VIEW_LIST,
                   place=lab.name)
        records = records_visible_to(request.user, profile.user).select_related("uploaded_by_provider")
        out = {"patient": _patient_card(profile),
               "records": [{**MedicalRecordSerializer(r).data, "can_delete": True} for r in records]}
        if lab.kind == lab.Kind.LAB:
            from apps.labs.patients import contact

            out["patient"].update(contact(lab, profile.user))  # what the lab collected (owner decision 2026-12-15)
        return Response(out)


class LabPatientRecordsView(APIView):
    permission_classes = [IsLab]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request, patient_id):
        profile = _profile(patient_id)
        lab, patient = request.provider, profile.user
        if request.data.get("record_type", MedicalRecord.Type.LAB_REPORT) not in LAB_RECORD_TYPES:
            raise ValidationError({"record_type": "A lab can upload lab reports, scans, X-rays or other reports."})
        s = MedicalRecordSerializer(data=request.data, context={"request": request, "patient": patient, "provider": lab})
        s.is_valid(raise_exception=True)
        record = s.save()

        def tell_patient():
            from apps.notifications.realtime import create_notification

            create_notification(patient, "record_added", "New medical record",
                                f"{lab.name} added “{record.title}” to your records.", f"/patient/records#record-{record.id}")

        transaction.on_commit(tell_patient)
        return Response({**MedicalRecordSerializer(record).data, "can_delete": True}, status=201)


class LabPatientRecordDeleteView(APIView):
    permission_classes = [IsLab]

    def delete(self, request, patient_id, pk):
        profile = _profile(patient_id)
        record = MedicalRecord.objects.filter(pk=pk, patient=profile.user, uploaded_by_provider=request.provider,
                                              hidden_for_provider=False).first()
        if record is None:
            raise NotFound("You can only delete reports your lab uploaded.")
        delete_for_provider(record)
        return Response(status=204)


class LabReportsView(APIView):
    """The lab's latest uploads (its own copies), newest first, with the patient they belong to."""

    permission_classes = [IsLab]

    def get(self, request):
        qs = (MedicalRecord.objects.filter(uploaded_by_provider=request.provider, hidden_for_provider=False)
              .select_related("patient__patient_profile", "uploaded_by_provider").order_by("-created_at"))
        if q := request.query_params.get("q", "").strip():
            qs = qs.filter(Q(title__icontains=q) | Q(patient__first_name__icontains=q)
                           | Q(patient__last_name__icontains=q) | Q(patient__patient_profile__patient_id__iexact=q))
        rows = []
        for r in qs[:100]:
            profile = getattr(r.patient, "patient_profile", None)
            rows.append({**MedicalRecordSerializer(r).data, "can_delete": True,
                         "patient_id": profile.patient_id if profile else None,
                         "patient_name": r.patient.get_full_name() or r.patient.email})
        return Response({"count": qs.count(), "results": rows})
