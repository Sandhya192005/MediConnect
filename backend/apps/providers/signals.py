"""
The profit share's trigger (map phase D, 2026-12-04): whenever a pharmacy sale or a lab bill is saved (made,
edited, paid, reopened, cancelled), work out its share again in the background, once the change is committed.
"""

from django.db import transaction
from django.db.models.signals import post_save
from django.dispatch import receiver


@receiver(post_save, sender="pharmacy.Sale")
def sale_saved(sender, instance, **kwargs):
    from .tasks import compute_sale_share_task

    transaction.on_commit(lambda pk=instance.pk: compute_sale_share_task.delay(pk))


@receiver(post_save, sender="labs.LabBill")
def lab_bill_saved(sender, instance, **kwargs):
    from .tasks import compute_lab_bill_share_task

    transaction.on_commit(lambda pk=instance.pk: compute_lab_bill_share_task.delay(pk))
