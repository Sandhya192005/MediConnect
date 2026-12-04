"""Background jobs for the profit share (map phase D, 2026-12-04): the "automation agent" is Celery."""

from celery import shared_task


@shared_task
def compute_sale_share_task(sale_id: int):
    from .shares import compute_sale

    entry = compute_sale(sale_id)
    return str(entry.hospital_share) if entry else None


@shared_task
def compute_lab_bill_share_task(bill_id: int):
    from .shares import compute_lab_bill

    entry = compute_lab_bill(bill_id)
    return str(entry.hospital_share) if entry else None


@shared_task
def recompute_link_shares_task(link_id: int):
    from .shares import recompute_link

    return recompute_link(link_id)
