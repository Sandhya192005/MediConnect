"""
Documents a business sends to MediConnect with its connection request (owner request 2026-12-04): a hospital's
licence and registrations, a pharmacy's drug licence, a lab's registrations. The platform admin checks them
before approving. Private, like medical records: stored outside every public folder (records.storage), opened
only through the API by the business's own account or the platform admin. Never shown to patients.
"""

import os
import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q

from apps.records.storage import private_storage

# Per kind of business: (key, label, required). Owner chose this list 2026-12-04 (Tamil Nadu rules).
DOC_TYPES = {
    "hospital": [
        ("clinical_establishment", "Clinical Establishment registration certificate", True),
        ("biomedical_waste", "Biomedical waste authorisation (TNPCB)", True),
        ("fire_noc", "Fire NOC", False),
        ("nabh", "NABH accreditation", False),
        ("gst", "GST certificate", False),
    ],
    "pharmacy": [
        ("drug_licence", "Drug licence (Form 20 / 21)", True),
        ("pharmacist_registration", "Registered pharmacist's certificate", True),
        ("gst", "GST certificate", False),
        ("shop_establishment", "Shop & Establishment registration", False),
    ],
    # A doctor's own documents (owner request 2026-12-17).
    "doctor": [
        ("medical_registration", "Medical council registration certificate (NMC or State Medical Council)", True),
        ("medical_degree", "Medical degree certificate (MBBS, BDS, BAMS, …)", True),
        ("photo_id", "Government photo ID (Aadhaar, PAN, passport or driving licence)", True),
        ("specialist_degree", "Specialist degree (MD, MS, DNB)", False),
    ],
    "lab": [
        ("clinical_establishment", "Clinical Establishment registration certificate", True),
        ("pathologist_registration", "Pathologist's medical council registration", True),
        ("nabl", "NABL accreditation", False),
        ("biomedical_waste", "Biomedical waste authorisation (TNPCB)", False),
        ("gst", "GST certificate", False),
    ],
}
ALL_TYPES = list(dict((k, label) for kinds in DOC_TYPES.values() for k, label, _ in kinds).items())


def document_upload_to(instance, filename):
    ext = os.path.splitext(filename)[1].lower()
    owner = (f"h{instance.hospital_id}" if instance.hospital_id else f"p{instance.provider_id}" if instance.provider_id
             else f"d{instance.doctor_id}")
    return f"business-docs/{owner}/{uuid.uuid4().hex}{ext}"


class BusinessDocument(models.Model):
    """One document of one type for one business (a new upload of the same type replaces it)."""

    hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.CASCADE, null=True, blank=True,
                                 related_name="documents")
    provider = models.ForeignKey("providers.Provider", on_delete=models.CASCADE, null=True, blank=True,
                                 related_name="documents")
    doctor = models.ForeignKey("doctors.DoctorProfile", on_delete=models.CASCADE, null=True, blank=True,
                               related_name="documents")  # 2026-12-17
    doc_type = models.CharField(max_length=30, choices=ALL_TYPES)
    file = models.FileField(upload_to=document_upload_to, storage=private_storage, max_length=255)
    original_name = models.CharField(max_length=255)
    content_type = models.CharField(max_length=50)
    size = models.PositiveIntegerField()
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    uploaded_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "business_document"
        ordering = ["doc_type"]
        constraints = [
            models.CheckConstraint(
                condition=(Q(hospital__isnull=False, provider__isnull=True, doctor__isnull=True)
                           | Q(hospital__isnull=True, provider__isnull=False, doctor__isnull=True)
                           | Q(hospital__isnull=True, provider__isnull=True, doctor__isnull=False)),
                name="business_document_one_owner"),
            models.UniqueConstraint(fields=["hospital", "doc_type"], condition=Q(hospital__isnull=False),
                                    name="one_document_per_type_per_hospital"),
            models.UniqueConstraint(fields=["provider", "doc_type"], condition=Q(provider__isnull=False),
                                    name="one_document_per_type_per_provider"),
            models.UniqueConstraint(fields=["doctor", "doc_type"], condition=Q(doctor__isnull=False),
                                    name="one_document_per_type_per_doctor"),
        ]

    def __str__(self):
        return f"{self.get_doc_type_display()} ({self.hospital or self.provider or self.doctor})"
