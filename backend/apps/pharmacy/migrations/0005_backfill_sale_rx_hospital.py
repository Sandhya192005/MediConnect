"""Fill in rx_hospital for sales made before it existed (2026-12-02), from the prescription they're linked to."""

from django.db import migrations


def forward(apps, schema_editor):
    Sale = apps.get_model("pharmacy", "Sale")
    for s in Sale.objects.filter(rx_hospital__isnull=True, prescription__issued_by_hospital__isnull=False).select_related("prescription"):
        s.rx_hospital_id = s.prescription.issued_by_hospital_id
        s.save(update_fields=["rx_hospital"])


class Migration(migrations.Migration):
    dependencies = [
        ("pharmacy", "0004_sale_rx_hospital"),
        ("records", "0008_backfill_issued_by_hospital"),
    ]
    operations = [migrations.RunPython(forward, migrations.RunPython.noop)]
