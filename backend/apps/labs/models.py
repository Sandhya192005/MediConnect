"""
Lab tests, orders and results (owner request 2026-11-30, lab & pharmacy Step 3).

- `LabTest`: the lab's own catalog (price, sample, time to result), each with the values it measures
  (`LabTestParameter`: name, unit, normal range).
- `LabOrder`: tests ordered for one patient at one lab, by the lab itself (walk-in), a doctor or the patient.
  It moves ordered → sample collected → processing → report ready (or cancelled), with a timestamp for each
  step. "Report ready" needs the report file: it becomes a MedicalRecord in the patient's records (Step 2).
- `LabResultValue`: a measured value, with the unit and normal range COPIED from the catalog at the time,
  so a later catalog change never rewrites an old result. The flag (low / normal / high) is computed here.
Prices are copied onto `LabOrderItem` for the same reason (bills come in Step 5).
"""

from decimal import Decimal

from django.conf import settings
from django.db import models
from django.db.models import F, Q


class LabTest(models.Model):
    class Sample(models.TextChoices):
        BLOOD = "blood", "Blood"
        URINE = "urine", "Urine"
        STOOL = "stool", "Stool"
        SWAB = "swab", "Swab"
        IMAGING = "imaging", "Imaging (no sample)"
        OTHER = "other", "Other"

    lab = models.ForeignKey("providers.Provider", on_delete=models.CASCADE, related_name="lab_tests")
    name = models.CharField(max_length=120)
    code = models.CharField(max_length=20, blank=True, help_text="The lab's own short code, e.g. CBC")
    sample_type = models.CharField(max_length=10, choices=Sample.choices, default=Sample.BLOOD)
    price = models.DecimalField(max_digits=9, decimal_places=2)
    turnaround_hours = models.PositiveSmallIntegerField(default=24, help_text="Usual time from sample to report")
    home_collection = models.BooleanField(default=False, help_text="Sample can be collected at home (Step 4)")
    preparation = models.CharField(max_length=300, blank=True, help_text="e.g. Fasting for 10–12 hours")
    is_active = models.BooleanField(default=True, help_text="Off = no new orders; old orders keep it")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "lab_test"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["lab", "name"], name="lab_test_name_unique_per_lab"),
            models.CheckConstraint(condition=Q(price__gte=0), name="lab_test_price_not_negative"),
        ]

    def __str__(self):
        return f"{self.name} ({self.lab.name})"


class LabTestParameter(models.Model):
    """One value a test measures, e.g. Haemoglobin in g/dL, normal 12–16."""

    test = models.ForeignKey(LabTest, on_delete=models.CASCADE, related_name="parameters")
    name = models.CharField(max_length=80)
    unit = models.CharField(max_length=20, blank=True)
    normal_low = models.DecimalField(max_digits=10, decimal_places=3, null=True, blank=True)
    normal_high = models.DecimalField(max_digits=10, decimal_places=3, null=True, blank=True)
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        db_table = "lab_test_parameter"
        ordering = ["position", "id"]
        constraints = [
            models.UniqueConstraint(fields=["test", "name"], name="lab_parameter_name_unique_per_test"),
            models.CheckConstraint(
                condition=Q(normal_low__isnull=True) | Q(normal_high__isnull=True) | Q(normal_low__lte=F("normal_high")),
                name="lab_parameter_range_in_order"),
        ]

    def __str__(self):
        return f"{self.test.name}: {self.name}"


class LabOrder(models.Model):
    class Status(models.TextChoices):
        ORDERED = "ordered", "Ordered"
        SAMPLE_COLLECTED = "sample_collected", "Sample collected"
        PROCESSING = "processing", "Processing"
        REPORT_READY = "report_ready", "Report ready"
        CANCELLED = "cancelled", "Cancelled"

    class Source(models.TextChoices):
        LAB = "lab", "Added by the lab"
        DOCTOR = "doctor", "Ordered by a doctor"
        PATIENT = "patient", "Booked by the patient"

    lab = models.ForeignKey("providers.Provider", on_delete=models.PROTECT, related_name="lab_orders")
    patient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="lab_orders")
    source = models.CharField(max_length=10, choices=Source.choices)
    ordered_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    # A walk-in whose prescription names a hospital the lab is connected with (owner request 2026-12-02): recorded
    # by the lab at its counter, so the order is in that hospital's report. A doctor's recommendation on
    # MediConnect is linked through LabRecommendation instead.
    referred_by_hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.SET_NULL, null=True, blank=True,
                                             related_name="referred_lab_orders")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.ORDERED)
    sample_id = models.CharField(max_length=30, blank=True, help_text="Given when the sample is collected")
    notes = models.CharField(max_length=500, blank=True, help_text="From whoever ordered (e.g. the doctor's reason)")
    collected_by = models.ForeignKey("providers.ProviderStaff", on_delete=models.SET_NULL, null=True, blank=True,
                                     related_name="+")
    verified_by = models.ForeignKey("providers.ProviderStaff", on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name="+", help_text="Usually the pathologist who signed the report")
    report = models.ForeignKey("records.MedicalRecord", on_delete=models.SET_NULL, null=True, blank=True,
                               related_name="+")
    cancel_reason = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    sample_collected_at = models.DateTimeField(null=True, blank=True)
    processing_at = models.DateTimeField(null=True, blank=True)
    report_ready_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "lab_order"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["lab", "status"]), models.Index(fields=["patient", "-created_at"])]
        constraints = [
            # A sample ID is unique within its lab (empty until the sample is collected).
            models.UniqueConstraint(fields=["lab", "sample_id"], condition=~Q(sample_id=""),
                                    name="lab_sample_id_unique_per_lab"),
        ]

    def __str__(self):
        return f"Order {self.pk} at {self.lab.name} ({self.get_status_display()})"

    @property
    def total(self) -> Decimal:
        return sum((i.price for i in self.items.all()), Decimal("0"))


class LabOrderItem(models.Model):
    order = models.ForeignKey(LabOrder, on_delete=models.CASCADE, related_name="items")
    test = models.ForeignKey(LabTest, on_delete=models.SET_NULL, null=True, related_name="+")
    name = models.CharField(max_length=120)  # copied: the catalog may change later
    price = models.DecimalField(max_digits=9, decimal_places=2)

    class Meta:
        db_table = "lab_order_item"
        ordering = ["id"]

    def __str__(self):
        return self.name


class LabResultValue(models.Model):
    class Flag(models.TextChoices):
        NONE = "", "No range"
        LOW = "low", "Low"
        NORMAL = "normal", "Normal"
        HIGH = "high", "High"

    item = models.ForeignKey(LabOrderItem, on_delete=models.CASCADE, related_name="results")
    parameter = models.ForeignKey(LabTestParameter, on_delete=models.SET_NULL, null=True, related_name="+")
    name = models.CharField(max_length=80)
    unit = models.CharField(max_length=20, blank=True)
    value = models.DecimalField(max_digits=12, decimal_places=3)
    normal_low = models.DecimalField(max_digits=10, decimal_places=3, null=True, blank=True)
    normal_high = models.DecimalField(max_digits=10, decimal_places=3, null=True, blank=True)
    flag = models.CharField(max_length=6, choices=Flag.choices, blank=True)

    class Meta:
        db_table = "lab_result_value"
        ordering = ["id"]
        constraints = [models.UniqueConstraint(fields=["item", "name"], name="lab_result_one_value_per_name")]

    def __str__(self):
        return f"{self.name}: {self.value} {self.unit}"

    @staticmethod
    def flag_for(value, low, high) -> str:
        if low is None and high is None:
            return ""
        if low is not None and value < low:
            return "low"
        if high is not None and value > high:
            return "high"
        return "normal"

    def save(self, *args, **kwargs):
        self.flag = self.flag_for(self.value, self.normal_low, self.normal_high)
        super().save(*args, **kwargs)


# ---- Home sample collection (owner request 2026-11-30, lab & pharmacy Step 4) ----

class LabCollectionHours(models.Model):
    """When the lab visits homes to collect samples, e.g. Monday 06:30–10:30. Several blocks per day are fine."""

    lab = models.ForeignKey("providers.Provider", on_delete=models.CASCADE, related_name="collection_hours")
    weekday = models.PositiveSmallIntegerField(help_text="0 = Monday … 6 = Sunday")
    start_time = models.TimeField()
    end_time = models.TimeField()

    class Meta:
        db_table = "lab_collection_hours"
        ordering = ["weekday", "start_time"]
        constraints = [
            models.CheckConstraint(condition=Q(weekday__lte=6), name="lab_hours_weekday_0_to_6"),
            models.CheckConstraint(condition=Q(end_time__gt=F("start_time")), name="lab_hours_end_after_start"),
        ]

    def __str__(self):
        return f"{self.lab.name}: day {self.weekday} {self.start_time:%H:%M}–{self.end_time:%H:%M}"


class HomeCollection(models.Model):
    """
    A home visit to take the sample for one order. A collector (phlebotomist or lab technician) is chosen when
    it's booked; the database refuses the same collector twice in one slot while both visits are booked.
    """

    class Status(models.TextChoices):
        BOOKED = "booked", "Booked"
        DONE = "done", "Sample collected"
        CANCELLED = "cancelled", "Cancelled"

    order = models.ForeignKey(LabOrder, on_delete=models.CASCADE, related_name="home_visits")
    collector = models.ForeignKey("providers.ProviderStaff", on_delete=models.PROTECT, related_name="home_visits")
    slot_start = models.DateTimeField()
    slot_end = models.DateTimeField()
    address = models.CharField(max_length=300)
    phone = models.CharField(max_length=20)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.BOOKED)
    cancel_reason = models.CharField(max_length=300, blank=True)
    booked_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "lab_home_collection"
        ordering = ["slot_start"]
        indexes = [models.Index(fields=["collector", "slot_start"])]
        constraints = [
            models.UniqueConstraint(fields=["collector", "slot_start"], condition=Q(status="booked"),
                                    name="one_booked_home_visit_per_collector_slot"),
            # One live visit per order (a cancelled one can be booked again).
            models.UniqueConstraint(fields=["order"], condition=Q(status="booked"),
                                    name="one_booked_home_visit_per_order"),
            models.CheckConstraint(condition=Q(slot_end__gt=F("slot_start")), name="home_visit_end_after_start"),
        ]

    def __str__(self):
        return f"Home visit for order {self.order_id} at {self.slot_start:%Y-%m-%d %H:%M}"


# ---- Lab bills (owner request 2026-11-30, lab & pharmacy Step 5) ----
# The same rules as a hospital's payment slip (apps/billing): lines, an optional discount, a total the server
# works out; Pending → Completed (method + date) with reopen-with-reason and cancel; numbered per lab and year.

class LabBill(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        COMPLETED = "completed", "Completed"
        CANCELLED = "cancelled", "Cancelled"

    # RESTRICT (not PROTECT): an order or lab with a bill can't be deleted on its own, but deleting a patient
    # still removes their orders and bills together.
    lab = models.ForeignKey("providers.Provider", on_delete=models.RESTRICT, related_name="lab_bills")
    order = models.ForeignKey(LabOrder, on_delete=models.RESTRICT, related_name="bills")
    patient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="lab_bills")
    number = models.CharField(max_length=30)
    issued_on = models.DateField()
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    subtotal = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    discount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    total = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    notes = models.CharField(max_length=500, blank=True)
    method = models.CharField(max_length=10, blank=True)  # the same choices as billing.PaymentSlip.Method
    paid_on = models.DateField(null=True, blank=True)
    reopen_reason = models.CharField(max_length=300, blank=True)
    cancel_reason = models.CharField(max_length=300, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "lab_bill"
        ordering = ["-issued_on", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["lab", "number"], name="one_bill_number_per_lab"),
            # One live bill per order: cancel it to make a new one.
            models.UniqueConstraint(fields=["order"], condition=~Q(status="cancelled"), name="one_live_bill_per_order"),
            models.CheckConstraint(condition=Q(discount__gte=0) & Q(subtotal__gte=0) & Q(total__gte=0),
                                   name="lab_bill_amounts_not_negative"),
            models.CheckConstraint(condition=~Q(status="completed") | (~Q(method="") & Q(paid_on__isnull=False)),
                                   name="completed_lab_bill_has_method_and_date"),
        ]

    def __str__(self):
        return f"{self.number} · ₹{self.total} ({self.status})"


class LabBillItem(models.Model):
    bill = models.ForeignKey(LabBill, on_delete=models.CASCADE, related_name="items")
    description = models.CharField(max_length=150)
    quantity = models.PositiveSmallIntegerField(default=1)
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        db_table = "lab_bill_item"
        ordering = ["position", "id"]
        constraints = [
            models.CheckConstraint(condition=Q(unit_price__gte=0) & Q(amount__gte=0) & Q(quantity__gte=1),
                                   name="lab_bill_item_amounts_valid"),
        ]

    def __str__(self):
        return f"{self.description} ×{self.quantity} = ₹{self.amount}"


class LabRecommendation(models.Model):
    """
    Tests a doctor recommends for a patient (owner decision 2026-12-01, "option 2"): like the line "take these
    tests" on a prescription. The doctor names the tests but never picks the lab: the patient books them at any
    lab they choose (its page in Pharmacies & Labs), or has them done elsewhere. Booking one links the order, so the doctor sees its
    progress and hears when the report is ready. Test names are free text: each lab names its tests its own way.
    """

    class Status(models.TextChoices):
        OPEN = "open", "Waiting for the patient"
        BOOKED = "booked", "Booked at a lab"
        CLOSED = "closed", "Closed"

    doctor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    patient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="lab_recommendations")
    tests = models.JSONField(default=list, help_text="Test names, as the doctor wrote them")
    notes = models.CharField(max_length=500, blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.OPEN)
    order = models.ForeignKey(LabOrder, on_delete=models.SET_NULL, null=True, blank=True, related_name="recommendations")
    # The hospital the doctor worked at when recommending (connections phase 2, 2026-12-01): the lab and the
    # hospital see these tests as "referred by that hospital". A doctor moving later doesn't move history.
    hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.SET_NULL, null=True, blank=True,
                                 related_name="lab_recommendations")
    closed_note = models.CharField(max_length=200, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "lab_recommendation"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["patient", "status"]), models.Index(fields=["doctor", "-created_at"])]

    def __str__(self):
        return f"Recommendation {self.pk}: {', '.join(self.tests)} ({self.get_status_display()})"


class LabPatient(models.Model):
    """
    A patient on the lab's Patients list, with the phone and address the lab's counter collected (owner request
    2026-12-15). Made when the lab creates a patient without an ID ("Patient without ID": a MediConnect account
    without a password, like a hospital's New patient) or saves a walk-in's report; orders and bills put patients on
    the list too. Only the lab's own copy: the patient's account is not changed.
    """

    lab = models.ForeignKey("providers.Provider", on_delete=models.CASCADE, related_name="lab_patients")
    patient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    phone = models.CharField(max_length=20, blank=True)
    address = models.CharField(max_length=300, blank=True)
    created_account = models.BooleanField(default=False, help_text="The lab created this patient's account")
    added_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "lab_patient"
        constraints = [models.UniqueConstraint(fields=["lab", "patient"], name="one_lab_patient_row")]

    def __str__(self):
        return f"{self.patient} at {self.lab.name}"


class LabOrderMessage(models.Model):
    """
    The chat between a patient and the lab about one order's tests (owner request 2026-12-23). Only the order's
    patient and the lab's own account write and read it; doctors, hospitals and the platform admin never see it.
    `read_at` = when the other side opened the chat. "Delete chat" hides the messages for that side only (like
    records: each side deletes only its own copy); a message both sides deleted is removed.
    """

    order = models.ForeignKey(LabOrder, on_delete=models.CASCADE, related_name="messages")
    sender = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    from_lab = models.BooleanField()
    body = models.CharField(max_length=1000)
    created_at = models.DateTimeField(auto_now_add=True)
    read_at = models.DateTimeField(null=True, blank=True)
    hidden_for_patient = models.BooleanField(default=False)
    hidden_for_lab = models.BooleanField(default=False)

    class Meta:
        db_table = "lab_order_message"
        ordering = ["created_at", "id"]
        indexes = [models.Index(fields=["order", "created_at"])]
        constraints = [models.CheckConstraint(condition=~Q(body=""), name="lab_message_not_empty")]

    def __str__(self):
        return f"Message on order {self.order_id} from {'lab' if self.from_lab else 'patient'}"
