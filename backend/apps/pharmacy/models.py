"""
A pharmacy's medicines, shelves and stock (owner request 2026-11-30, lab & pharmacy Step 6).

- `Rack`: a shelf unit in the shop, e.g. "A" with 5 rows and 8 columns. Rows count from the top, columns
  from the left, so "A-3-2" = rack A, 3rd row, 2nd box. Several medicines may share a box.
- `Medicine`: the pharmacy's own list: brand and generic name, strength, form, whether it needs a
  prescription, the reorder level and the selling price per unit, and its place on a rack.
- `StockBatch`: stock comes in batches (each with its batch number and expiry date), because the same medicine
  arrives with different expiry dates. The stock of a medicine is the sum of its unexpired batches.
  Quantities are never negative (a database check). Sales (Step 7) take from the batch that expires first.
"""

from django.conf import settings
from django.db import models
from django.db.models import F, Q


class Rack(models.Model):
    pharmacy = models.ForeignKey("providers.Provider", on_delete=models.CASCADE, related_name="racks")
    name = models.CharField(max_length=20, help_text="e.g. A, B, Fridge")
    rows = models.PositiveSmallIntegerField(default=5)
    columns = models.PositiveSmallIntegerField(default=6)
    notes = models.CharField(max_length=200, blank=True, help_text="e.g. Near the counter, cold storage")

    class Meta:
        db_table = "pharmacy_rack"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["pharmacy", "name"], name="rack_name_unique_per_pharmacy"),
            models.CheckConstraint(condition=Q(rows__gte=1, rows__lte=30, columns__gte=1, columns__lte=30),
                                   name="rack_size_1_to_30"),
        ]

    def __str__(self):
        return f"Rack {self.name} ({self.pharmacy.name})"


class Medicine(models.Model):
    class Form(models.TextChoices):
        TABLET = "tablet", "Tablet"
        CAPSULE = "capsule", "Capsule"
        SYRUP = "syrup", "Syrup"
        INJECTION = "injection", "Injection"
        OINTMENT = "ointment", "Ointment / cream"
        DROPS = "drops", "Drops"
        INHALER = "inhaler", "Inhaler"
        POWDER = "powder", "Powder / sachet"
        OTHER = "other", "Other"

    pharmacy = models.ForeignKey("providers.Provider", on_delete=models.CASCADE, related_name="medicines")
    brand_name = models.CharField(max_length=120)
    generic_name = models.CharField(max_length=160, blank=True, help_text="e.g. Paracetamol")
    strength = models.CharField(max_length=40, blank=True, help_text="e.g. 500 mg, 5 mg/5 ml")
    form = models.CharField(max_length=10, choices=Form.choices, default=Form.TABLET)
    manufacturer = models.CharField(max_length=120, blank=True)
    unit = models.CharField(max_length=20, default="tablet", help_text="What one unit of stock is: tablet, strip, bottle…")
    prescription_required = models.BooleanField(default=False, help_text="Sold only against a prescription")
    reorder_level = models.PositiveIntegerField(default=10, help_text="Warn when the stock falls to this many units")
    sale_price = models.DecimalField(max_digits=9, decimal_places=2, help_text="Price per unit (₹)")
    # RESTRICT: a rack with medicines can't be deleted on its own, but deleting the pharmacy removes both.
    rack = models.ForeignKey(Rack, on_delete=models.RESTRICT, null=True, blank=True, related_name="medicines")
    shelf_row = models.PositiveSmallIntegerField(null=True, blank=True)
    shelf_column = models.PositiveSmallIntegerField(null=True, blank=True)
    is_active = models.BooleanField(default=True, help_text="Off = no longer stocked")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "pharmacy_medicine"
        ordering = ["brand_name", "strength"]
        indexes = [models.Index(fields=["pharmacy", "brand_name"]), models.Index(fields=["pharmacy", "generic_name"])]
        constraints = [
            models.UniqueConstraint(fields=["pharmacy", "brand_name", "strength", "form"], name="medicine_unique_per_pharmacy"),
            models.CheckConstraint(condition=Q(sale_price__gte=0), name="medicine_price_not_negative"),
            # A place is all three (rack, row, column) or none.
            models.CheckConstraint(
                condition=(Q(rack__isnull=True, shelf_row__isnull=True, shelf_column__isnull=True)
                           | Q(rack__isnull=False, shelf_row__isnull=False, shelf_column__isnull=False)),
                name="medicine_place_complete_or_empty"),
        ]

    def __str__(self):
        return f"{self.brand_name} {self.strength}".strip()

    @property
    def place(self) -> str:
        """e.g. "A-3-2" (rack A, row 3, column 2), or "" when it has no place yet."""
        return f"{self.rack.name}-{self.shelf_row}-{self.shelf_column}" if self.rack_id else ""


class StockBatch(models.Model):
    medicine = models.ForeignKey(Medicine, on_delete=models.CASCADE, related_name="batches")
    batch_no = models.CharField(max_length=40)
    expiry_date = models.DateField()
    quantity = models.PositiveIntegerField(help_text="Units left in this batch")
    received_quantity = models.PositiveIntegerField(help_text="Units that arrived")
    purchase_price = models.DecimalField(max_digits=9, decimal_places=2, null=True, blank=True, help_text="Cost per unit (₹)")
    supplier = models.CharField(max_length=120, blank=True)
    received_on = models.DateField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "pharmacy_stock_batch"
        ordering = ["expiry_date", "id"]  # the first to expire comes first (first-expiry-first-out)
        constraints = [
            models.UniqueConstraint(fields=["medicine", "batch_no"], name="batch_no_unique_per_medicine"),
            models.CheckConstraint(condition=Q(quantity__lte=F("received_quantity")), name="batch_not_more_than_received"),
            models.CheckConstraint(condition=Q(purchase_price__isnull=True) | Q(purchase_price__gte=0),
                                   name="batch_price_not_negative"),
        ]

    def __str__(self):
        return f"{self.medicine} · {self.batch_no} · exp {self.expiry_date} · {self.quantity}"


# ---- Counter sales (owner request 2026-11-30, lab & pharmacy Step 7) ----

class Sale(models.Model):
    """
    A counter sale: paid at once (method + time), numbered per pharmacy and year, e.g. "LP-2026-0001".
    Each line remembers which batches it took (SaleItemBatch), so a cancelled sale puts the units back exactly.
    """

    class Status(models.TextChoices):
        COMPLETED = "completed", "Paid"
        CANCELLED = "cancelled", "Cancelled"

    pharmacy = models.ForeignKey("providers.Provider", on_delete=models.CASCADE, related_name="sales")
    number = models.CharField(max_length=30)
    patient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                related_name="pharmacy_sales", help_text="When the customer gave their patient ID")
    customer_name = models.CharField(max_length=120, blank=True)
    # Optional, typed at the counter (owner request 2026-12-14: the "My Own Customers" list shows them).
    customer_phone = models.CharField(max_length=20, blank=True)
    customer_address = models.CharField(max_length=300, blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.COMPLETED)
    subtotal = models.DecimalField(max_digits=12, decimal_places=2)
    discount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    total = models.DecimalField(max_digits=12, decimal_places=2)
    method = models.CharField(max_length=10)  # the same choices as billing.PaymentSlip.Method
    rx_note = models.CharField(max_length=300, blank=True,
                               help_text="For prescription medicines without a linked prescription: whose prescription was seen")
    # Step 8: the patient's prescription (a MedicalRecord) this sale fills. Prescription medicines then need no note.
    prescription = models.ForeignKey("records.MedicalRecord", on_delete=models.SET_NULL, null=True, blank=True,
                                     related_name="pharmacy_sales")
    # The hospital that prescription came from, saved when it's sold (2026-12-02): the connection report keeps
    # the sale even if the patient later deletes the prescription (which empties the link above).
    rx_hospital = models.ForeignKey("hospitals.Hospital", on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name="pharmacy_sales")
    notes = models.CharField(max_length=300, blank=True)
    sold_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    sold_at = models.DateTimeField(auto_now_add=True)
    cancel_reason = models.CharField(max_length=300, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "pharmacy_sale"
        ordering = ["-sold_at", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["pharmacy", "number"], name="one_sale_number_per_pharmacy"),
            models.CheckConstraint(condition=Q(discount__gte=0) & Q(subtotal__gte=0) & Q(total__gte=0),
                                   name="sale_amounts_not_negative"),
            models.CheckConstraint(condition=~Q(method=""), name="sale_has_a_method"),
        ]

    def __str__(self):
        return f"{self.number} · ₹{self.total}"


class SaleItem(models.Model):
    sale = models.ForeignKey(Sale, on_delete=models.CASCADE, related_name="items")
    medicine = models.ForeignKey(Medicine, on_delete=models.SET_NULL, null=True, related_name="+")
    name = models.CharField(max_length=200)  # copied: "Dolo 650 mg (Tablet)"
    quantity = models.PositiveIntegerField()
    unit_price = models.DecimalField(max_digits=9, decimal_places=2)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    prescription_required = models.BooleanField(default=False)

    class Meta:
        db_table = "pharmacy_sale_item"
        ordering = ["id"]
        constraints = [models.CheckConstraint(condition=Q(quantity__gte=1) & Q(unit_price__gte=0) & Q(amount__gte=0),
                                              name="sale_item_amounts_valid")]

    def __str__(self):
        return f"{self.name} ×{self.quantity}"


class SaleItemBatch(models.Model):
    """How many units of a sale line came out of which batch (first to expire first)."""

    item = models.ForeignKey(SaleItem, on_delete=models.CASCADE, related_name="taken")
    batch = models.ForeignKey(StockBatch, on_delete=models.CASCADE, related_name="+")
    quantity = models.PositiveIntegerField()

    class Meta:
        db_table = "pharmacy_sale_item_batch"
        constraints = [models.CheckConstraint(condition=Q(quantity__gte=1), name="sale_batch_quantity_positive")]
