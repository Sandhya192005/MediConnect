from django.apps import AppConfig


class StaffConfig(AppConfig):
    """Hospital administration (Step 4): hospital admins and the hospital's staff records."""

    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.staff"

    def ready(self):
        from . import employee_docs  # noqa: F401  (connects the signal that deletes an employee document's file)
