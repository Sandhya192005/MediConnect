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
