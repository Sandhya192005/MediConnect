"""
The rules for lab orders (Step 3). Views only call these, so every way in (lab, doctor, patient) obeys them.

Status steps, each only from the one before it:
  ordered → sample_collected → processing → report_ready
Cancel: the lab, with a reason, any time before the report is ready; the patient or doctor who ordered, only
while it is still "ordered" (the lab hasn't taken a sample yet).
Each step locks the order row (select_for_update), so two clicks at once can't both move it.
"""

import re
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.providers.models import Provider, ProviderStaff

from .models import LabOrder, LabOrderItem, LabResultValue, LabTest

MAX_TESTS = 20
S = LabOrder.Status


def _notify(users, kind, title, message, link):
    from apps.notifications.realtime import create_notification

    users = [u for u in users if u is not None]
    transaction.on_commit(lambda: [create_notification(u, kind, title, message[:300], link=link) for u in users])


def _doctors_of(order: LabOrder) -> list:
    """The doctors who asked for these tests: by recommendation (2026-12-01), or an order a doctor placed before."""
    from .recommend import doctors_to_tell

    doctors = doctors_to_tell(order)
    if order.source == LabOrder.Source.DOCTOR and order.ordered_by and order.ordered_by not in doctors:
        doctors.append(order.ordered_by)
    return doctors


def lab_accounts(lab: Provider):
    from django.contrib.auth import get_user_model

    return list(get_user_model().objects.filter(provider_account__provider=lab, is_active=True))


def test_names(order: LabOrder) -> str:
    names = [i.name for i in order.items.all()]
    return ", ".join(names[:3]) + (f" and {len(names) - 3} more" if len(names) > 3 else "")


# ---- Placing an order ----

def connected_hospital(lab: Provider, hospital_id):
    """The hospital a walk-in's prescription names: only one the lab is connected with (None when not given)."""
    from apps.providers.models import HospitalLink

    if hospital_id in (None, ""):
        return None
    try:
        hospital_id = int(hospital_id)
    except (TypeError, ValueError):
        raise ValidationError({"hospital": "Choose one of your connected hospitals."})
    link = (HospitalLink.objects.select_related("hospital")
            .filter(provider=lab, hospital_id=hospital_id, status=HospitalLink.Status.CONNECTED).first())
    if link is None:
        raise ValidationError({"hospital": "Choose one of your connected hospitals."})
    return link.hospital


def create_order(*, lab: Provider, patient, source: str, by, test_ids, notes: str = "", referred_by=None) -> LabOrder:
    if lab.kind != Provider.Kind.LAB:
        raise ValidationError({"lab": "That isn't a lab."})
    if source != LabOrder.Source.LAB and not lab.is_approved:
        # Unconnected labs are invisible to patients and doctors (same rule as hospitals).
        raise ValidationError({"lab": "This lab isn't on MediConnect."})
    try:
        ids = list(dict.fromkeys(int(i) for i in (test_ids or [])))  # unique, in the order given
    except (TypeError, ValueError):
        raise ValidationError({"tests": "Choose tests from the lab's list."})
    if not ids:
        raise ValidationError({"tests": "Choose at least one test."})
    if len(ids) > MAX_TESTS:
        raise ValidationError({"tests": f"At most {MAX_TESTS} tests in one order."})
    tests = {t.id: t for t in LabTest.objects.filter(lab=lab, is_active=True, id__in=ids)}
    if len(tests) != len(ids):
        raise ValidationError({"tests": "Some of these tests aren't offered by this lab (any more)."})
    notes = str(notes or "").strip()
    if len(notes) > 500:
        raise ValidationError({"notes": "Keep the note under 500 characters."})

    with transaction.atomic():
        order = LabOrder.objects.create(lab=lab, patient=patient, source=source, ordered_by=by, notes=notes,
                                        referred_by_hospital=referred_by)
        LabOrderItem.objects.bulk_create([LabOrderItem(order=order, test=tests[i], name=tests[i].name,
                                                       price=tests[i].price) for i in ids])

    names = test_names(order)
    if source != LabOrder.Source.LAB:
        who = f"Dr. {by.get_full_name()}" if source == LabOrder.Source.DOCTOR else (patient.get_full_name() or "A patient")
        _notify(lab_accounts(lab), "lab_order_new", "New test order", f"{who} ordered {names}.", "/lab/orders")
    if source != LabOrder.Source.PATIENT:
        _notify([patient], "lab_order_new", "Tests ordered for you",
                f"{lab.name}: {names}." + (f" Ordered by Dr. {by.get_full_name()}." if source == LabOrder.Source.DOCTOR else ""),
                "/patient/lab-tests")
    return order


# ---- The lab moves the order along ----

def _prefix(lab: Provider) -> str:
    words = re.findall(r"[A-Za-z0-9]+", lab.name)
    return ("".join(w[0] for w in words)[:4] or "LAB").upper()


def next_sample_id(lab: Provider, day) -> str:
    """e.g. CD-261130-003: the lab's initials, the date, and a running number for that day. Lab row must be locked."""
    start = f"{_prefix(lab)}-{day:%y%m%d}-"
    last = (LabOrder.objects.filter(lab=lab, sample_id__startswith=start)
            .order_by("-sample_id").values_list("sample_id", flat=True).first())
    n = int(last.rsplit("-", 1)[1]) + 1 if last else 1
    return f"{start}{n:03d}"


def _locked(order_id: int, lab: Provider) -> LabOrder:
    order = LabOrder.objects.select_for_update().filter(pk=order_id, lab=lab).first()
    if order is None:
        from rest_framework.exceptions import NotFound

        raise NotFound("No such order at your lab.")
    return order


def _expect(order: LabOrder, *statuses):
    if order.status not in statuses:
        raise ValidationError({"detail": f"This order is {order.get_status_display().lower()}: that step isn't possible now."})


def _staff(lab: Provider, staff_id, field: str):
    if staff_id in (None, ""):
        return None
    member = ProviderStaff.objects.active().filter(provider=lab, pk=staff_id).first()
    if member is None:
        raise ValidationError({field: "Choose one of your lab's current employees."})
    return member


def collect_sample(order_id: int, lab: Provider, staff_id=None) -> LabOrder:
    with transaction.atomic():
        Provider.objects.select_for_update().get(pk=lab.pk)  # one sample number at a time per lab
        order = _locked(order_id, lab)
        _expect(order, S.ORDERED)
        order.collected_by = _staff(lab, staff_id, "collected_by")
        # A home visit (Step 4) is done now; its collector took the sample unless the lab says otherwise.
        from .models import HomeCollection

        visit = order.home_visits.filter(status=HomeCollection.Status.BOOKED).select_for_update().first()
        if visit is not None:
            visit.status = HomeCollection.Status.DONE
            visit.save(update_fields=["status"])
            order.collected_by = order.collected_by or visit.collector
        now = timezone.now()
        order.sample_id = next_sample_id(lab, timezone.localdate(now))
        order.status, order.sample_collected_at = S.SAMPLE_COLLECTED, now
        order.save()
    _notify([order.patient], "lab_order_update", "Sample collected",
            f"{lab.name} collected your sample for {test_names(order)}.", "/patient/lab-tests")
    return order


def start_processing(order_id: int, lab: Provider) -> LabOrder:
    with transaction.atomic():
        order = _locked(order_id, lab)
        _expect(order, S.SAMPLE_COLLECTED)
        order.status, order.processing_at = S.PROCESSING, timezone.now()
        order.save()
    return order


def _decimal(value, field: str):
    if value in (None, ""):
        return None
    try:
        d = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        raise ValidationError({field: f"“{value}” isn't a number."})
    if not d.is_finite() or abs(d) >= Decimal("1e9"):
        raise ValidationError({field: f"“{value}” isn't a usable number."})
    return d


def save_results(order_id: int, lab: Provider, rows) -> LabOrder:
    """
    Replace the order's result values. rows = [{item, value, parameter?} or {item, value, name, unit?, low?, high?}].
    With a catalog parameter, its unit and range are copied; otherwise they come from the row.
    """
    if not isinstance(rows, list):
        raise ValidationError({"results": "Send a list of values."})
    with transaction.atomic():
        order = _locked(order_id, lab)
        _expect(order, S.SAMPLE_COLLECTED, S.PROCESSING)
        items = {i.id: i for i in order.items.select_related("test")}
        new, seen = [], set()
        for n, row in enumerate(rows):
            if not isinstance(row, dict):
                raise ValidationError({"results": "Each value needs a test and a number."})
            item = items.get(row.get("item")) if isinstance(row.get("item"), int) else None
            if item is None:
                raise ValidationError({"results": f"Value {n + 1}: not a test in this order."})
            value = _decimal(row.get("value"), "results")
            if value is None:
                continue  # left empty: not measured (yet)
            param = None
            if row.get("parameter") not in (None, ""):
                param = item.test.parameters.filter(pk=row["parameter"]).first() if item.test else None
                if param is None:
                    raise ValidationError({"results": f"Value {n + 1}: not a value this test measures."})
                name, unit, low, high = param.name, param.unit, param.normal_low, param.normal_high
            else:
                name = " ".join(str(row.get("name", "")).split())[:80]
                if not name:
                    raise ValidationError({"results": f"Value {n + 1}: give it a name."})
                unit = str(row.get("unit", "")).strip()[:20]
                low, high = _decimal(row.get("low"), "results"), _decimal(row.get("high"), "results")
                if low is not None and high is not None and low > high:
                    raise ValidationError({"results": f"{name}: the normal range is the wrong way round."})
            if (item.id, name.lower()) in seen:
                raise ValidationError({"results": f"{name} is entered twice for {item.name}."})
            seen.add((item.id, name.lower()))
            new.append(LabResultValue(item=item, parameter=param, name=name, unit=unit, value=value,
                                      normal_low=low, normal_high=high,
                                      flag=LabResultValue.flag_for(value, low, high)))
        LabResultValue.objects.filter(item__order=order).delete()
        LabResultValue.objects.bulk_create(new)  # bulk_create skips save(): the flag is set above
    return order


def mark_ready(order_id: int, lab: Provider, *, request, data) -> LabOrder:
    """The report file is required: it goes into the patient's records (Step 2), linked to the order."""
    from apps.records.serializers import MedicalRecordSerializer

    with transaction.atomic():
        order = _locked(order_id, lab)
        _expect(order, S.PROCESSING)
        if not data.get("file"):
            raise ValidationError({"file": "Upload the report (PDF, JPG or PNG)."})
        verified = _staff(lab, data.get("verified_by"), "verified_by")
        title = str(data.get("title") or "").strip() or f"{test_names(order)} report"[:150]
        s = MedicalRecordSerializer(
            data={"title": title[:150], "record_type": "lab_report", "record_date": timezone.localdate().isoformat(),
                  "notes": str(data.get("notes", ""))[:1000], "file": data["file"]},
            context={"request": request, "patient": order.patient, "provider": lab})
        s.is_valid(raise_exception=True)
        order.report = s.save()
        order.verified_by = verified
        order.status, order.report_ready_at = S.REPORT_READY, timezone.now()
        order.save()

    names = test_names(order)
    _notify([order.patient], "lab_report_ready", "Lab report ready",
            f"{lab.name}: your report for {names} is ready. It's in your medical records.", "/patient/lab-tests")
    doctors = _doctors_of(order)
    if doctors:
        patient_name = order.patient.get_full_name() or "your patient"
        _notify(doctors, "lab_report_ready", "Lab report ready",
                f"{lab.name}: {patient_name}'s report for {names} is ready. It's in the patient's records.", "/doctor/lab-tests")
    return order


# ---- Cancelling ----

def cancel(order: LabOrder, *, by, reason: str, as_lab: bool) -> LabOrder:
    reason = str(reason or "").strip()[:300]
    with transaction.atomic():
        order = LabOrder.objects.select_for_update().get(pk=order.pk)
        if as_lab:
            _expect(order, S.ORDERED, S.SAMPLE_COLLECTED, S.PROCESSING)
            if not reason:
                raise ValidationError({"reason": "Tell the patient why."})
        else:
            if order.status != S.ORDERED:
                raise ValidationError({"detail": "The lab has already taken the sample: ask the lab to cancel it."})
        order.status, order.cancelled_at, order.cancel_reason = S.CANCELLED, timezone.now(), reason
        order.save()
        from .models import HomeCollection  # a booked home visit goes with the order (Step 4)

        order.home_visits.filter(status=HomeCollection.Status.BOOKED).update(
            status=HomeCollection.Status.CANCELLED, cancel_reason="The order was cancelled.")

    names = test_names(order)
    if as_lab:
        msg = f"{order.lab.name} cancelled {names}: {reason}"
        _notify([order.patient], "lab_order_cancelled", "Lab order cancelled", msg, "/patient/lab-tests")
        _notify(_doctors_of(order), "lab_order_cancelled", "Lab order cancelled", msg, "/doctor/lab-tests")
    else:
        _notify(lab_accounts(order.lab), "lab_order_cancelled", "Test order cancelled",
                f"The order for {names} ({order.patient.get_full_name() or 'a patient'}) was cancelled.", "/lab/orders")
    return order


def may_cancel(order: LabOrder, user) -> bool:
    """For the buttons: the patient, or the doctor who ordered, while the order is still 'ordered'."""
    if order.status != S.ORDERED:
        return False
    return order.patient_id == user.id or (order.source == LabOrder.Source.DOCTOR and order.ordered_by_id == user.id)
