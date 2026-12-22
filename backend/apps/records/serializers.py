import os

from django.utils import timezone
from rest_framework import serializers

from .models import MedicalRecord, RecordAccess
from .services import check_upload


class MedicalRecordSerializer(serializers.ModelSerializer):
    record_type_label = serializers.CharField(source="get_record_type_display", read_only=True)
    # Upload only: the file itself is never part of a JSON response (download it from /file/).
    file = serializers.FileField(write_only=True)
    # "Uploaded by <hospital>" (owner request 2026-11-21); null = the patient uploaded it.
    uploaded_by_hospital_name = serializers.CharField(source="uploaded_by_hospital.name", read_only=True, default=None)
    # "Uploaded by <lab>" (2026-11-30)
    uploaded_by_provider_name = serializers.CharField(source="uploaded_by_provider.name", read_only=True, default=None)
    # "Uploaded by Dr. …": a prescription a doctor added (2026-12-01)
    uploaded_by_doctor_name = serializers.SerializerMethodField()
    # The hospital it comes from (2026-12-01), e.g. for a pharmacy filling a prescription.
    issued_by_hospital_name = serializers.CharField(source="issued_by_hospital.name", read_only=True, default=None)

    class Meta:
        model = MedicalRecord
        fields = [
            "id", "title", "record_type", "record_type_label", "record_date", "notes",
            "file", "original_name", "content_type", "size", "created_at", "uploaded_by_hospital_name",
            "uploaded_by_provider_name", "uploaded_by_doctor_name", "issued_by_hospital_name",
        ]
        read_only_fields = ["original_name", "content_type", "size", "created_at"]

    def get_fields(self):
        fields = super().get_fields()
        if self.instance is not None:  # editing: the details can change, the file can't (upload a new record)
            fields.pop("file")
        return fields

    def get_uploaded_by_doctor_name(self, r):
        u = r.uploaded_by
        if u is None or u.role != "doctor" or r.uploaded_by_hospital_id or r.uploaded_by_provider_id:
            return None
        return f"Dr. {u.get_full_name() or u.email}"

    def validate_title(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Give the record a title.")
        return value

    def validate_record_type(self, value):
        # Owner rule 2026-12-07: only doctors add prescriptions (Patient Prescription & Tests). A patient can't
        # upload one or turn another file into one; prescriptions they uploaded before stay as they are.
        request = self.context.get("request")
        unchanged = self.instance is not None and self.instance.record_type == value
        if value == MedicalRecord.Type.PRESCRIPTION and request and request.user.role == "patient" and not unchanged:
            raise serializers.ValidationError("Prescriptions are added by your doctor. Choose another type.")
        return value

    def validate_record_date(self, value):
        if value and value > timezone.localdate():
            raise serializers.ValidationError("The date can't be in the future.")
        return value

    def validate_file(self, file):
        self._content_type = check_upload(file)
        return file

    def create(self, validated_data):
        file = validated_data["file"]
        request = self.context["request"]
        # A hospital uploads for a patient (context "patient" + "hospital"); a patient uploads their own.
        patient = self.context.get("patient", request.user)
        # The hospital it comes from, saved now (2026-12-01): an uploading hospital, or a doctor's hospital today
        # (none when the doctor wrote it at their own clinic, 2026-12-22).
        issued = self.context.get("hospital")
        if issued is None and request.user.role == "doctor" and not self.context.get("own_clinic"):
            from .services import staff_hospital

            issued = staff_hospital(request.user)
        return MedicalRecord.objects.create(
            issued_by_hospital=issued,
            **validated_data,
            patient=patient,
            uploaded_by=request.user,
            uploaded_by_hospital=self.context.get("hospital"),
            uploaded_by_provider=self.context.get("provider"),
            original_name=os.path.basename(file.name)[:255],
            content_type=self._content_type,
            size=file.size,
        )


class RecordAccessSerializer(serializers.ModelSerializer):
    action_label = serializers.CharField(source="get_action_display", read_only=True)

    class Meta:
        model = RecordAccess
        fields = ["id", "viewer_name", "viewer_role", "hospital_name", "record_title", "action", "action_label", "created_at"]
