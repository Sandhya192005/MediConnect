from decimal import Decimal

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.db import transaction
from rest_framework import serializers

from apps.hospitals.models import Hospital

from .models import STAFF_KINDS_FOR, Provider, ProviderAccount, ProviderConnectionRequest, ProviderStaff

User = get_user_model()

MAX_MONTHLY_SALARY = Decimal("10000000")  # same sanity limit as hospital staff


def _clean(value) -> str:
    return " ".join(str(value or "").split())


class ProviderRegisterSerializer(serializers.Serializer):
    """
    POST /api/auth/register-provider/ — a lab or pharmacy signs up (owner request 2026-11-30).
    Like a hospital, the business itself is the account: it logs in with the business's email (role "lab" or
    "pharmacy"). It starts private until the platform admin approves its connection request.
    """

    kind = serializers.ChoiceField(choices=Provider.Kind.choices)
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True)
    name = serializers.CharField(max_length=200)
    city = serializers.CharField(max_length=100)
    phone = serializers.CharField(max_length=30, required=False, allow_blank=True)

    def validate_email(self, value):
        value = User.objects.normalize_email(value).lower()
        if User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return value

    def validate_password(self, value):
        validate_password(value)
        return value

    def validate_name(self, value):
        value = _clean(value)
        if len(value) < 3:
            raise serializers.ValidationError("Please enter the full name of your lab or pharmacy.")
        return value

    def validate_city(self, value):
        value = _clean(value).title()
        if len(value) < 2:
            raise serializers.ValidationError("Enter the city.")
        return value

    def create(self, data):
        phone = str(data.get("phone", "")).strip()
        with transaction.atomic():
            user = User.objects.create_user(
                email=data["email"], password=data["password"], role=data["kind"],
                first_name=data["name"][:150], last_name="", phone=phone[:20],  # greetings show the business name
            )
            provider = Provider.objects.create(
                kind=data["kind"], name=data["name"], city=data["city"], phone=phone, email=data["email"],
                is_approved=False, location=None, location_verified=False,  # private, and no invented pin
            )
            ProviderAccount.objects.create(user=user, provider=provider)
        return user

    def to_representation(self, user):
        return {"id": user.id, "email": user.email, "role": user.role}


class ProviderSerializer(serializers.ModelSerializer):
    """The business's own profile (GET/PATCH /api/provider/profile/)."""

    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    hospital = serializers.PrimaryKeyRelatedField(queryset=Hospital.objects.filter(is_approved=True),
                                                  required=False, allow_null=True)
    hospital_name = serializers.CharField(source="hospital.name", read_only=True, default=None)
    # The map pin (Step 9; patients' Pharmacies & Labs map): set by the business itself, so it counts as confirmed,
    # the same rule as a hospital's own pin. null + null removes it.
    latitude = serializers.FloatField(required=False, allow_null=True, min_value=-90, max_value=90)
    longitude = serializers.FloatField(required=False, allow_null=True, min_value=-180, max_value=180)

    class Meta:
        model = Provider
        fields = ["id", "kind", "kind_label", "name", "email", "phone", "address", "city", "hospital", "hospital_name",
                  "is_approved", "approved_at", "created_at", "latitude", "longitude", "location_verified"]
        read_only_fields = ["kind", "email", "is_approved", "approved_at", "created_at", "location_verified"]

    def to_representation(self, p):
        data = super().to_representation(p)
        data["latitude"] = p.location.y if p.location else None
        data["longitude"] = p.location.x if p.location else None
        return data

    def update(self, p, validated):
        if "latitude" in validated or "longitude" in validated:
            from django.contrib.gis.geos import Point

            lat, lng = validated.pop("latitude", None), validated.pop("longitude", None)
            if lat is None or lng is None:
                p.location, p.location_verified = None, False
            else:
                p.location, p.location_verified = Point(lng, lat, srid=4326), True
        return super().update(p, validated)

    def validate_name(self, value):
        value = _clean(value)
        if len(value) < 3:
            raise serializers.ValidationError("Please enter the full name.")
        return value

    def validate_city(self, value):
        value = _clean(value).title()
        if len(value) < 2:
            raise serializers.ValidationError("Enter the city.")
        return value

    def validate_address(self, value):
        return _clean(value)

    def validate(self, attrs):
        p = self.instance
        if ("latitude" in attrs) != ("longitude" in attrs) or (
                "latitude" in attrs and (attrs["latitude"] is None) != (attrs["longitude"] is None)):
            raise serializers.ValidationError({"latitude": "Send both latitude and longitude, or neither."})
        # Patients rely on a connected business's address and phone (same rule as hospitals).
        if p is not None and p.is_approved:
            for key, words in (("address", "address"), ("phone", "phone number")):
                if key in attrs and not str(attrs[key]).strip():
                    raise serializers.ValidationError({key: f"A connected business needs a {words} patients can use."})
        return attrs


class ProviderConnectionRequestSerializer(serializers.ModelSerializer):
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    provider_name = serializers.CharField(source="provider.name", read_only=True)
    provider_kind = serializers.CharField(source="provider.kind", read_only=True)
    provider_city = serializers.CharField(source="provider.city", read_only=True)
    provider_address = serializers.CharField(source="provider.address", read_only=True)
    provider_phone = serializers.CharField(source="provider.phone", read_only=True)
    hospital_name = serializers.CharField(source="provider.hospital.name", read_only=True, default=None)
    requested_by_email = serializers.EmailField(source="requested_by.email", read_only=True, default=None)
    staff_count = serializers.SerializerMethodField()
    documents = serializers.SerializerMethodField()
    missing_documents = serializers.SerializerMethodField()

    class Meta:
        model = ProviderConnectionRequest
        fields = ["id", "provider", "provider_name", "provider_kind", "provider_city", "provider_address",
                  "provider_phone", "hospital_name", "requested_by_email", "message", "status", "status_label",
                  "admin_note", "decided_at", "created_at", "staff_count", "documents", "missing_documents"]

    def get_staff_count(self, r):
        return r.provider.staff.active().count()

    def get_documents(self, r):
        from apps.verification.services import documents_data

        return documents_data(r.provider)

    def get_missing_documents(self, r):
        from apps.verification.services import missing_required

        return missing_required(r.provider)


class ProviderStaffSerializer(serializers.ModelSerializer):
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    is_active = serializers.BooleanField(read_only=True)

    class Meta:
        model = ProviderStaff
        fields = ["id", "kind", "kind_label", "full_name", "designation", "qualification", "registration_no", "phone",
                  "email", "address", "join_date", "left_on", "monthly_salary", "is_active", "created_at"]
        read_only_fields = ["created_at"]

    def validate_full_name(self, value):
        value = _clean(value)
        if not value:
            raise serializers.ValidationError("Enter the employee's name.")
        return value

    def validate_address(self, value):
        return " ".join(value.split())

    def validate_monthly_salary(self, value):
        if value < 0:
            raise serializers.ValidationError("Salary can't be negative.")
        if value > MAX_MONTHLY_SALARY:
            raise serializers.ValidationError("That salary looks too large. Enter the monthly amount in rupees.")
        return value

    def validate(self, attrs):
        provider = self.context["provider"]
        get = lambda key: attrs.get(key, getattr(self.instance, key, None))  # noqa: E731 (new value or current one)
        kind = get("kind")
        if kind not in STAFF_KINDS_FOR[provider.kind]:
            raise serializers.ValidationError({"kind": f"A {provider.get_kind_display().lower()} can't add this kind of employee."})
        if kind == ProviderStaff.Kind.OTHER and not _clean(get("designation")):
            raise serializers.ValidationError({"designation": "Enter the job title for employees of the kind \"Other\"."})
        join, left = get("join_date"), get("left_on")
        if join and left and left < join:
            raise serializers.ValidationError({"left_on": "The leaving date can't be before the joining date."})
        return attrs
