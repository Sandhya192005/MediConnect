"""Fill in issued_by_hospital for records made before it existed (connections phase 2, 2026-12-01):
a hospital's upload → that hospital; a doctor's upload → the hospital the doctor works at now (the best we know)."""

from django.db import migrations


def forward(apps, schema_editor):
    MedicalRecord = apps.get_model("records", "MedicalRecord")
    DoctorProfile = apps.get_model("doctors", "DoctorProfile")
    for r in MedicalRecord.objects.filter(issued_by_hospital__isnull=True, uploaded_by_hospital__isnull=False):
        r.issued_by_hospital_id = r.uploaded_by_hospital_id
        r.save(update_fields=["issued_by_hospital"])
    hospital_of = dict(DoctorProfile.objects.filter(hospital__isnull=False).values_list("user_id", "hospital_id"))
    for r in MedicalRecord.objects.filter(issued_by_hospital__isnull=True, uploaded_by_hospital__isnull=True,
                                          uploaded_by_provider__isnull=True, uploaded_by__role="doctor"):
        if r.uploaded_by_id in hospital_of:
            r.issued_by_hospital_id = hospital_of[r.uploaded_by_id]
            r.save(update_fields=["issued_by_hospital"])


class Migration(migrations.Migration):
    dependencies = [
        ("records", "0007_medicalrecord_issued_by_hospital"),
        ("doctors", "0002_alter_doctorprofile_table"),
    ]
    operations = [migrations.RunPython(forward, migrations.RunPython.noop)]
