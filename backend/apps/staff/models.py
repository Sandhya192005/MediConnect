from django.conf import settings
from django.db import models
from django.db.models import Q
from django.utils import timezone

from apps.records.storage import private_storage


class HospitalPatient(models.Model):
    """
    A patient the hospital added to its Patient management (owner request 2026-11-21): someone already on
    MediConnect (by patient ID) or a new patient it created. The hospital's patient list is these plus
    everyone with a visit booked there. Removing a patient from the list never deletes their account.
    """

    hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.CASCADE, related_name="added_patients")
    patient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="hospital_links")
    created_account = models.BooleanField(default=False, help_text="The hospital created this patient's account")
    # The date the patient last visited, set by the hospital (owner request 2026-11-22). Empty = the date of
    # their last completed appointment here is shown instead.
    visited_on = models.DateField(null=True, blank=True)
    added_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "hospital_patient"
        constraints = [models.UniqueConstraint(fields=["hospital", "patient"], name="one_link_per_hospital_patient")]
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.patient} at {self.hospital}"


class HospitalAdmin(models.Model):
    """
    Links a hospital account (a user with role "hospital", logging in with the hospital's email) to its ONE
    hospital. Created by the hospital sign-up, or by a platform admin in Django admin.
    """

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="hospital_admin")
    hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.CASCADE, related_name="admins")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "hospital_profile"  # renamed from admin_profile (owner request 2026-11-19)
        verbose_name = "hospital profile (hospital account)"

    def __str__(self):
        return f"{self.user.email} → {self.hospital.name}"

    def clean(self):
        from django.core.exceptions import ValidationError

        if self.user_id and self.user.role != "hospital":
            raise ValidationError({"user": "Only accounts with the hospital role can be linked to a hospital."})


class StaffQuerySet(models.QuerySet):
    def active(self, on=None):
        """Working at the hospital on a date (default today): joined by then and not yet left."""
        on = on or timezone.localdate()
        return self.filter(join_date__lte=on).filter(Q(left_on__isnull=True) | Q(left_on__gt=on))


class StaffMember(models.Model):
    """
    A doctor or nurse on a hospital's staff, with HR details only that hospital's admins can see.
    Nurses are records only (no login). A doctor's record can be linked to their MediConnect doctor account.
    """

    class Kind(models.TextChoices):
        DOCTOR = "doctor", "Doctor"
        NURSE = "nurse", "Nurse"
        # Other hospital staff (owner request 2026-11-18): shown on the "Other staff" page.
        LAB_TECHNICIAN = "lab_technician", "Lab technician"
        PHARMACIST = "pharmacist", "Pharmacist"
        RECEPTIONIST = "receptionist", "Receptionist"
        OFFICE = "office", "Office / admin staff"
        HOUSEKEEPING = "housekeeping", "Housekeeping"
        SECURITY = "security", "Security"
        OTHER = "other", "Other"

    hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.CASCADE, related_name="staff")
    kind = models.CharField(max_length=20, choices=Kind.choices)
    full_name = models.CharField(max_length=150)
    doctor = models.OneToOneField(
        "doctors.DoctorProfile", on_delete=models.SET_NULL, null=True, blank=True, related_name="staff_record",
        help_text="The doctor's MediConnect account, if they have one",
    )
    department = models.ForeignKey("hospitals.Department", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    designation = models.CharField(max_length=100, blank=True, help_text="e.g. Senior Consultant, Staff Nurse")
    # Staff pages (owner request 2026-11-22): shown on the person's page. For a doctor with a MediConnect
    # account, the account's specialization is shown when this is empty.
    specialization = models.CharField(max_length=120, blank=True, help_text="e.g. Cardiology, ICU nursing")
    qualification = models.CharField(max_length=200, blank=True, help_text="e.g. MBBS, MD · B.Sc Nursing")
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    # Home address (owner request 2026-12-15). Like phone and salary: the hospital's own pages only, never patients.
    address = models.CharField(max_length=300, blank=True)
    join_date = models.DateField()
    left_on = models.DateField(null=True, blank=True, help_text="Last day at the hospital, if they have left")
    monthly_salary = models.DecimalField(max_digits=10, decimal_places=2, help_text="In rupees")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = StaffQuerySet.as_manager()

    class Meta:
        db_table = "staff_member"
        ordering = ["full_name"]
        indexes = [models.Index(fields=["hospital", "kind"])]
        constraints = [
            models.CheckConstraint(condition=Q(monthly_salary__gte=0), name="staff_salary_not_negative"),
            models.CheckConstraint(condition=Q(doctor__isnull=True) | Q(kind="doctor"), name="staff_only_doctors_link_accounts"),
            models.CheckConstraint(condition=Q(left_on__isnull=True) | Q(left_on__gte=models.F("join_date")),
                                   name="staff_leaves_after_joining"),
        ]

    def __str__(self):
        return f"{self.full_name} ({self.get_kind_display()}, {self.hospital.name})"

    @property
    def is_active(self) -> bool:
        today = timezone.localdate()
        return self.join_date <= today and (self.left_on is None or self.left_on > today)


def employee_document_upload_to(instance, filename):
    import os
    import uuid

    ext = os.path.splitext(filename)[1].lower()
    owner = f"s{instance.staff_member_id}" if instance.staff_member_id else f"p{instance.provider_staff_id}"
    return f"employee-docs/{owner}/{uuid.uuid4().hex}{ext}"


class EmployeeDocument(models.Model):
    """
    An employee's ID proof or certificate copy (owner request 2026-12-22): Aadhaar, PAN, degree certificates.
    For a hospital's staff member or a lab's / pharmacy's employee. Private like medical records: only that
    business's own account opens it, through the API (staff/employee_docs.py); never patients or other businesses.
    """

    class Type(models.TextChoices):
        AADHAAR = "aadhaar", "Aadhaar card"
        PAN = "pan", "PAN card"
        DEGREE = "degree", "Degree certificate"
        OTHER = "other", "Other"

    staff_member = models.ForeignKey(StaffMember, on_delete=models.CASCADE, null=True, blank=True, related_name="documents")
    provider_staff = models.ForeignKey("providers.ProviderStaff", on_delete=models.CASCADE, null=True, blank=True,
                                       related_name="documents")
    doc_type = models.CharField(max_length=10, choices=Type.choices)
    label = models.CharField(max_length=100, blank=True, help_text="Which one, e.g. B.Pharm; needed for Other")
    file = models.FileField(upload_to=employee_document_upload_to, storage=private_storage, max_length=255)
    original_name = models.CharField(max_length=255)
    content_type = models.CharField(max_length=50)
    size = models.PositiveIntegerField()
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    uploaded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "employee_document"
        ordering = ["doc_type", "uploaded_at"]
        constraints = [
            models.CheckConstraint(
                condition=(Q(staff_member__isnull=False, provider_staff__isnull=True)
                           | Q(staff_member__isnull=True, provider_staff__isnull=False)),
                name="employee_document_one_owner"),
        ]

    def __str__(self):
        return f"{self.get_doc_type_display()} ({self.staff_member or self.provider_staff})"
