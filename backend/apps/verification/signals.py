from django.db import transaction
from django.db.models.signals import post_delete
from django.dispatch import receiver

from .models import BusinessDocument


@receiver(post_delete, sender=BusinessDocument)
def delete_document_file(sender, instance, **kwargs):
    """Deleting a document (or the whole business) removes its file, once the delete is committed."""
    if instance.file:
        storage, name = instance.file.storage, instance.file.name
        transaction.on_commit(lambda: storage.delete(name))
