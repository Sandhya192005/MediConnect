"""Daily stock alerts for pharmacies (owner request 2026-11-30, lab & pharmacy Step 7). Celery Beat runs it each morning."""

from celery import shared_task
from django.contrib.auth import get_user_model

from apps.providers.models import Provider


@shared_task
def stock_alerts() -> int:
    """One in-app notification per pharmacy account that has something to act on. Returns how many were sent."""
    from apps.notifications.realtime import create_notification

    from .sales import stock_alert_text

    sent = 0
    users = get_user_model().objects.filter(is_active=True)
    for pharmacy in Provider.objects.filter(kind=Provider.Kind.PHARMACY):
        text = stock_alert_text(pharmacy)
        if not text:
            continue  # all is well: no notification
        for user in users.filter(provider_account__provider=pharmacy):
            create_notification(user, "pharmacy_stock_alert", "Stock check", text[:300], link="/pharmacy/medicines?show=low")
            sent += 1
    return sent
