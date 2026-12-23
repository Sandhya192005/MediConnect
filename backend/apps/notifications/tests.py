from datetime import time, timedelta

import pytest
from django.contrib.auth import get_user_model
from django.core import mail
from django.utils import timezone
from rest_framework.test import APIClient

from apps.appointments.models import Appointment
from apps.doctors.models import DoctorProfile, WeeklyAvailability
from apps.hospitals.models import Hospital

from .tasks import complete_past_appointments, send_due_reminders

User = get_user_model()


@pytest.fixture
def doctor():
    user = User.objects.create_user("doc@example.com", "pw", role="doctor", first_name="Doc")
    profile = DoctorProfile.objects.get(user=user)
    profile.hospital = Hospital.objects.create(name="Test Hospital", city="Chennai")
    profile.save()
    for wd in range(7):
        WeeklyAvailability.objects.create(doctor=profile, weekday=wd, start_time=time(0), end_time=time(23, 45))
    return profile


@pytest.fixture
def patient():
    return User.objects.create_user("pat@example.com", "pw", first_name="Pat")


def make_appt(doctor, patient, starts_in, created_ago=timedelta(days=3)):
    start = timezone.now() + starts_in
    appt = Appointment.objects.create(doctor=doctor, patient=patient, start=start, end=start + timedelta(minutes=15))
    Appointment.objects.filter(pk=appt.pk).update(created_at=timezone.now() - created_ago)
    return appt


@pytest.mark.django_db
def test_booking_emails_patient_and_doctor(doctor, patient, django_capture_on_commit_callbacks):
    c = APIClient()
    c.force_authenticate(patient)
    day = (timezone.localdate() + timedelta(days=2)).isoformat()
    slot = c.get(f"/api/doctors/{doctor.id}/slots/?date={day}").data["slots"][4]["start"]

    with django_capture_on_commit_callbacks(execute=True):
        res = c.post("/api/appointments/", {"doctor": doctor.id, "start": slot}, format="json")
    assert res.status_code == 201

    # Booking flow (2026-11-21): the patient gets "Booking received"; the doctor answers in the app.
    assert [m.to[0] for m in mail.outbox] == ["pat@example.com"]
    assert "Booking received" in mail.outbox[0].subject
    assert mail.outbox[0].alternatives  # has an HTML version too

    # Cancelling sends another pair
    mail.outbox.clear()
    with django_capture_on_commit_callbacks(execute=True):
        c.post(f"/api/appointments/{res.data['id']}/cancel/")
    assert len(mail.outbox) == 2
    assert "cancelled" in mail.outbox[0].subject


@pytest.mark.django_db
def test_slots_cache_is_refreshed_after_booking(doctor, patient, django_capture_on_commit_callbacks):
    c = APIClient()
    c.force_authenticate(patient)
    day = (timezone.localdate() + timedelta(days=2)).isoformat()
    slot = c.get(f"/api/doctors/{doctor.id}/slots/?date={day}").data["slots"][4]  # now cached
    assert slot["available"]
    with django_capture_on_commit_callbacks(execute=True):
        c.post("/api/appointments/", {"doctor": doctor.id, "start": slot["start"]}, format="json")
    assert c.get(f"/api/doctors/{doctor.id}/slots/?date={day}").data["slots"][4]["available"] is False


@pytest.mark.django_db
def test_reminders_sent_once(doctor, patient):
    make_appt(doctor, patient, starts_in=timedelta(hours=20))   # due for 24h reminder
    make_appt(doctor, patient, starts_in=timedelta(minutes=40))  # due for 24h + 1h reminders
    make_appt(doctor, patient, starts_in=timedelta(days=3))      # not due yet

    assert send_due_reminders() == 3
    subjects = sorted(m.subject for m in mail.outbox)
    assert sum("tomorrow" in s for s in subjects) == 2
    assert sum("1 hour" in s for s in subjects) == 1

    mail.outbox.clear()
    assert send_due_reminders() == 0  # nothing sent twice
    assert mail.outbox == []


@pytest.mark.django_db
def test_no_24h_reminder_for_last_minute_booking(doctor, patient):
    make_appt(doctor, patient, starts_in=timedelta(hours=5), created_ago=timedelta(minutes=10))
    assert send_due_reminders() == 0


@pytest.mark.django_db
def test_past_appointments_completed(doctor, patient):
    old = make_appt(doctor, patient, starts_in=-timedelta(hours=3))
    future = make_appt(doctor, patient, starts_in=timedelta(hours=3))
    assert complete_past_appointments() == 1
    old.refresh_from_db()
    future.refresh_from_db()
    assert old.status == "completed"
    assert future.status == "booked"


# ---- deleting notifications ----------------------------------------------------------

def _note(user, title="Hi", read=False):
    from .models import Notification

    return Notification.objects.create(user=user, kind="test", title=title, message="m", is_read=read)


def test_delete_one_notification(db):
    from .models import Notification

    me = User.objects.create_user("me@x.com", "pw", role="patient")
    other = User.objects.create_user("other@x.com", "pw", role="patient")
    unread, read, theirs = _note(me, "a"), _note(me, "b", read=True), _note(other, "c")
    c = APIClient()
    c.force_authenticate(me)

    res = c.delete(f"/api/notifications/{unread.id}/")
    assert res.status_code == 200 and res.data["unread"] == 0
    assert not Notification.objects.filter(pk=unread.pk).exists()
    assert c.delete(f"/api/notifications/{theirs.id}/").status_code == 404  # never someone else's
    assert Notification.objects.filter(pk=theirs.pk).exists()
    assert c.get("/api/notifications/").data["results"][0]["id"] == read.id


def test_clear_all_only_clears_mine(db):
    from .models import Notification

    me = User.objects.create_user("me@x.com", "pw", role="patient")
    other = User.objects.create_user("other@x.com", "pw", role="patient")
    _note(me), _note(me, read=True), _note(other)
    c = APIClient()
    c.force_authenticate(me)
    res = c.post("/api/notifications/clear/")
    assert res.status_code == 200 and res.data == {"unread": 0, "deleted": 2}
    assert Notification.objects.filter(user=me).count() == 0
    assert Notification.objects.filter(user=other).count() == 1
    assert APIClient().post("/api/notifications/clear/").status_code == 401  # must be logged in


@pytest.mark.django_db
def test_notification_links_point_at_the_exact_item(django_capture_on_commit_callbacks):
    """Owner request 2026-12-17 (phase 2): a notification opens its list with that item outlined (#kind-id)."""
    from apps.support.models import SupportRequest
    from apps.notifications.models import Notification
    from rest_framework.test import APIClient

    boss = User.objects.create_superuser("boss.links@example.com", "pw")
    pat = User.objects.create_user("pat.links@example.com", "pw", role="patient")
    c = APIClient()
    c.force_authenticate(pat)
    with django_capture_on_commit_callbacks(execute=True):
        r = c.post("/api/support/", {"topic": "other", "subject": "Login trouble", "message": "I can't log in."}, format="json")
    req = SupportRequest.objects.get(pk=r.json()["id"])
    assert Notification.objects.get(user=boss).link == f"/admin/support#support-{req.pk}"
    c.force_authenticate(boss)
    with django_capture_on_commit_callbacks(execute=True):
        c.post(f"/api/support/inbox/{req.pk}/reply/", {"reply": "Reset your password."}, format="json")
    assert Notification.objects.get(user=pat).link == f"/support#support-{req.pk}"


# ---- Notifications page: filters (owner request 2026-12-17) ----

@pytest.mark.django_db
def test_the_notifications_page_filters_by_recent_past_and_date(patient):
    from .models import Notification

    other = User.objects.create_user("other@example.com", "pw", role="doctor")
    now = timezone.now()

    def note(title, days_ago, user=patient):
        n = Notification.objects.create(user=user, kind="test", title=title, message="m")
        Notification.objects.filter(pk=n.pk).update(created_at=now - timedelta(days=days_ago))
        return n

    note("today", 0)
    note("three days", 3)
    note("ten days", 10)
    note("forty days", 40)
    note("not mine", 0, user=other)
    c = APIClient()
    c.force_authenticate(patient)

    def titles(query=""):
        r = c.get(f"/api/notifications/{query}")
        assert r.status_code == 200, r.data
        return [n["title"] for n in r.data["results"]], r.data["total"]

    assert titles() == (["today", "three days", "ten days", "forty days"], 4)  # never someone else's
    assert titles("?when=recent") == (["today", "three days"], 2)
    assert titles("?when=past") == (["ten days", "forty days"], 2)
    day = timezone.localtime(now - timedelta(days=10)).date().isoformat()
    assert titles(f"?date={day}") == (["ten days"], 1)
    assert titles(f"?date={day}&when=recent") == ([], 0)  # filters combine
    assert titles("?limit=1&offset=1") == (["three days"], 4)  # "Load more"
    for bad in ("?when=soon", "?date=17-12-2026", "?date=2026-02-30", "?limit=x"):
        assert c.get(f"/api/notifications/{bad}").status_code == 400, bad
    assert APIClient().get("/api/notifications/").status_code == 401


@pytest.mark.django_db
def test_the_notifications_page_searches_title_and_message(patient):
    """?q= (owner request 2026-12-22): every word, in the title or the message, any order and case; only yours."""
    from .models import Notification

    other = User.objects.create_user("other@example.com", "pw", role="doctor")
    Notification.objects.create(user=patient, kind="test", title="Appointment confirmed", message="Dr. Meena Rao on 24 Dec at 10:30")
    Notification.objects.create(user=patient, kind="test", title="Lab report ready", message="Your CBC from City Labs is ready")
    old = Notification.objects.create(user=patient, kind="test", title="Payment slip", message="City Care Hospital billed you")
    Notification.objects.filter(pk=old.pk).update(created_at=timezone.now() - timedelta(days=30))
    Notification.objects.create(user=other, kind="test", title="Appointment confirmed", message="Meena")
    c = APIClient()
    c.force_authenticate(patient)

    def titles(query):
        r = c.get(f"/api/notifications/{query}")
        assert r.status_code == 200, r.data
        return sorted(n["title"] for n in r.data["results"]), r.data["total"]

    assert titles("?q=meena") == (["Appointment confirmed"], 1)  # the message counts; never someone else's
    assert titles("?q=CITY") == (["Lab report ready", "Payment slip"], 2)  # any case
    assert titles("?q=labs%20city") == (["Lab report ready"], 1)  # every word, any order
    assert titles("?q=city&when=past") == (["Payment slip"], 1)  # combined with the other filters
    assert titles("?q=dental") == ([], 0)
    assert titles("?q=%20%20")[1] == 3  # blank = no search
    assert c.get("/api/notifications/?q=" + "a" * 5000).status_code == 200  # very long input is cut, not an error
