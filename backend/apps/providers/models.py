"""
Labs and pharmacies (owner request 2026-11-30, Step 1 of the lab & pharmacy plan).

A lab or a pharmacy (medical shop) is its own business on MediConnect, like a hospital:
- it signs up with its own email (that email is also its login, role "lab" or "pharmacy");
- it starts PRIVATE (`is_approved=False`): patients can't see it until the platform admin approves its
  connection request (same rule as hospitals: unapproved = invisible);
- it may say which hospital it belongs to (e.g. a hospital's own pharmacy), but it doesn't have to.
Employees are records without a login (`ProviderStaff`), like a hospital's nurses.
"""

from django.conf import settings
from django.contrib.gis.db import models
from django.db.models import F, Q
from django.utils import timezone


class Provider(models.Model):
    class Kind(models.TextChoices):
        LAB = "lab", "Lab"
        PHARMACY = "pharmacy", "Pharmacy"

    kind = models.CharField(max_length=10, choices=Kind.choices)
    name = models.CharField(max_length=200)
    email = models.EmailField(help_text="The business's email: also its login")
    phone = models.CharField(max_length=30, blank=True)
    address = models.CharField(max_length=300, blank=True)
    city = models.CharField(max_length=100)
    # Pin for "nearby" searches (a later step). Never invented: empty until someone sets it.
    location = models.PointField(geography=True, srid=4326, null=True, blank=True)
    location_verified = models.BooleanField(default=False)
    hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.SET_NULL, null=True, blank=True,
                                 related_name="providers", help_text="The hospital it belongs to, if any")
    is_approved = models.BooleanField(default=False, help_text="Connected with MediConnect (visible to patients)")
    approved_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "provider"
        ordering = ["name"]
        indexes = [models.Index(fields=["kind", "is_approved"])]

    def __str__(self):
        return f"{self.name}, {self.city} ({self.get_kind_display()})"

    def save(self, *args, **kwargs):
        """Keep approved_at in step with is_approved (as Hospital.save does)."""
        if self.is_approved and self.approved_at is None:
            self.approved_at = timezone.now()
        elif not self.is_approved:
            self.approved_at = None
        if kwargs.get("update_fields") is not None:
            kwargs["update_fields"] = {*kwargs["update_fields"], "approved_at"}
        super().save(*args, **kwargs)


class ProviderAccount(models.Model):
    """Links a lab/pharmacy login to its one business (like staff.HospitalAdmin for hospitals)."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="provider_account")
    provider = models.ForeignKey(Provider, on_delete=models.CASCADE, related_name="accounts")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "provider_account"

    def __str__(self):
        return f"{self.user.email} → {self.provider.name}"

    def clean(self):
        from django.core.exceptions import ValidationError

        if self.user_id and self.provider_id and self.user.role != self.provider.kind:
            raise ValidationError({"user": f"Only accounts with the {self.provider.kind} role can be linked to it."})


class ProviderConnectionRequest(models.Model):
    """A lab or pharmacy asks to be connected with MediConnect (same flow as hospitals.ConnectionRequest)."""

    class Status(models.TextChoices):
        PENDING = "pending", "Waiting for MediConnect"
        APPROVED = "approved", "Connected"
        DECLINED = "declined", "Declined"
        DISCONNECTED = "disconnected", "Disconnected"
        CHANGES = "changes", "Changes requested"  # documents to fix, then sent again (2026-12-04)
        # The business itself, from Settings (owner request 2026-12-17): took back a waiting request / left MediConnect.
        WITHDRAWN = "withdrawn", "Withdrawn"
        LEFT = "left", "Left MediConnect"

    provider = models.ForeignKey(Provider, on_delete=models.CASCADE, related_name="connection_requests")
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    message = models.CharField(max_length=500, blank=True)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.PENDING)
    admin_note = models.CharField(max_length=500, blank=True)
    decided_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="+")
    decided_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "provider_connection_request"
        ordering = ["-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["provider"], condition=Q(status="pending"),
                                    name="one_pending_connection_request_per_provider"),
        ]

    def __str__(self):
        return f"{self.provider} ({self.get_status_display()})"


class ProviderStaffQuerySet(models.QuerySet):
    def active(self, on=None):
        """Working there on a date (default today): joined by then and not yet left."""
        on = on or timezone.localdate()
        return self.filter(join_date__lte=on).filter(Q(left_on__isnull=True) | Q(left_on__gt=on))


class ProviderStaff(models.Model):
    """An employee of a lab or pharmacy, with HR details only that business can see. No login."""

    class Kind(models.TextChoices):
        # Lab
        LAB_TECHNICIAN = "lab_technician", "Lab technician"
        PHLEBOTOMIST = "phlebotomist", "Phlebotomist (sample collection)"
        PATHOLOGIST = "pathologist", "Pathologist"
        # Pharmacy
        PHARMACIST = "pharmacist", "Pharmacist"
        PHARMACY_ASSISTANT = "pharmacy_assistant", "Pharmacy assistant"
        CASHIER = "cashier", "Cashier"
        # Both
        RECEPTIONIST = "receptionist", "Receptionist"
        DELIVERY = "delivery", "Delivery / home visits"
        OTHER = "other", "Other"

    provider = models.ForeignKey(Provider, on_delete=models.CASCADE, related_name="staff")
    kind = models.CharField(max_length=20, choices=Kind.choices)
    full_name = models.CharField(max_length=150)
    designation = models.CharField(max_length=100, blank=True, help_text="Job title, e.g. Senior lab technician")
    qualification = models.CharField(max_length=200, blank=True, help_text="e.g. DMLT · B.Pharm")
    registration_no = models.CharField(max_length=50, blank=True,
                                       help_text="Professional registration, e.g. a pharmacist's council number")
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    address = models.CharField(max_length=300, blank=True)  # like a hospital's staff record (2026-12-22)
    join_date = models.DateField()
    left_on = models.DateField(null=True, blank=True)
    monthly_salary = models.DecimalField(max_digits=10, decimal_places=2, help_text="In rupees")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = ProviderStaffQuerySet.as_manager()

    class Meta:
        db_table = "provider_staff"
        ordering = ["full_name"]
        indexes = [models.Index(fields=["provider", "kind"])]
        constraints = [
            models.CheckConstraint(condition=Q(monthly_salary__gte=0), name="provider_staff_salary_not_negative"),
            models.CheckConstraint(condition=Q(left_on__isnull=True) | Q(left_on__gte=F("join_date")),
                                   name="provider_staff_leaves_after_joining"),
        ]

    def __str__(self):
        return f"{self.full_name} ({self.get_kind_display()}, {self.provider.name})"

    @property
    def is_active(self) -> bool:
        today = timezone.localdate()
        return self.join_date <= today and (self.left_on is None or self.left_on > today)


# Which employee kinds each business may add (a lab has no cashier-pharmacist, a pharmacy no pathologist).
K = ProviderStaff.Kind
STAFF_KINDS_FOR = {
    Provider.Kind.LAB: [K.LAB_TECHNICIAN, K.PHLEBOTOMIST, K.PATHOLOGIST, K.RECEPTIONIST, K.DELIVERY, K.OTHER],
    Provider.Kind.PHARMACY: [K.PHARMACIST, K.PHARMACY_ASSISTANT, K.CASHIER, K.RECEPTIONIST, K.DELIVERY, K.OTHER],
}


class HospitalLink(models.Model):
    """
    A hospital connected with a pharmacy or lab (owner request 2026-12-01, "Connect Pharmacy" / "Connect Labs").

    Either side asks; the other side accepts or declines (with a note); either side may disconnect (with a
    reason). A pharmacy or lab may connect with several hospitals. Separate from Provider.hospital ("belongs
    to") and from MediConnect's own approval, which stay as they are. While connected, each side sees the
    purchases / tests of the hospital's patients (later phases); nothing else is shared.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Waiting for an answer"
        CONNECTED = "connected", "Connected"
        DECLINED = "declined", "Declined"
        CANCELLED = "cancelled", "Withdrawn"
        DISCONNECTED = "disconnected", "Disconnected"

    class Side(models.TextChoices):
        HOSPITAL = "hospital", "Hospital"
        PROVIDER = "provider", "Pharmacy or lab"

    hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.CASCADE, related_name="provider_links")
    provider = models.ForeignKey(Provider, on_delete=models.CASCADE, related_name="hospital_links")
    status = models.CharField(max_length=15, choices=Status.choices, default=Status.PENDING)
    requested_by = models.CharField(max_length=10, choices=Side.choices)
    message = models.CharField(max_length=500, blank=True)
    decision_note = models.CharField(max_length=500, blank=True)
    end_reason = models.CharField(max_length=500, blank=True)
    asked_by_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    decided_by_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    ended_by = models.CharField(max_length=10, choices=Side.choices, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "hospital_provider_link"
        ordering = ["-created_at", "-id"]
        constraints = [
            # One open link per hospital and business: never two pending requests, never connected twice.
            models.UniqueConstraint(fields=["hospital", "provider"], condition=Q(status__in=["pending", "connected"]),
                                    name="one_open_link_per_hospital_and_provider"),
        ]

    def __str__(self):
        return f"{self.hospital} ↔ {self.provider} ({self.get_status_display()})"


class MapPlace(models.Model):
    """
    A pharmacy or lab from OpenStreetMap (owner request 2026-12-04): every one in the patient's area, also those
    not on MediConnect. Patients see it on the map to call or visit; it has no login, no connection and no
    online ordering. Its data comes from OpenStreetMap and is refreshed with its map square (PlaceTile).
    """

    class Kind(models.TextChoices):
        PHARMACY = "pharmacy", "Pharmacy"
        LAB = "lab", "Lab"

    kind = models.CharField(max_length=10, choices=Kind.choices)
    osm_id = models.CharField(max_length=40, unique=True, help_text='e.g. "node/123"')
    name = models.CharField(max_length=200)
    address = models.CharField(max_length=300, blank=True)
    city = models.CharField(max_length=100, blank=True)
    state = models.CharField(max_length=100, blank=True)
    location = models.PointField(geography=True, srid=4326)
    phone = models.CharField(max_length=30, blank=True)
    website = models.URLField(max_length=200, blank=True)
    opening_hours = models.CharField(max_length=200, blank=True, help_text="As OpenStreetMap writes it")
    last_seen_at = models.DateTimeField(help_text="When its map square last listed it")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "map_place"
        indexes = [models.Index(fields=["kind"])]

    def __str__(self):
        return f"{self.name} ({self.kind}, OpenStreetMap)"


class PlaceTile(models.Model):
    """A ~11 × 11 km map square whose pharmacies and labs were downloaded from OpenStreetMap (like scraper.OsmTile)."""

    key = models.CharField(max_length=30, unique=True)
    south = models.FloatField()
    west = models.FloatField()
    status = models.CharField(max_length=10, default="new")  # new, pending, running, done, failed
    places_found = models.PositiveIntegerField(default=0)
    synced_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "place_tile"

    def __str__(self):
        return f"Place tile {self.key} [{self.status}]"


class PlaceWebsite(models.Model):
    """
    What a pharmacy's or lab's own website says (owner request 2026-12-04, map phase C), read by the scraper
    (Playwright, rules only, never AI) when a patient presses "Read their website". Information only: it
    never makes a place bookable. Always shown with its source page and when it was read.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Waiting"
        RUNNING = "running", "Reading"
        DONE = "done", "Read"
        FAILED = "failed", "Couldn't read"
        BLOCKED = "blocked", "Not allowed"

    place = models.OneToOneField(MapPlace, on_delete=models.CASCADE, related_name="site")
    url = models.URLField(max_length=200)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    message = models.CharField(max_length=300, blank=True, help_text="Why it couldn't be read")
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    requested_at = models.DateTimeField(default=timezone.now)
    phones = models.JSONField(default=list, blank=True)
    hours = models.CharField(max_length=200, blank=True)
    address = models.CharField(max_length=300, blank=True)
    services = models.JSONField(default=list, blank=True)
    tests = models.JSONField(default=list, blank=True, help_text='Labs: [{"name", "price"}] as the site lists them')
    source_url = models.URLField(max_length=300, blank=True, help_text="The page the details came from")
    pages_read = models.PositiveSmallIntegerField(default=0)
    read_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "place_website"

    def __str__(self):
        return f"{self.place.name}: {self.get_status_display()}"


class ShareAgreement(models.Model):
    """
    The agreed profit share between a connected hospital and a pharmacy or lab (owner request 2026-12-04, map
    phase D): one side proposes the hospital's percentage, the other accepts or declines. An accepted one applies
    to bills made from then on; a newer accepted one replaces it, and older bills keep the percentage they were
    made under.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Waiting for an answer"
        ACTIVE = "active", "Agreed"
        DECLINED = "declined", "Declined"
        WITHDRAWN = "withdrawn", "Withdrawn"
        REPLACED = "replaced", "Replaced by a newer one"

    link = models.ForeignKey(HospitalLink, on_delete=models.CASCADE, related_name="share_agreements")
    hospital_percent = models.DecimalField(max_digits=5, decimal_places=2, help_text="The hospital's share, 0-100 %")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    proposed_by = models.CharField(max_length=10, choices=HospitalLink.Side.choices)
    note = models.CharField(max_length=300, blank=True)
    decision_note = models.CharField(max_length=300, blank=True)
    proposed_by_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    decided_by_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    decided_at = models.DateTimeField(null=True, blank=True, help_text="When agreed: bills from then on use it")

    class Meta:
        db_table = "share_agreement"
        ordering = ["-created_at", "-id"]
        constraints = [
            models.CheckConstraint(condition=Q(hospital_percent__gte=0) & Q(hospital_percent__lte=100),
                                   name="share_percent_0_to_100"),
            models.UniqueConstraint(fields=["link"], condition=Q(status="pending"), name="one_pending_share_per_link"),
            models.UniqueConstraint(fields=["link"], condition=Q(status="active"), name="one_active_share_per_link"),
        ]

    def __str__(self):
        return f"{self.link}: hospital {self.hospital_percent}% ({self.get_status_display()})"


class ShareEntry(models.Model):
    """
    One bill's share, worked out by the background job whenever the bill is made or changes (phase D). Pharmacy:
    a share of the sale's profit; lab: a share of the bill once it is paid. Both sides see the two shares; the
    base (the pharmacy's profit) only the business.
    """

    class Status(models.TextChoices):
        COUNTED = "counted", "Counted"
        WAITING = "waiting", "Waiting for payment"
        NOT_COUNTED = "not_counted", "Not counted (cancelled)"

    link = models.ForeignKey(HospitalLink, on_delete=models.CASCADE, related_name="share_entries")
    # RESTRICT (not PROTECT): an agreement with shares can't be deleted on its own, but deleting the business
    # or the link removes its agreements and shares together.
    agreement = models.ForeignKey(ShareAgreement, on_delete=models.RESTRICT, related_name="entries")
    sale = models.OneToOneField("pharmacy.Sale", on_delete=models.CASCADE, null=True, blank=True, related_name="share")
    lab_bill = models.OneToOneField("labs.LabBill", on_delete=models.CASCADE, null=True, blank=True, related_name="share")
    percent = models.DecimalField(max_digits=5, decimal_places=2, help_text="Copied from the agreement")
    base_amount = models.DecimalField(max_digits=12, decimal_places=2, help_text="Pharmacy: profit; lab: amount paid")
    hospital_share = models.DecimalField(max_digits=12, decimal_places=2)
    business_share = models.DecimalField(max_digits=12, decimal_places=2)
    status = models.CharField(max_length=12, choices=Status.choices)
    computed_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "share_entry"
        constraints = [
            models.CheckConstraint(condition=Q(sale__isnull=False) ^ Q(lab_bill__isnull=False), name="share_entry_one_bill"),
            models.CheckConstraint(condition=Q(hospital_share__gte=0), name="share_entry_hospital_not_negative"),
        ]

    def __str__(self):
        return f"Share of {'sale ' + str(self.sale_id) if self.sale_id else 'lab bill ' + str(self.lab_bill_id)}: {self.hospital_share}"
