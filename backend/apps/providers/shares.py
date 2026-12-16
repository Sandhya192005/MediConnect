"""
Profit share between a connected hospital and a pharmacy or lab (owner request 2026-12-04, map phase D).

Agreeing:  one side proposes the hospital's percentage on a connected link; the other accepts or declines (a
           note is needed to decline); the proposer may withdraw it while it waits. An accepted one applies to
           bills made from then on and replaces the one before; older bills keep their percentage.
Working it out (the "automation agent"): whenever a pharmacy sale or a lab bill is saved (made, edited, paid,
           reopened, cancelled), a signal queues a Celery job after the change is committed; the job works out
           that bill's share again and stores it (ShareEntry). Accepting an agreement queues the same for the
           link's bills made since then.
           Pharmacy: hospital_percent of the sale's profit (price − batch cost, less discounts; units without a
           purchase price left out), for sales on a prescription from that hospital (Sale.rx_hospital).
           Lab:      hospital_percent of the bill once it is paid (status Completed); a pending bill shows what it
           will be ("waiting for payment"), for orders that hospital referred.
Seeing:    both sides see each bill's two shares and the totals; the pharmacy's profit (the base) only itself.
"""

from decimal import ROUND_HALF_UP, Decimal

from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.exceptions import NotFound, ValidationError

from .models import HospitalLink, ShareAgreement, ShareEntry

A, E, SIDE = ShareAgreement.Status, ShareEntry.Status, HospitalLink.Side
ZERO, PAISA = Decimal("0"), Decimal("0.01")


# ---------------- agreeing ----------------

def _percent(value) -> Decimal:
    try:
        p = Decimal(str(value)).quantize(PAISA)
    except Exception:
        raise ValidationError({"hospital_percent": "Give a percentage from 0 to 100."})
    if not ZERO <= p <= Decimal("100"):
        raise ValidationError({"hospital_percent": "Give a percentage from 0 to 100."})
    return p


def propose(link: HospitalLink, *, side: str, user, hospital_percent, note: str = "") -> ShareAgreement:
    from .links import tell_other_side

    p = _percent(hospital_percent)
    with transaction.atomic():
        link = HospitalLink.objects.select_for_update().get(pk=link.pk)
        if link.status != HospitalLink.Status.CONNECTED:
            raise ValidationError({"detail": "Connect first: a share is agreed between connected partners."})
        if link.share_agreements.filter(status=A.PENDING).exists():
            raise ValidationError({"detail": "A proposal is already waiting for an answer. Withdraw it first, or answer it."})
        try:
            with transaction.atomic():
                ag = ShareAgreement.objects.create(link=link, hospital_percent=p, proposed_by=side, proposed_by_user=user,
                                                   note=str(note or "").strip()[:300])
        except IntegrityError:
            raise ValidationError({"detail": "A proposal is already waiting for an answer."})
    me = link.hospital.name if side == SIDE.HOSPITAL else link.provider.name
    tell_other_side(link, side, "hospital_link_share", "Profit share proposed",
                    f"{me} proposes: the hospital gets {p}% of the profit share. Accept or decline it on the connection's details.", details=True)
    return ag


def _pending(agreement_id, scope_links) -> ShareAgreement:
    ag = (ShareAgreement.objects.select_for_update().select_related("link__hospital", "link__provider")
          .filter(pk=agreement_id, link__in=scope_links).first())
    if ag is None:
        raise NotFound()
    if ag.status != A.PENDING:
        raise ValidationError({"detail": "This proposal has already been answered."})
    return ag


def answer(agreement_id, *, scope_links, side: str, user, accept: bool, note: str = "") -> ShareAgreement:
    from .links import tell_other_side

    note = str(note or "").strip()[:300]
    with transaction.atomic():
        ag = _pending(agreement_id, scope_links)
        if ag.proposed_by == side:
            raise ValidationError({"detail": "The other side answers your proposal."})
        if ag.link.status != HospitalLink.Status.CONNECTED:
            raise ValidationError({"detail": "You're not connected any more."})
        if not accept and not note:
            raise ValidationError({"note": "Tell them why you're declining."})
        now = timezone.now()
        if accept:
            ShareAgreement.objects.filter(link=ag.link, status=A.ACTIVE).update(status=A.REPLACED)
            ag.status = A.ACTIVE
        else:
            ag.status = A.DECLINED
        ag.decided_at, ag.decided_by_user, ag.decision_note = now, user, note
        ag.save()
        if accept:
            link_id = ag.link_id
            transaction.on_commit(lambda: _queue_link(link_id))
    me = ag.link.hospital.name if side == SIDE.HOSPITAL else ag.link.provider.name
    if accept:
        tell_other_side(ag.link, side, "hospital_link_share", "Profit share agreed",
                        f"{me} accepted: the hospital gets {ag.hospital_percent}% of the profit share from now on.", details=True)
    else:
        tell_other_side(ag.link, side, "hospital_link_share", "Profit share declined", f"{me} declined: {note}", details=True)
    return ag


def withdraw(agreement_id, *, scope_links, side: str) -> ShareAgreement:
    with transaction.atomic():
        ag = _pending(agreement_id, scope_links)
        if ag.proposed_by != side:
            raise ValidationError({"detail": "Only the side that proposed it can withdraw it."})
        ag.status, ag.decided_at = A.WITHDRAWN, timezone.now()
        ag.save()
    return ag


def agreement_data(link: HospitalLink, side: str) -> dict:
    """The link's agreed share and any proposal waiting, as one side sees them."""
    rows = list(link.share_agreements.filter(status__in=[A.ACTIVE, A.PENDING]))
    active = next((a for a in rows if a.status == A.ACTIVE), None)
    pending = next((a for a in rows if a.status == A.PENDING), None)
    return {
        "active": {"id": active.id, "hospital_percent": str(active.hospital_percent),
                   "business_percent": str(Decimal("100") - active.hospital_percent), "since": active.decided_at} if active else None,
        "pending": {"id": pending.id, "hospital_percent": str(pending.hospital_percent), "proposed_by": pending.proposed_by,
                    "incoming": pending.proposed_by != side, "note": pending.note, "created_at": pending.created_at} if pending else None,
    }


# ---------------- working it out (the background job) ----------------

def _agreement_at(hospital_id, provider_id, when):
    """The agreement in force at `when` between this hospital and business (the newest agreed before it)."""
    return (ShareAgreement.objects.filter(link__hospital_id=hospital_id, link__provider_id=provider_id,
                                          status__in=[A.ACTIVE, A.REPLACED], decided_at__lte=when)
            .select_related("link").order_by("-decided_at", "-id").first())


def _split(base: Decimal, percent: Decimal) -> tuple[Decimal, Decimal]:
    hospital = max(ZERO, (base * percent / Decimal("100")).quantize(PAISA, rounding=ROUND_HALF_UP))
    return hospital, base - hospital


def _store(*, ag, sale=None, lab_bill=None, base: Decimal, status: str) -> ShareEntry:
    hospital, business = _split(base, ag.hospital_percent) if status != E.NOT_COUNTED else (ZERO, ZERO)
    key = {"sale": sale} if sale is not None else {"lab_bill": lab_bill}
    fields = dict(link=ag.link, agreement=ag, percent=ag.hospital_percent, base_amount=base,
                  hospital_share=hospital, business_share=business, status=status)
    try:
        entry, _ = ShareEntry.objects.update_or_create(**key, defaults=fields)
    except IntegrityError:  # two jobs for the same bill at once: the other one created it, update it
        entry = ShareEntry.objects.get(**key)
        ShareEntry.objects.filter(pk=entry.pk).update(**fields)
    return entry


def compute_sale(sale_id: int):
    from apps.pharmacy.hospital_report import _profit
    from apps.pharmacy.models import Sale

    sale = (Sale.objects.filter(pk=sale_id).prefetch_related("items__taken__batch").first())
    if sale is None:
        return None
    ag = _agreement_at(sale.rx_hospital_id, sale.pharmacy_id, sale.sold_at) if sale.rx_hospital_id else None
    if ag is None:
        ShareEntry.objects.filter(sale=sale).delete()  # no agreement covers it (or no hospital prescription)
        return None
    if sale.status != Sale.Status.COMPLETED:
        return _store(ag=ag, sale=sale, base=ZERO, status=E.NOT_COUNTED)
    profit, _unknown = _profit(sale)
    return _store(ag=ag, sale=sale, base=profit.quantize(PAISA), status=E.COUNTED)


def bill_hospital_id(bill):
    """The hospital that referred a lab bill's order: a doctor's recommendation first, else the walk-in's prescription."""
    rec = bill.order.recommendations.exclude(hospital__isnull=True).order_by("created_at").first()
    return rec.hospital_id if rec else bill.order.referred_by_hospital_id


def compute_lab_bill(bill_id: int):
    from apps.labs.models import LabBill

    bill = LabBill.objects.filter(pk=bill_id).select_related("order").first()
    if bill is None:
        return None
    hospital_id = bill_hospital_id(bill)
    ag = _agreement_at(hospital_id, bill.lab_id, bill.created_at) if hospital_id else None
    if ag is None:
        ShareEntry.objects.filter(lab_bill=bill).delete()
        return None
    if bill.status == LabBill.Status.CANCELLED:
        return _store(ag=ag, lab_bill=bill, base=ZERO, status=E.NOT_COUNTED)
    status = E.COUNTED if bill.status == LabBill.Status.COMPLETED else E.WAITING
    return _store(ag=ag, lab_bill=bill, base=bill.total, status=status)


def _queue_link(link_id: int):
    from .tasks import recompute_link_shares_task

    recompute_link_shares_task.delay(link_id)


def recompute_link(link_id: int) -> int:
    """After an agreement is accepted: work out again every bill this hospital and business made since then."""
    from django.db.models import Q

    from apps.labs.models import LabBill
    from apps.pharmacy.models import Sale

    link = HospitalLink.objects.get(pk=link_id)
    since = (ShareAgreement.objects.filter(link=link, status=A.ACTIVE).values_list("decided_at", flat=True).first())
    if since is None:
        return 0
    n = 0
    for sale_id in Sale.objects.filter(pharmacy=link.provider, rx_hospital=link.hospital, sold_at__gte=since).values_list("id", flat=True):
        compute_sale(sale_id)
        n += 1
    bills = LabBill.objects.filter(lab=link.provider, created_at__gte=since).filter(
        Q(order__recommendations__hospital=link.hospital) | Q(order__referred_by_hospital=link.hospital)).distinct()
    for bill_id in bills.values_list("id", flat=True):
        compute_lab_bill(bill_id)
        n += 1
    return n


# ---------------- what the report shows ----------------

def entry_data(entry: ShareEntry | None, for_business: bool) -> dict | None:
    if entry is None:
        return None
    out = {"percent": str(entry.percent), "hospital_share": str(entry.hospital_share),
           "business_share": str(entry.business_share), "status": entry.status, "status_label": entry.get_status_display(),
           "computed_at": entry.computed_at}
    if for_business:
        out["base_amount"] = str(entry.base_amount)  # the pharmacy's profit: only the business sees it
    return out


def totals(entries, for_business: bool) -> dict:
    counted = [e for e in entries if e is not None and e.status == E.COUNTED]
    waiting = [e for e in entries if e is not None and e.status == E.WAITING]
    return {
        "hospital_total": str(sum((e.hospital_share for e in counted), ZERO)),
        "business_total": str(sum((e.business_share for e in counted), ZERO)),
        "hospital_waiting": str(sum((e.hospital_share for e in waiting), ZERO)),
        "bills_counted": len(counted),
    }
