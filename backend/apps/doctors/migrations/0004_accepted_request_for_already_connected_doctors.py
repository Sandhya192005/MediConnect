"""
Doctors who were connected before doctor connection requests existed (kept connected, owner decision 2026-12-17)
had no request, so Connection Requests → Doctors → Accepted didn't list them (owner report 2026-12-18).
Give each such doctor one accepted request, dated when they were connected.
"""

from django.db import migrations


def add_accepted_requests(apps, schema_editor):
    DoctorProfile = apps.get_model("doctors", "DoctorProfile")
    Request = apps.get_model("doctors", "DoctorConnectionRequest")
    for doctor in DoctorProfile.objects.filter(is_verified=True, connection_requests__isnull=True):
        req = Request.objects.create(doctor=doctor, status="approved", decided_at=doctor.verified_at,
                                     admin_note="Connected before connection requests existed.")
        if doctor.verified_at:  # created_at is auto_now_add: set the real date afterwards
            Request.objects.filter(pk=req.pk).update(created_at=doctor.verified_at)


class Migration(migrations.Migration):
    dependencies = [("doctors", "0003_doctorprofile_is_verified_doctorprofile_verified_at_and_more")]

    operations = [migrations.RunPython(add_accepted_requests, migrations.RunPython.noop)]
