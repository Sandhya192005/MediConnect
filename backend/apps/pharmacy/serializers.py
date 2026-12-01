from decimal import Decimal

from django.utils import timezone
from rest_framework import serializers

from .models import Medicine, Rack, StockBatch


def _clean(v) -> str:
    return " ".join(str(v or "").split())


class RackSerializer(serializers.ModelSerializer):
    medicine_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = Rack
        fields = ["id", "name", "rows", "columns", "notes", "medicine_count"]

    def validate_name(self, value):
        value = _clean(value).upper() if len(_clean(value)) <= 3 else _clean(value)
        if not value:
            raise serializers.ValidationError("Name the rack, e.g. A.")
        clash = Rack.objects.filter(pharmacy=self.context["pharmacy"], name__iexact=value).exclude(pk=getattr(self.instance, "pk", None))
        if clash.exists():
            raise serializers.ValidationError("You already have a rack with this name.")
        return value

    def validate(self, attrs):
        for key in ("rows", "columns"):
            v = attrs.get(key, getattr(self.instance, key, None))
            if v is not None and not 1 <= v <= 30:
                raise serializers.ValidationError({key: "Use 1 to 30."})
        if self.instance is not None:  # shrinking must not leave a medicine outside the rack
            rows = attrs.get("rows", self.instance.rows)
            cols = attrs.get("columns", self.instance.columns)
            outside = self.instance.medicines.filter(shelf_row__gt=rows) | self.instance.medicines.filter(shelf_column__gt=cols)
            if outside.exists():
                raise serializers.ValidationError({"rows": "Some medicines sit outside the new size. Move them first."})
        return attrs


class BatchSerializer(serializers.ModelSerializer):
    expired = serializers.SerializerMethodField()

    class Meta:
        model = StockBatch
        fields = ["id", "batch_no", "expiry_date", "quantity", "received_quantity", "purchase_price", "supplier",
                  "received_on", "expired"]
        extra_kwargs = {"quantity": {"required": False}, "received_on": {"required": False}}

    def get_expired(self, b):
        return b.expiry_date < timezone.localdate()

    def validate_batch_no(self, value):
        value = _clean(value).upper()
        if not value:
            raise serializers.ValidationError("Enter the batch number printed on the pack.")
        medicine = self.context["medicine"]
        clash = StockBatch.objects.filter(medicine=medicine, batch_no__iexact=value).exclude(pk=getattr(self.instance, "pk", None))
        if clash.exists():
            raise serializers.ValidationError("This batch is already in stock: edit it instead.")
        return value

    def validate_received_on(self, value):
        if value and value > timezone.localdate():
            raise serializers.ValidationError("The date can't be in the future.")
        return value

    def validate(self, attrs):
        received = attrs.get("received_quantity", getattr(self.instance, "received_quantity", None))
        if received is None or received < 1:
            raise serializers.ValidationError({"received_quantity": "Enter how many units arrived."})
        if received > 1_000_000:
            raise serializers.ValidationError({"received_quantity": "That looks too many."})
        if self.instance is None:
            attrs.setdefault("quantity", received)  # a new batch: everything that arrived is on the shelf
            attrs.setdefault("received_on", timezone.localdate())
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        if quantity is not None and quantity > received:
            raise serializers.ValidationError({"quantity": "Units left can't be more than units that arrived."})
        price = attrs.get("purchase_price")
        if price is not None and price < 0:
            raise serializers.ValidationError({"purchase_price": "The price can't be negative."})
        attrs["supplier"] = _clean(attrs.get("supplier", getattr(self.instance, "supplier", "")))[:120]
        return attrs


class MedicineSerializer(serializers.ModelSerializer):
    form_label = serializers.CharField(source="get_form_display", read_only=True)
    rack = serializers.PrimaryKeyRelatedField(queryset=Rack.objects.all(), required=False, allow_null=True)
    rack_name = serializers.CharField(source="rack.name", read_only=True, default=None)
    place = serializers.CharField(read_only=True)
    # Worked out by the view's query (MedicineViewSet.get_queryset): unexpired units, expired units, next expiry.
    stock = serializers.IntegerField(read_only=True, default=0)
    expired_stock = serializers.IntegerField(read_only=True, default=0)
    next_expiry = serializers.DateField(read_only=True, default=None)
    low_stock = serializers.SerializerMethodField()

    class Meta:
        model = Medicine
        fields = ["id", "brand_name", "generic_name", "strength", "form", "form_label", "manufacturer", "unit",
                  "prescription_required", "reorder_level", "sale_price", "rack", "rack_name", "shelf_row",
                  "shelf_column", "place", "is_active", "stock", "expired_stock", "next_expiry", "low_stock"]

    def get_low_stock(self, m):
        return m.is_active and (getattr(m, "stock", 0) or 0) <= m.reorder_level

    def validate_brand_name(self, value):
        value = _clean(value)
        if len(value) < 2:
            raise serializers.ValidationError("Enter the medicine's name.")
        return value

    def validate_sale_price(self, value):
        if value < 0:
            raise serializers.ValidationError("The price can't be negative.")
        if value > Decimal("1000000"):
            raise serializers.ValidationError("That price looks too large.")
        return value

    def validate(self, attrs):
        pharmacy = self.context["pharmacy"]
        get = lambda k: attrs.get(k, getattr(self.instance, k, None))  # noqa: E731
        for key in ("generic_name", "strength", "manufacturer", "unit"):
            if key in attrs:
                attrs[key] = _clean(attrs[key])
        rack, row, col = get("rack"), get("shelf_row"), get("shelf_column")
        if rack is None:
            if "rack" in attrs:  # taken off the shelf: clear the box too
                attrs["shelf_row"] = attrs["shelf_column"] = None
        else:
            if rack.pharmacy_id != pharmacy.id:
                raise serializers.ValidationError({"rack": "Choose one of your own racks."})
            if not row or not col:
                raise serializers.ValidationError({"shelf_row": "Choose the row and the column on the rack."})
            if not 1 <= row <= rack.rows or not 1 <= col <= rack.columns:
                raise serializers.ValidationError({"shelf_row": f"Rack {rack.name} has {rack.rows} rows and {rack.columns} columns."})
        brand, strength, form = get("brand_name"), get("strength") or "", get("form") or Medicine.Form.TABLET
        clash = Medicine.objects.filter(pharmacy=pharmacy, brand_name__iexact=brand, strength__iexact=strength, form=form)
        if clash.exclude(pk=getattr(self.instance, "pk", None)).exists():
            raise serializers.ValidationError({"brand_name": "This medicine (same name, strength and form) is already in your list."})
        return attrs
