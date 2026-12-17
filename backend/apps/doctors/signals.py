from django.conf import settings
from django.db.models.signals import post_save
from django.dispatch import receiver

from .models import DoctorProfile


@receiver(post_save, sender=settings.AUTH_USER_MODEL)
def create_doctor_profile(sender, instance, created, **kwargs):
    """Every user who signs up as a doctor gets an (empty) profile, not yet connected with MediConnect (2026-12-17)."""
    if instance.role == "doctor" and created:
        from django.utils import timezone

        connected = settings.NEW_DOCTORS_CONNECTED
        DoctorProfile.objects.get_or_create(user=instance, defaults={
            "is_verified": connected, "verified_at": timezone.now() if connected else None})
    elif instance.role == "doctor":
        DoctorProfile.objects.get_or_create(user=instance)
