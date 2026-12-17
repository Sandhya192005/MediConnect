"""
Home sample collection (owner request 2026-11-30, lab & pharmacy Step 4).

- The lab sets its weekly collection hours. They become 30-minute slots.
- A slot is free while at least one of the lab's collectors (phlebotomists and lab technicians working there
  that day) has no booked visit at that time. Booking picks the first free collector.
- Integrity lives in PostgreSQL, like appointments: the booking locks the lab row, re-checks the slot, and a
  partial unique constraint (collector, slot_start) refuses a double booking even if two requests race.
- Only for orders still waiting for the sample, whose tests all allow home collection, at a connected lab.
- Slots start at least 2 hours from now (time to travel) and at most 14 days ahead.
"""

from datetime import datetime, time, timedelta

from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.providers.models import Provider, ProviderStaff

from .models import HomeCollection, LabCollectionHours, LabOrder

SLOT = timedelta(minutes=30)
MIN_LEAD = timedelta(hours=2)
MAX_DAYS = 14
COLLECTOR_KINDS = [ProviderStaff.Kind.PHLEBOTOMIST, ProviderStaff.Kind.LAB_TECHNICIAN]
MAX_BLOCKS = 21


def collectors(lab: Provider, day):
    return ProviderStaff.objects.active(on=day).filter(provider=lab, kind__in=COLLECTOR_KINDS).order_by("id")


def home_slots(lab: Provider, day) -> list[dict]:
    """Every slot of that day with how many collectors are still free (0 = full). Past / too-soon slots are left out."""
    tz = timezone.get_current_timezone()
    now = timezone.now()
    today = timezone.localdate(now)
    if day < today or day > today + timedelta(days=MAX_DAYS):
        return []
    people = list(collectors(lab, day).values_list("id", flat=True))
    taken: dict[datetime, set] = {}
    for start, cid in HomeCollection.objects.filter(order__lab=lab, status=HomeCollection.Status.BOOKED,
                                                    slot_start__date=day).values_list("slot_start", "collector_id"):
        taken.setdefault(timezone.localtime(start), set()).add(cid)
    slots = []
    for block in lab.collection_hours.filter(weekday=day.weekday()):
        start = datetime.combine(day, block.start_time, tzinfo=tz)
        end = datetime.combine(day, block.end_time, tzinfo=tz)
        while start + SLOT <= end:
            if start >= now + MIN_LEAD:
                free = len([p for p in people if p not in taken.get(start, set())])
                slots.append({"start": start, "end": start + SLOT, "free": free})
            start += SLOT
    return slots


def check_order_for_home(order: LabOrder):
    if order.status != LabOrder.Status.ORDERED:
        raise ValidationError({"detail": "A home visit can only be booked before the sample is taken."})
    if not order.lab.is_approved:
        raise ValidationError({"detail": "This lab isn't on MediConnect."})
    items = list(order.items.select_related("test"))
    if not items or any(i.test is None or not i.test.home_collection for i in items):
        raise ValidationError({"detail": "Not every test in this order can be collected at home. Visit the lab instead."})


def book_home(order: LabOrder, *, slot_start, address: str, phone: str, by) -> HomeCollection:
    address = " ".join(str(address or "").split())
    phone = str(phone or "").strip()
    errors = {}
    if len(address) < 10:
        errors["address"] = "Enter the full address, so the collector can find you."
    if len(address) > 300:
        errors["address"] = "Keep the address under 300 characters."
    digits = sum(c.isdigit() for c in phone)
    if not (7 <= digits <= 15) or not all(c.isdigit() or c in "+- ()" for c in phone):
        errors["phone"] = "Enter a phone number of 7 to 15 digits."
    if errors:
        raise ValidationError(errors)
    if isinstance(slot_start, str):
        try:
            slot_start = datetime.fromisoformat(slot_start)
        except ValueError:
            raise ValidationError({"slot_start": "Choose one of the times shown."})
    if timezone.is_naive(slot_start):
        slot_start = timezone.make_aware(slot_start)
    slot_start = timezone.localtime(slot_start)

    try:
        with transaction.atomic():
            Provider.objects.select_for_update().get(pk=order.lab_id)  # one booking at a time per lab
            order = LabOrder.objects.select_for_update().select_related("lab").get(pk=order.pk)
            check_order_for_home(order)
            if order.home_visits.filter(status=HomeCollection.Status.BOOKED).exists():
                raise ValidationError({"detail": "This order already has a home visit booked. Cancel it first to change the time."})
            slot = next((s for s in home_slots(order.lab, slot_start.date()) if s["start"] == slot_start), None)
            if slot is None:
                raise ValidationError({"slot_start": "That time isn't offered. Choose one of the times shown."})
            busy = set(HomeCollection.objects.filter(order__lab=order.lab, status=HomeCollection.Status.BOOKED,
                                                     slot_start=slot_start).values_list("collector_id", flat=True))
            collector = collectors(order.lab, slot_start.date()).exclude(id__in=busy).first()
            if collector is None:
                raise ValidationError({"slot_start": "That time was just taken. Choose another."})
            visit = HomeCollection.objects.create(order=order, collector=collector, slot_start=slot_start,
                                                  slot_end=slot_start + SLOT, address=address, phone=phone, booked_by=by)
    except IntegrityError:  # the database's own double-booking guard
        raise ValidationError({"slot_start": "That time was just taken. Choose another."})

    from .services import _notify, lab_accounts, test_names

    when = f"{timezone.localtime(visit.slot_start):%a %d %b, %I:%M %p}"
    _notify(lab_accounts(order.lab), "lab_home_booked", "Home Collection booked",
            f"{order.patient.get_full_name() or 'A patient'}: {test_names(order)} on {when}. {collector.full_name} is assigned.",
            f"/lab/home#lab-visit-{visit.id}")
    return visit


def cancel_home(visit: HomeCollection, *, reason: str = "", by_lab: bool) -> HomeCollection:
    reason = str(reason or "").strip()[:300]
    if by_lab and not reason:
        raise ValidationError({"reason": "Tell the patient why."})
    with transaction.atomic():
        visit = HomeCollection.objects.select_for_update().get(pk=visit.pk)
        if visit.status != HomeCollection.Status.BOOKED:
            raise ValidationError({"detail": f"This visit is already {visit.get_status_display().lower()}."})
        visit.status, visit.cancel_reason = HomeCollection.Status.CANCELLED, reason
        visit.save()

    from .services import _notify, lab_accounts

    order = visit.order
    when = f"{timezone.localtime(visit.slot_start):%a %d %b, %I:%M %p}"
    if by_lab:
        _notify([order.patient], "lab_home_cancelled", "Home visit cancelled",
                f"{order.lab.name} cancelled the home visit on {when}: {reason} Your order is still open: book another time or visit the lab.",
                f"/patient/lab-tests#lab-order-{order.id}")
    else:
        _notify(lab_accounts(order.lab), "lab_home_cancelled", "Home visit cancelled",
                f"{order.patient.get_full_name() or 'A patient'} cancelled the home visit on {when}.", f"/lab/home#lab-visit-{visit.id}")
    return visit


def booked_visit(order: LabOrder):
    return order.home_visits.filter(status=HomeCollection.Status.BOOKED).select_related("collector").first()


def set_hours(lab: Provider, rows) -> list[LabCollectionHours]:
    """Replace the lab's weekly collection hours with this list of {weekday, start_time, end_time}."""
    if not isinstance(rows, list) or len(rows) > MAX_BLOCKS:
        raise ValidationError({"hours": f"Send up to {MAX_BLOCKS} blocks of hours."})
    clean = []
    for n, row in enumerate(rows, 1):
        try:
            day = int(row.get("weekday"))
            start, end = time.fromisoformat(str(row.get("start_time"))), time.fromisoformat(str(row.get("end_time")))
        except (TypeError, ValueError, AttributeError):
            raise ValidationError({"hours": f"Block {n}: choose a day and a start and end time."})
        if not 0 <= day <= 6:
            raise ValidationError({"hours": f"Block {n}: not a day of the week."})
        if end <= start:
            raise ValidationError({"hours": f"Block {n}: the end must be after the start."})
        if datetime.combine(datetime.min, end) - datetime.combine(datetime.min, start) < SLOT:
            raise ValidationError({"hours": f"Block {n}: make it at least 30 minutes."})
        clean.append((day, start, end))
    for day in range(7):
        blocks = sorted((s, e) for d, s, e in clean if d == day)
        for (s1, e1), (s2, e2) in zip(blocks, blocks[1:]):
            if s2 < e1:
                raise ValidationError({"hours": "Two blocks on the same day overlap."})
    with transaction.atomic():
        lab.collection_hours.all().delete()
        LabCollectionHours.objects.bulk_create([LabCollectionHours(lab=lab, weekday=d, start_time=s, end_time=e)
                                                for d, s, e in clean])
    return list(lab.collection_hours.all())
