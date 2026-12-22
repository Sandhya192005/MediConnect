"""
A doctor adds a patient's prescription (owner request 2026-12-01, "Patient Prescription & Tests").

The prescription is the doctor's own file (PDF or photo), saved as a normal record of type "prescription" in
the patient's records, uploaded by the doctor (treatment notes stay removed: prescriptions are uploaded
files, owner rule). So without anything new:
  - the patient sees it in My Medical Records ("Uploaded by Dr. …") and may delete it, like any record;
  - a pharmacy that enters the patient ID sees it with the patient's other prescriptions, to fill it.

  GET   /api/records/prescriptions/       the prescriptions this doctor added (the ones the patient keeps)
  GET   /api/records/my-prescriptions/    the patient's Prescriptions page (2026-12-07): the prescriptions doctors
                                          added that the patient keeps, exactly what a pharmacy sees by patient ID
  POST  /api/records/prescriptions/       multipart: patient_id, file, title?, notes?, record_date?
                                          or written (2026-12-22, JSON or form): patient_id, items (medicine rows),
                                          advice?, title?, notes?: the server makes the PDF (written_prescription.py)
                                          place? (2026-12-22): "hospital" (default: the doctor's hospital, which gets
                                          the pharmacy's profit share) or "clinic" (the doctor's own clinic: no
                                          hospital, no share) + clinic_name? (printed on a written prescription)
"""

from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import PatientProfile
from apps.accounts.permissions import IsDoctor, IsPatient

from .models import MedicalRecord
from .serializers import MedicalRecordSerializer
from .services import doctor_prescriptions

LIST_LIMIT = 100


def doctor_label(user) -> str:
    return f"Dr. {user.get_full_name() or user.email}"


def patient_by_id(patient_id):
    profile = (PatientProfile.objects.select_related("user")
               .filter(patient_id=str(patient_id or "").strip().upper(), user__role="patient", user__is_active=True).first())
    if profile is None:
        raise ValidationError({"patient_id": "No patient with this ID."})
    return profile.user


def row(r: MedicalRecord, request) -> dict:
    data = MedicalRecordSerializer(r, context={"request": request}).data
    profile = getattr(r.patient, "patient_profile", None)
    data["patient"] = {"name": r.patient.get_full_name() or "Patient", "patient_id": profile.patient_id if profile else None}
    return data


class DoctorPrescriptionsView(APIView):
    permission_classes = [IsDoctor]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get(self, request):
        qs = (MedicalRecord.objects.filter(uploaded_by=request.user, record_type=MedicalRecord.Type.PRESCRIPTION,
                                           hidden_for_patient=False)
              .select_related("patient__patient_profile", "uploaded_by").order_by("-created_at")[:LIST_LIMIT])
        return Response([row(r, request) for r in qs])

    def post(self, request):
        patient = patient_by_id(request.data.get("patient_id"))
        # Where it's written (owner request 2026-12-22: hospital in the morning, own clinic in the evening). Only
        # the doctor's own hospital or their own clinic, never another hospital, so a share can't go elsewhere.
        place = str(request.data.get("place") or "hospital")
        if place not in ("hospital", "clinic"):
            raise ValidationError({"place": "Choose your hospital or your own clinic."})
        clinic_name = " ".join(str(request.data.get("clinic_name") or "").split())[:120] if place == "clinic" else ""
        file = request.data.get("file")
        if not file:
            if request.data.get("items") in (None, "", []):
                raise ValidationError({"file": "Write the prescription, or add it as a PDF, JPG or PNG."})
            # Written by the doctor (2026-12-22): the server makes the PDF; from here on it's like an uploaded file.
            from .written_prescription import build_pdf, parse_items

            items = parse_items(request.data.get("items"))
            advice = str(request.data.get("advice") or "").strip()[:1000]
            pdf = build_pdf(doctor=request.user, patient=patient, items=items, advice=advice,
                            note=str(request.data.get("notes") or "")[:1000].strip(),
                            clinic=(clinic_name or "Own clinic") if place == "clinic" else None)
            pid = getattr(getattr(patient, "patient_profile", None), "patient_id", "patient")
            file = SimpleUploadedFile(f"prescription-{pid}-{timezone.localdate().isoformat()}.pdf", pdf, content_type="application/pdf")
        title = str(request.data.get("title") or "").strip() or f"Prescription from {doctor_label(request.user)}"
        s = MedicalRecordSerializer(
            data={"title": title[:150], "record_type": MedicalRecord.Type.PRESCRIPTION,
                  "record_date": request.data.get("record_date") or timezone.localdate().isoformat(),
                  "notes": str(request.data.get("notes", ""))[:1000], "file": file},
            context={"request": request, "patient": patient, "own_clinic": place == "clinic"})
        s.is_valid(raise_exception=True)
        record = s.save()

        from apps.labs.services import _notify

        _notify([patient], "prescription_added", "New prescription",
                f"{doctor_label(request.user)} added a prescription to your medical records. Pharmacies on MediConnect "
                "see it when you give them your patient ID.", f"/patient/prescriptions#record-{record.id}")
        record = MedicalRecord.objects.select_related("patient__patient_profile", "uploaded_by").get(pk=record.pk)
        return Response(row(record, request), status=status.HTTP_201_CREATED)


class MyPrescriptionsView(APIView):
    """The patient's own prescriptions from doctors, newest first (the files also stay in My Medical Records)."""

    permission_classes = [IsPatient]

    def get(self, request):
        qs = (doctor_prescriptions().filter(patient=request.user)
              .select_related("uploaded_by", "uploaded_by_hospital", "uploaded_by_provider")
              .order_by("-record_date", "-created_at"))
        return Response(MedicalRecordSerializer(qs, many=True, context={"request": request}).data)
