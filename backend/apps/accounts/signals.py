from django.conf import settings
from django.db import transaction
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from .models import PatientProfile, ProfilePhoto


@receiver(post_delete, sender=ProfilePhoto)
def delete_photo_file(sender, instance, **kwargs):
    """Removing a photo (or the whole account) removes the picture from disk, once the delete is committed."""
    if instance.file:
        storage, name = instance.file.storage, instance.file.name
        transaction.on_commit(lambda: storage.delete(name))


@receiver(post_save, sender=settings.AUTH_USER_MODEL)
def create_patient_profile(sender, instance, created, **kwargs):
    """Every patient gets a patient ID as soon as the account exists."""
    if instance.role == "patient":
        PatientProfile.for_user(instance)
