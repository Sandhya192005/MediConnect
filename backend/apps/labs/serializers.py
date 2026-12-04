from decimal import Decimal

from django.db import transaction
from rest_framework import serializers

from .models import LabOrder, LabResultValue, LabTest, LabTestParameter
from .services import may_cancel


class ParameterSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)

    class Meta:
        model = LabTestParameter
        fields = ["id", "name", "unit", "normal_low", "normal_high"]

    def validate_name(self, value):
        value = " ".join(value.split())
        if not value:
            raise serializers.ValidationError("Name the value, e.g. Haemoglobin.")
        return value

    def validate(self, attrs):
        low, high = attrs.get("normal_low"), attrs.get("normal_high")
        if low is not None and high is not None and low > high:
            raise serializers.ValidationError({"normal_high": "The upper limit must be above the lower one."})
        return attrs


class LabTestSerializer(serializers.ModelSerializer):
    """The lab's catalog. `parameters` is written as the whole list: rows not sent are removed."""

    sample_type_label = serializers.CharField(source="get_sample_type_display", read_only=True)
    parameters = ParameterSerializer(many=True, required=False)

    class Meta:
        model = LabTest
        fields = ["id", "name", "code", "sample_type", "sample_type_label", "price", "turnaround_hours",
                  "home_collection", "preparation", "is_active", "parameters"]

    def validate_name(self, value):
        value = " ".join(value.split())
        if len(value) < 2:
            raise serializers.ValidationError("Enter the test's name.")
        lab = self.context["lab"]
        clash = LabTest.objects.filter(lab=lab, name__iexact=value).exclude(pk=getattr(self.instance, "pk", None))
        if clash.exists():
            raise serializers.ValidationError("Your lab already has a test with this name.")
        return value

    def validate_price(self, value):
        if value < 0:
            raise serializers.ValidationError("The price can't be negative.")
        if value > Decimal("1000000"):
            raise serializers.ValidationError("That price looks too large.")
        return value

    def validate_parameters(self, rows):
        names = [r["name"].lower() for r in rows]
        if len(names) != len(set(names)):
            raise serializers.ValidationError("Each value can be listed only once.")
        if len(rows) > 40:
            raise serializers.ValidationError("At most 40 values per test.")
        return rows

    def _save_parameters(self, test, rows):
        keep = []
        existing = {p.id: p for p in test.parameters.all()}
        for pos, row in enumerate(rows):
            p = existing.get(row.get("id")) or LabTestParameter(test=test)
            for key in ("name", "unit", "normal_low", "normal_high"):
                setattr(p, key, row.get(key, "" if key in ("name", "unit") else None))
            p.position = pos
            p.save()
            keep.append(p.id)
        test.parameters.exclude(id__in=keep).delete()  # old results keep their copied name, unit and range

    def create(self, data):
        rows = data.pop("parameters", [])
        with transaction.atomic():
            test = LabTest.objects.create(lab=self.context["lab"], **data)
            self._save_parameters(test, rows)
        return test

    def update(self, test, data):
        rows = data.pop("parameters", None)
        with transaction.atomic():
            for k, v in data.items():
                setattr(test, k, v)
            test.save()
            if rows is not None:
                # Names must stay unique: free the old names first, then write the new list.
                self._save_parameters(test, rows)
        return test


class ResultSerializer(serializers.ModelSerializer):
    flag_label = serializers.CharField(source="get_flag_display", read_only=True)

    class Meta:
        model = LabResultValue
        fields = ["id", "parameter", "name", "unit", "value", "normal_low", "normal_high", "flag", "flag_label"]


class LabOrderSerializer(serializers.ModelSerializer):
    """
    One order. Result values are shown to the lab always, and to the patient and doctor only once the
    report is ready (a value that isn't checked yet is never shown as a result).
    """

    status_label = serializers.CharField(source="get_status_display", read_only=True)
    source_label = serializers.CharField(source="get_source_display", read_only=True)
    lab = serializers.SerializerMethodField()
    patient = serializers.SerializerMethodField()
    ordered_by_name = serializers.SerializerMethodField()
    items = serializers.SerializerMethodField()
    total = serializers.DecimalField(max_digits=10, decimal_places=2, read_only=True)
    collected_by_name = serializers.CharField(source="collected_by.full_name", read_only=True, default=None)
    verified_by_name = serializers.CharField(source="verified_by.full_name", read_only=True, default=None)
    report_id = serializers.IntegerField(source="report.id", read_only=True, default=None)
    can_cancel = serializers.SerializerMethodField()
    # A walk-in whose prescription names a connected hospital (2026-12-02); the patient sees it too.
    referred_by_hospital_name = serializers.CharField(source="referred_by_hospital.name", read_only=True, default=None)
    # Step 4: the latest home visit (booked, done or cancelled), and whether the patient may book one now.
    home_visit = serializers.SerializerMethodField()
    home_possible = serializers.SerializerMethodField()
    bill = serializers.SerializerMethodField()  # Step 5: the live bill, for the lab and the patient

    class Meta:
        model = LabOrder
        fields = ["id", "lab", "patient", "source", "source_label", "ordered_by_name", "status", "status_label",
                  "sample_id", "notes", "items", "total", "collected_by_name", "verified_by_name", "report_id",
                  "cancel_reason", "can_cancel", "created_at", "sample_collected_at", "processing_at",
                  "report_ready_at", "cancelled_at", "home_visit", "home_possible", "bill", "referred_by_hospital_name"]

    def get_bill(self, o):
        request = self.context.get("request")
        if not self._viewer_is_lab() and not (request and request.user.id == o.patient_id):
            return None  # a doctor doesn't see the patient's money
        live = [b for b in o.bills.all() if b.status != "cancelled"]
        if not live:
            return None
        b = live[0]
        return {"id": b.id, "number": b.number, "status": b.status, "status_label": b.get_status_display(), "total": b.total}

    def get_home_visit(self, o):
        visits = sorted(o.home_visits.all(), key=lambda v: v.created_at)
        if not visits:
            return None
        v = visits[-1]
        request = self.context.get("request")
        private = not self._viewer_is_lab() and not (request and request.user.id == o.patient_id)
        return {"id": v.id, "slot_start": v.slot_start, "slot_end": v.slot_end, "status": v.status,
                "status_label": v.get_status_display(), "collector_name": v.collector.full_name,
                "cancel_reason": v.cancel_reason,
                # The address and phone are the patient's: only the lab and the patient see them.
                "address": None if private else v.address, "phone": None if private else v.phone}

    def get_home_possible(self, o):
        """Every test allows it, the lab is connected, and the sample isn't taken yet (and no visit is booked)."""
        if o.status != LabOrder.Status.ORDERED or not o.lab.is_approved:
            return False
        if any(v.status == "booked" for v in o.home_visits.all()):
            return False
        items = list(o.items.all())
        return bool(items) and all(i.test is not None and i.test.home_collection for i in items)

    def _viewer_is_lab(self):
        return bool(self.context.get("as_lab"))

    def get_lab(self, o):
        return {"id": o.lab_id, "name": o.lab.name, "city": o.lab.city, "phone": o.lab.phone, "address": o.lab.address}

    def get_patient(self, o):
        profile = getattr(o.patient, "patient_profile", None)
        return {"patient_id": profile.patient_id if profile else None, "name": o.patient.get_full_name() or o.patient.email}

    def get_ordered_by_name(self, o):
        if o.ordered_by is None:
            return None
        name = o.ordered_by.get_full_name() or o.ordered_by.email
        return f"Dr. {name}" if o.source == LabOrder.Source.DOCTOR else name

    def get_items(self, o):
        show = self._viewer_is_lab() or o.status == LabOrder.Status.REPORT_READY
        out = []
        for i in o.items.all():
            row = {"id": i.id, "test": i.test_id, "name": i.name, "price": str(i.price)}
            if show:
                row["results"] = ResultSerializer(i.results.all(), many=True).data
            if self._viewer_is_lab():  # for the results form: what the catalog says this test measures
                row["parameters"] = ParameterSerializer(i.test.parameters.all(), many=True).data if i.test else []
            out.append(row)
        return out

    def get_can_cancel(self, o):
        request = self.context.get("request")
        if self._viewer_is_lab():
            return o.status in (LabOrder.Status.ORDERED, LabOrder.Status.SAMPLE_COLLECTED, LabOrder.Status.PROCESSING)
        return bool(request) and may_cancel(o, request.user)


class PublicLabTestSerializer(serializers.ModelSerializer):
    sample_type_label = serializers.CharField(source="get_sample_type_display", read_only=True)

    class Meta:
        model = LabTest
        fields = ["id", "name", "code", "sample_type", "sample_type_label", "price", "turnaround_hours",
                  "home_collection", "preparation"]
