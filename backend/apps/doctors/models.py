from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models

from apps.hospitals.models import Department, Hospital


class DoctorProfile(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="doctor_profile")
    # Empty until the doctor fills in their profile.
    hospital = models.ForeignKey(Hospital, on_delete=models.SET_NULL, null=True, blank=True, related_name="doctors")
    department = models.ForeignKey(Department, on_delete=models.SET_NULL, null=True, blank=True, related_name="doctors")
    specialization = models.CharField(max_length=120, blank=True)
    qualification = models.CharField(max_length=200, blank=True)
    experience_years = models.PositiveSmallIntegerField(default=0)
    fee = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    bio = models.TextField(blank=True)
    slot_minutes = models.PositiveSmallIntegerField(default=15)
    is_active = models.BooleanField(default=True)
    # Connected with MediConnect (owner request 2026-12-17): the platform admin checked the doctor's documents.
    # Until then patients can't book the doctor and the doctor can't open patient records. Doctors who had an
    # account before the rule were kept connected (migration 0005).
    is_verified = models.BooleanField(default=False)
    verified_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "doctor_profile"
        ordering = ["user__first_name"]

    def __str__(self):
        return f"Dr. {self.user.get_full_name() or self.user.email}"

    @property
    def is_bookable(self):
        return bool(self.is_active and self.is_verified and self.hospital_id and self.hospital.is_approved)

    @property
    def is_approved(self):
        """Same name as on a hospital, lab or pharmacy, so the shared document rules work for doctors too."""
        return self.is_verified


class DoctorConnectionRequest(models.Model):
    """
    A doctor asks MediConnect to connect them (owner request 2026-12-17), with their documents (verification app):
    the same request / approve / decline / ask-for-changes / withdraw / leave flow as a hospital's.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Waiting for MediConnect"
        APPROVED = "approved", "Connected"
        DECLINED = "declined", "Declined"
        DISCONNECTED = "disconnected", "Disconnected"
        CHANGES = "changes", "Changes requested"
        WITHDRAWN = "withdrawn", "Withdrawn"
        LEFT = "left", "Left MediConnect"

    doctor = models.ForeignKey(DoctorProfile, on_delete=models.CASCADE, related_name="connection_requests")
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    message = models.CharField(max_length=500, blank=True)
    status = models.CharField(max_length=15, choices=Status.choices, default=Status.PENDING)
    admin_note = models.CharField(max_length=500, blank=True)
    decided_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    decided_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "doctor_connection_request"
        ordering = ["-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["doctor"], condition=models.Q(status="pending"),
                                    name="one_pending_connection_request_per_doctor"),
        ]

    def __str__(self):
        return f"{self.doctor} ({self.status})"


class WeeklyAvailability(models.Model):
    """A block of working hours on one weekday, e.g. Monday 09:00–13:00."""

    class Weekday(models.IntegerChoices):
        MON = 0, "Monday"
        TUE = 1, "Tuesday"
        WED = 2, "Wednesday"
        THU = 3, "Thursday"
        FRI = 4, "Friday"
        SAT = 5, "Saturday"
        SUN = 6, "Sunday"

    doctor = models.ForeignKey(DoctorProfile, on_delete=models.CASCADE, related_name="availability")
    weekday = models.PositiveSmallIntegerField(choices=Weekday.choices)
    start_time = models.TimeField()
    end_time = models.TimeField()

    class Meta:
        ordering = ["weekday", "start_time"]

    def clean(self):
        if self.start_time >= self.end_time:
            raise ValidationError("End time must be after start time.")

    def __str__(self):
        return f"{self.get_weekday_display()} {self.start_time:%H:%M}-{self.end_time:%H:%M}"
