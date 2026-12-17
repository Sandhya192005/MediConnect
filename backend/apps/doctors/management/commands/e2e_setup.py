"""
Fixed test data for the Playwright end-to-end tests (e2e/). Run before every test run:

    docker compose exec backend python manage.py e2e_setup

Creates (or resets) only its own e2e.* users and two E2E hospitals, then prints their ids as JSON.
It never touches other data, and refuses to run unless DEBUG is on (so never on a real server).
"""

import json
from datetime import datetime, time, timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.gis.geos import Point
from django.core.cache import cache
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import PatientProfile
from apps.appointments.models import Appointment, AppointmentRequest, ExternalAppointment
from apps.billing.models import PaymentSlip
from apps.records.models import MedicalRecord, RecordAccess
from apps.staff.models import HospitalAdmin, HospitalPatient, StaffMember
from apps.doctors.models import DoctorProfile, WeeklyAvailability
from apps.hospitals.models import Department, Hospital

User = get_user_model()
PASSWORD = "E2e@12345"
PATIENT_EMAIL = "e2e.patient@mediconnect.dev"
NO_SHOW_PATIENT_EMAIL = "e2e.noshow@mediconnect.dev"
DOCTOR_EMAIL = "e2e.doctor@mediconnect.dev"
ADMIN_EMAIL = "e2e.admin@mediconnect.dev"  # hospital admin of "E2E Partner Hospital"
PLATFORM_EMAIL = "e2e.platform@mediconnect.dev"  # platform admin (superuser)
NEW_USER_PREFIX = "e2e.new."  # accounts created by the sign-up test, deleted on the next run
# Chennai, a few km from the real hospitals: the map test puts the browser here.
LAT, LNG = 13.0500, 80.2400


class Command(BaseCommand):
    help = "Reset the fixed data used by the Playwright end-to-end tests"

    @transaction.atomic
    def handle(self, *args, **options):
        if not settings.DEBUG:
            raise CommandError("e2e_setup only runs with DEBUG=1 (it resets test accounts).")

        User.objects.filter(email__startswith=NEW_USER_PREFIX, email__endswith="@mediconnect.dev").delete()
        Hospital.objects.filter(name__startswith="E2E Signup Hospital").delete()  # from the hospital sign-up test
        Department.objects.filter(name__startswith="E2E Dept ").delete()  # typed in hospital-profile.spec (2026-11-24)

        patient = self._user(PATIENT_EMAIL, "patient", "Esha", "Patient")
        doctor_user = self._user(DOCTOR_EMAIL, "doctor", "Eshwar", "Testdoctor")

        # A partner hospital with one bookable doctor who works every day, all day (so tests can always book).
        cardiology, _ = Department.objects.get_or_create(name="Cardiology")
        partner, _ = Hospital.objects.update_or_create(
            name="E2E Partner Hospital",
            defaults=dict(address="1 Test Street", city="Chennai", state="Tamil Nadu", source="manual",
                          is_approved=True, location=Point(LNG, LAT, srid=4326), location_verified=True),
        )
        partner.departments.add(cardiology)
        # A hospital admin for the partner hospital (Step 4), with no staff records at the start of each run.
        # The hospital account (role "hospital", 2026-11-19) logs in with the hospital's email.
        admin_user = self._user(ADMIN_EMAIL, "hospital", partner.name, "")
        HospitalAdmin.objects.update_or_create(user=admin_user, defaults={"hospital": partner})
        Hospital.objects.filter(pk=partner.pk).update(email=ADMIN_EMAIL)
        StaffMember.objects.filter(hospital=partner).delete()
        # Patient Management (2026-11-21): patients the test hospital created go, and its added-patient list is reset.
        User.objects.filter(hospital_links__created_account=True, hospital_links__hospital=partner).delete()
        HospitalPatient.objects.filter(hospital=partner).delete()
        PaymentSlip.objects.filter(hospital=partner).delete()  # payment slips (2026-11-21) start fresh too
        # A platform admin (superuser) for the platform analytics tests. e2e_setup only runs with DEBUG on.
        platform_user = self._user(PLATFORM_EMAIL, "admin", "Priya", "Platform")
        platform_user.is_superuser = platform_user.is_staff = True
        platform_user.save(update_fields=["is_superuser", "is_staff"])

        doctor = DoctorProfile.objects.get(user=doctor_user)
        doctor.hospital, doctor.department = partner, cardiology
        doctor.specialization, doctor.qualification, doctor.fee = "Cardiologist", "MBBS, MD", 700
        doctor.experience_years, doctor.slot_minutes, doctor.is_active = 9, 30, True
        doctor.is_verified, doctor.verified_at = True, timezone.now()  # connected with MediConnect (2026-12-17)
        doctor.connection_requests.all().delete()
        doctor.documents.all().delete()
        doctor.save()
        WeeklyAvailability.objects.filter(doctor=doctor).delete()
        WeeklyAvailability.objects.bulk_create(
            [WeeklyAvailability(doctor=doctor, weekday=d, start_time=time(6), end_time=time(22)) for d in range(7)]
        )
        Appointment.objects.filter(doctor=doctor).delete()  # fresh calendar every run
        # No-show test (2026-11-20): a visit two days ago that the hourly job already auto-completed, for its
        # own patient (so the "Didn't come" button is the only one with that name).
        missed_patient = self._user(NO_SHOW_PATIENT_EMAIL, "patient", "Mani", "Noshow")
        missed_patient.notifications.all().delete()
        two_days_ago = timezone.make_aware(datetime.combine(timezone.localdate() - timedelta(days=2), time(10)))
        missed = Appointment.objects.create(
            patient=missed_patient, doctor=doctor, start=two_days_ago, end=two_days_ago + timedelta(minutes=30),
            status=Appointment.Status.COMPLETED, reason="E2E missed visit",
        )

        # Not a partner: its "website" is our mock hospital site (the only site tests may read).
        mock, _ = Hospital.objects.update_or_create(
            name="E2E Mock Website Hospital",
            defaults=dict(address="2 Test Street", city="Chennai", state="Tamil Nadu", source="scraped",
                          is_approved=False, website="http://mockhospital/", website_source="",
                          location=Point(LNG + 0.01, LAT, srid=4326), location_verified=False,
                          scraped_at=None, source_url="", booking_url="", scraped_info=None),
        )
        mock.scraped_doctors.all().delete()
        mock.scrape_jobs.all().delete()

        # A lab on the patient's map whose "website" is the mock site's lab page (2026-12-04, map phase C).
        from apps.providers.models import MapPlace, PlaceWebsite

        mock_place, _ = MapPlace.objects.update_or_create(
            osm_id="e2e/mock-lab",
            defaults=dict(kind="lab", name="E2E Mock City Labs", address="12 Test Street", city="Chennai",
                          website="http://mockhospital/lab/", phone="", opening_hours="",
                          location=Point(LNG + 0.003, LAT, srid=4326), last_seen_at=timezone.now()),
        )
        PlaceWebsite.objects.filter(place=mock_place).delete()  # unread again

        for user in (patient, doctor_user):
            user.notifications.all().delete()
            user.chat_sessions.all().delete()
        AppointmentRequest.objects.filter(patient=patient).delete()
        ExternalAppointment.objects.filter(patient=patient).delete()
        MedicalRecord.objects.filter(patient=patient).delete()  # files are removed after commit (records/signals.py)
        RecordAccess.objects.filter(patient=patient).delete()
        cache.delete(f"scrape:quota:{patient.id}")  # the website-read test must not hit the hourly limit
        cache.delete(f"chat:rl:{patient.id}")

        # Search index: update now instead of waiting for the background worker.
        transaction.on_commit(lambda: self._index(doctor.id, [partner.id, mock.id]))

        self.stdout.write(json.dumps({
            "password": PASSWORD,
            "patient": {"email": PATIENT_EMAIL, "id": patient.id,
                        "patient_id": PatientProfile.for_user(patient).patient_id},
            "doctor": {"email": DOCTOR_EMAIL, "id": doctor.id, "name": str(doctor)},
            "admin": {"email": ADMIN_EMAIL},
            "platform": {"email": PLATFORM_EMAIL},
            "partner_hospital": {"id": partner.id, "name": partner.name},
            "mock_hospital": {"id": mock.id, "name": mock.name},
            "mock_place": {"id": mock_place.id, "name": mock_place.name},
            "location": {"lat": LAT, "lng": LNG},
            "no_show": {"email": NO_SHOW_PATIENT_EMAIL, "name": "Mani Noshow", "appointment": missed.id},
        }))

    def _user(self, email, role, first, last):
        user, _ = User.objects.get_or_create(email=email, defaults={"role": role})
        user.role, user.first_name, user.last_name, user.is_active = role, first, last, True
        user.set_password(PASSWORD)
        user.save()
        return user

    def _index(self, doctor_id, hospital_ids):
        from apps.search.documents import index_doctor, index_hospitals_bulk
        from apps.search.indexes import es, index_name

        try:
            index_hospitals_bulk(hospital_ids)
            index_doctor(doctor_id)
            es().indices.refresh(index=[index_name("doctors"), index_name("hospitals")])
        except Exception as e:  # search down: the search test will fail with a clear message, others still run
            self.stderr.write(f"Search index not updated: {e}")
