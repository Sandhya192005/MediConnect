from django.apps import AppConfig


class VerificationConfig(AppConfig):
    """Documents a hospital, lab or pharmacy sends with its connection request (owner request 2026-12-04)."""

    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.verification"

    def ready(self):
        from . import signals  # noqa: F401  (deleting a document removes its file)
