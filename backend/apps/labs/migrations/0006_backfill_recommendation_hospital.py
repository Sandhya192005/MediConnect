"""Fill in the hospital of recommendations made before it existed (connections phase 2, 2026-12-01):
the hospital the recommending doctor works at now (the best we know)."""

from django.db import migrations


def forward(apps, schema_editor):
    LabRecommendation = apps.get_model("labs", "LabRecommendation")
    DoctorProfile = apps.get_model("doctors", "DoctorProfile")
    hospital_of = dict(DoctorProfile.objects.filter(hospital__isnull=False).values_list("user_id", "hospital_id"))
    for r in LabRecommendation.objects.filter(hospital__isnull=True, doctor__isnull=False):
        if r.doctor_id in hospital_of:
            r.hospital_id = hospital_of[r.doctor_id]
            r.save(update_fields=["hospital"])


class Migration(migrations.Migration):
    dependencies = [
        ("labs", "0005_labrecommendation_hospital"),
        ("doctors", "0002_alter_doctorprofile_table"),
    ]
    operations = [migrations.RunPython(forward, migrations.RunPython.noop)]
