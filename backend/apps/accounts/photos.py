"""
Profile photos for every role (owner request 2026-12-07).

What is stored: never the uploaded file itself. The server opens it as an image (Pillow), turns it the right
way up, crops the middle square, shrinks it to 400×400 and saves a fresh JPEG: so it's always a real image, small,
and has none of the hidden data (EXIF) a phone puts in photos, like the GPS spot where it was taken.

Who sees it (owner decisions 2026-12-07):
- a doctor's photo, and a hospital's, lab's or pharmacy's logo: everyone, like the rest of their public page
  (a plain image link, so lists can show it: GET /api/photos/<user_id>/<version>/);
- a patient's photo: the patient, and doctors and hospital accounts who look the patient up by patient ID
  (GET /api/records/patients/<patient_id>/photo/); never other patients, labs or pharmacies;
- the platform admin's: only themselves.

  GET    /api/auth/me/photo/      my own photo (any role)
  POST   /api/auth/me/photo/      multipart {photo}: upload or replace
  DELETE /api/auth/me/photo/      remove it (initials are shown again)
"""

import io

from django.core.files.base import ContentFile
from django.db import transaction
from django.http import FileResponse, Http404
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from .models import ProfilePhoto, User

PUBLIC_ROLES = {"doctor", "hospital", "lab", "pharmacy"}  # their photo/logo is shown to patients
MAX_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 40_000_000  # bigger than any phone camera; stops "decompression bomb" files that explode in memory
SIZE = 400
FORMATS = {"JPEG", "PNG", "WEBP"}


def process_photo(upload) -> bytes:
    """The checked, square, 400×400 JPEG without hidden data. Raises ValidationError with a plain message."""
    from PIL import Image, ImageOps, UnidentifiedImageError

    if upload is None:
        raise ValidationError({"photo": "Choose a photo."})
    if upload.size > MAX_BYTES:
        raise ValidationError({"photo": "The photo is too large. The limit is 5 MB."})
    if upload.size == 0:
        raise ValidationError({"photo": "The file is empty."})
    try:
        upload.seek(0)
        with Image.open(upload) as probe:  # reads only the header: format and size
            if probe.format not in FORMATS:
                raise ValidationError({"photo": "Only JPG, PNG and WEBP photos can be uploaded."})
            if probe.width * probe.height > MAX_PIXELS:
                raise ValidationError({"photo": "This picture is too big. Use a normal photo or a smaller image."})
            probe.verify()  # a damaged or fake file fails here
        upload.seek(0)
        with Image.open(upload) as img:
            img = ImageOps.exif_transpose(img)  # phone photos stored sideways are turned upright
            if img.mode in ("RGBA", "LA", "P"):  # a transparent logo goes on white
                img = img.convert("RGBA")
                ground = Image.new("RGB", img.size, "white")
                ground.paste(img, mask=img.getchannel("A"))
                img = ground
            img = ImageOps.fit(img.convert("RGB"), (SIZE, SIZE), Image.Resampling.LANCZOS)  # the middle square
            out = io.BytesIO()
            img.save(out, "JPEG", quality=85, optimize=True)  # a new file: no EXIF, no GPS, nothing else
            return out.getvalue()
    except ValidationError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise ValidationError({"photo": "This doesn't look like a real photo. Use a JPG, PNG or WEBP picture."})


def save_photo(user, upload) -> ProfilePhoto:
    data = process_photo(upload)
    with transaction.atomic():
        photo = ProfilePhoto.objects.select_for_update().filter(user=user).first()
        old = photo.file.name if photo else None
        photo = photo or ProfilePhoto(user=user)
        photo.file.save("photo.jpg", ContentFile(data), save=False)
        photo.save()
        if old:
            storage = photo.file.storage
            transaction.on_commit(lambda: storage.delete(old))  # the old picture goes once the new one is saved
    return photo


def photo_of(user) -> ProfilePhoto | None:
    """Read fresh from the database (not user.profile_photo, which Django may keep from before a replace)."""
    return ProfilePhoto.objects.filter(user=user).first() if user else None


def _link(photo) -> str | None:
    return f"/api/photos/{photo.user_id}/{photo.version}/" if photo else None


def public_photo_url(user) -> str | None:
    """A doctor's photo or a business's logo, as a plain image link anyone can open; None for patients and admins."""
    return _link(photo_of(user)) if user and user.role in PUBLIC_ROLES else None


def hospital_logo_url(hospital) -> str | None:
    """The logo the hospital's own account uploaded (its profile photo); None without an account or a logo."""
    if hospital is None:
        return None
    return _link(ProfilePhoto.objects.filter(user__hospital_admin__hospital=hospital, user__role="hospital",
                                             user__is_active=True).order_by("-updated_at").first())


def provider_logo_url(provider) -> str | None:
    """The logo a lab's or pharmacy's own account uploaded."""
    if provider is None:
        return None
    return _link(ProfilePhoto.objects.filter(user__provider_account__provider=provider, user__role__in=("lab", "pharmacy"),
                                             user__is_active=True).order_by("-updated_at").first())


def _file(photo, cache: str):
    response = FileResponse(photo.file.open("rb"), content_type="image/jpeg")
    response["Cache-Control"] = cache
    return response


class MyPhotoView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        photo = photo_of(request.user)
        if photo is None:
            raise Http404
        return _file(photo, "private, no-store")

    def post(self, request):
        photo = save_photo(request.user, request.FILES.get("photo"))
        return Response({"photo_version": photo.version, "photo_url": public_photo_url(request.user)}, status=201)

    def delete(self, request):
        photo = photo_of(request.user)
        if photo:
            photo.delete()  # the file goes on commit (signals.py)
        return Response(status=204)


class PublicPhotoView(APIView):
    """A doctor's photo or a business's logo. The version in the link changes with each new photo."""

    permission_classes = [AllowAny]
    authentication_classes = []  # a plain <img> link: no login involved

    def get(self, request, user_id, version):
        user = User.objects.filter(pk=user_id, is_active=True, role__in=PUBLIC_ROLES).first()
        photo = photo_of(user) if user else None
        if photo is None:
            raise Http404  # patients' and admins' photos are never public, as if they didn't exist
        # Kept a year when the link names the current photo (a new photo gets a new link); otherwise briefly.
        return _file(photo, "public, max-age=31536000, immutable" if version == photo.version else "public, max-age=60")


class PatientPhotoView(APIView):
    """A patient's photo for the doctors and hospital accounts who look the patient up (the general patient ID)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "record_lookup"  # same speed limit as the lookup itself: too slow for guessing IDs

    def get(self, request, patient_id):
        from apps.records.services import may_open_records

        from .models import PatientProfile

        if not may_open_records(request.user):  # doctors and hospital accounts (and the platform admin)
            raise Http404
        profile = PatientProfile.objects.select_related("user").filter(patient_id=patient_id.strip().upper()).first()
        photo = photo_of(profile.user) if profile else None
        if photo is None:
            raise Http404
        return _file(photo, "private, no-store")
