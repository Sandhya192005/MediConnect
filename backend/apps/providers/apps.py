from django.apps import AppConfig


class ProvidersConfig(AppConfig):
    """Labs and pharmacies (owner request 2026-11-30): their own accounts, connection with MediConnect, employees."""

    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.providers"

    def ready(self):
        from . import signals  # noqa: F401  (the profit share's trigger, 2026-12-04)
