"""Profile photos for every role (owner request 2026-12-07)."""

import io

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image
from rest_framework.test import APIClient

from apps.accounts.models import PatientProfile, ProfilePhoto

User = get_user_model()
ME = "/api/auth/me/photo/"


def client_for(user=None):
    c = APIClient()
    if user:
        c.force_authenticate(user)
    return c


def picture(fmt="JPEG", size=(900, 600), color=(30, 90, 160), gps=False, mode="RGB", name=None):
    """A made-up picture; with gps=True it carries a GPS location in its hidden data, like a phone photo."""
    img = Image.new(mode, size, color)
    out = io.BytesIO()
    extra = {}
    if gps:
        exif = Image.Exif()
        exif[0x8825] = {1: "N", 2: (13.0, 4.0, 0.0), 3: "E", 4: (80.0, 15.0, 0.0)}  # GPS: Chennai
        exif[0x010F] = "PhoneMaker"  # camera make
        extra["exif"] = exif
    img.save(out, fmt, **extra)
    ext = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp"}[fmt]
    return SimpleUploadedFile(name or f"me.{ext}", out.getvalue(), content_type=f"image/{ext}")


def body(response) -> bytes:
    return b"".join(response.streaming_content)


@pytest.fixture
def people(db):
    patient = User.objects.create_user("pat@example.com", "pw", role="patient", first_name="Asha")
    other_patient = User.objects.create_user("other@example.com", "pw", role="patient")
    doctor = User.objects.create_user("doc@example.com", "pw", role="doctor")
    hospital = User.objects.create_user("desk@hosp.example", "pw", role="hospital")
    lab = User.objects.create_user("lab@lab.example", "pw", role="lab")
    admin = User.objects.create_superuser("boss@example.com", "pw", role="admin")
    return {"patient": patient, "other": other_patient, "doctor": doctor, "hospital": hospital, "lab": lab, "admin": admin}


def test_a_photo_is_checked_squared_and_has_no_hidden_location(people):
    c = client_for(people["patient"])
    assert c.get(ME).status_code == 404  # none yet
    assert client_for(people["patient"]).get("/api/auth/me/").json()["photo_version"] is None

    up = picture(gps=True)
    with Image.open(io.BytesIO(up.read())) as original:
        assert original.getexif().get_ifd(0x8825)  # the upload really has a GPS location
    up.seek(0)
    r = c.post(ME, {"photo": up}, format="multipart")
    assert r.status_code == 201, r.json()
    me = c.get("/api/auth/me/").json()
    assert me["photo_version"] == r.json()["photo_version"] and me["photo_url"] is None  # a patient's is never public

    got = c.get(ME)
    assert got.status_code == 200 and got["Content-Type"] == "image/jpeg" and got["Cache-Control"] == "private, no-store"
    with Image.open(io.BytesIO(body(got))) as saved:
        assert (saved.format, saved.size) == ("JPEG", (400, 400))
        assert not saved.getexif()  # no GPS, no camera details: a fresh file


@pytest.mark.parametrize("fmt,mode,color", [("PNG", "RGBA", (0, 0, 0, 0)), ("WEBP", "RGB", (200, 10, 10))])
def test_png_logos_and_webp_photos_work(people, fmt, mode, color):
    c = client_for(people["lab"])
    assert c.post(ME, {"photo": picture(fmt, mode=mode, color=color, size=(300, 500))}, format="multipart").status_code == 201
    with Image.open(io.BytesIO(body(c.get(ME)))) as saved:
        assert saved.size == (400, 400)
        if fmt == "PNG":  # a transparent logo is put on white
            assert saved.getpixel((200, 200)) == (255, 255, 255)


def test_files_that_are_not_photos_are_refused(people, monkeypatch, settings):
    c = client_for(people["doctor"])
    fake = SimpleUploadedFile("me.jpg", b"MZ this is a program, not a photo", content_type="image/jpeg")
    assert "real photo" in str(c.post(ME, {"photo": fake}, format="multipart").json())
    gif = io.BytesIO()
    Image.new("RGB", (10, 10)).save(gif, "GIF")
    r = c.post(ME, {"photo": SimpleUploadedFile("me.gif", gif.getvalue())}, format="multipart")
    assert "JPG, PNG and WEBP" in str(r.json())
    assert "Choose a photo" in str(c.post(ME, {}, format="multipart").json())

    from apps.accounts import photos

    monkeypatch.setattr(photos, "MAX_BYTES", 100)
    assert "too large" in str(c.post(ME, {"photo": picture()}, format="multipart").json())
    monkeypatch.setattr(photos, "MAX_BYTES", 5 * 1024 * 1024)
    monkeypatch.setattr(photos, "MAX_PIXELS", 1000)  # a "decompression bomb" is refused before it's opened in full
    assert "too big" in str(c.post(ME, {"photo": picture()}, format="multipart").json())
    assert not ProfilePhoto.objects.exists()


def test_a_new_photo_replaces_the_old_one_and_remove_deletes_it(people, django_capture_on_commit_callbacks):
    c = client_for(people["doctor"])
    with django_capture_on_commit_callbacks(execute=True):
        c.post(ME, {"photo": picture()}, format="multipart")
    first = ProfilePhoto.objects.get()
    storage, old = first.file.storage, first.file.name
    with django_capture_on_commit_callbacks(execute=True):
        c.post(ME, {"photo": picture(color=(200, 0, 0))}, format="multipart")
    assert ProfilePhoto.objects.count() == 1 and not storage.exists(old)
    current = ProfilePhoto.objects.get().file.name
    with django_capture_on_commit_callbacks(execute=True):
        assert c.delete(ME).status_code == 204
    assert not ProfilePhoto.objects.exists() and not storage.exists(current)
    assert c.get("/api/auth/me/").json()["photo_version"] is None


def test_doctor_and_business_photos_are_public_patient_and_admin_photos_never(people):
    for role in ("doctor", "hospital", "lab", "patient", "admin"):
        client_for(people[role]).post(ME, {"photo": picture()}, format="multipart")
    anyone = APIClient()  # not logged in: a plain image link
    for role in ("doctor", "hospital", "lab"):
        url = client_for(people[role]).get("/api/auth/me/").json()["photo_url"]
        assert url == f"/api/photos/{people[role].id}/{ProfilePhoto.objects.get(user=people[role]).version}/"
        got = anyone.get(url)
        assert got.status_code == 200 and "immutable" in got["Cache-Control"]
        assert "immutable" not in anyone.get(f"/api/photos/{people[role].id}/1/")["Cache-Control"]  # an old link
    for role in ("patient", "admin"):
        assert client_for(people[role]).get("/api/auth/me/").json()["photo_url"] is None
        v = ProfilePhoto.objects.get(user=people[role]).version
        assert anyone.get(f"/api/photos/{people[role].id}/{v}/").status_code == 404
        assert client_for(people["doctor"]).get(f"/api/photos/{people[role].id}/{v}/").status_code == 404


def test_a_patients_photo_is_for_their_care_team_only(people):
    client_for(people["patient"]).post(ME, {"photo": picture()}, format="multipart")
    pid = PatientProfile.for_user(people["patient"]).patient_id
    url = f"/api/records/patients/{pid}/photo/"
    for role in ("doctor", "hospital", "admin"):  # who looks patients up by patient ID
        got = client_for(people[role]).get(url)
        assert got.status_code == 200 and got["Cache-Control"] == "private, no-store"
    assert client_for(people["doctor"]).get(url.replace(pid, pid.lower())).status_code == 200
    for role in ("other", "lab", "patient"):  # other patients, labs and pharmacies: never (own photo: /me/photo/)
        assert client_for(people[role]).get(url).status_code == 404
    assert APIClient().get(url).status_code == 401
    other_pid = PatientProfile.for_user(people["other"]).patient_id  # no photo: same answer as an unknown ID
    assert client_for(people["doctor"]).get(f"/api/records/patients/{other_pid}/photo/").status_code == 404
    assert client_for(people["doctor"]).get("/api/records/patients/P000000/photo/").status_code == 404


def test_deleting_an_account_deletes_its_photo(people, django_capture_on_commit_callbacks):
    client_for(people["doctor"]).post(ME, {"photo": picture()}, format="multipart")
    photo = ProfilePhoto.objects.get()
    storage, name = photo.file.storage, photo.file.name
    with django_capture_on_commit_callbacks(execute=True):
        people["doctor"].delete()
    assert not storage.exists(name)


def test_patients_see_doctor_photos_and_hospital_logos(people):
    """Phase 2: the links patients' pages use. Initials/icons (None) until a photo or logo is uploaded."""
    from apps.accounts.photos import hospital_logo_url
    from apps.doctors.serializers import DoctorSerializer
    from apps.hospitals.models import Hospital
    from apps.hospitals.serializers import HospitalSerializer
    from apps.staff.models import HospitalAdmin

    hospital = Hospital.objects.create(name="Logo Hospital", city="Chennai", is_approved=True)
    HospitalAdmin.objects.create(user=people["hospital"], hospital=hospital)
    doctor = people["doctor"].doctor_profile
    assert DoctorSerializer(doctor).data["photo_url"] is None
    assert HospitalSerializer(hospital).data["logo_url"] is None

    client_for(people["doctor"]).post(ME, {"photo": picture()}, format="multipart")
    client_for(people["hospital"]).post(ME, {"photo": picture("PNG")}, format="multipart")
    doc_link = DoctorSerializer(doctor).data["photo_url"]
    logo = HospitalSerializer(hospital).data["logo_url"]
    assert doc_link == f"/api/photos/{people['doctor'].id}/{ProfilePhoto.objects.get(user=people['doctor']).version}/"
    assert logo == hospital_logo_url(hospital) and logo.startswith(f"/api/photos/{people['hospital'].id}/")
    assert APIClient().get(logo).status_code == 200  # opens without a login, like the rest of the hospital page

    people["hospital"].is_active = False  # a switched-off hospital account: no logo shown
    people["hospital"].save()
    assert HospitalSerializer(hospital).data["logo_url"] is None
