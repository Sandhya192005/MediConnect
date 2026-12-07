"""
Reading a pharmacy's or lab's own website (owner request 2026-12-04, map phase C).

  patient presses "Read their website" on a place from OpenStreetMap
  → request_read(): at most one read per place at a time, none while a copy is fresh (24 h),
    10 presses per patient per hour → a background job on the "scraper" queue
  → read_place(): URL safety (no private addresses) + robots.txt → Playwright reads the home page and a few
    useful pages of the same site (contact, timings, tests, prices, services) → rules read the text (never AI)
  → PlaceWebsite keeps the phones, hours, address, services and (labs) tests with prices, the page they came
    from and when; everyone sees it on the map for 24 h.

It is information only: it never makes a place bookable, and nothing is sent to the site but page visits.
"""

import logging
import re
from datetime import timedelta

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.exceptions import Throttled, ValidationError

from apps.scraper import browser
from apps.scraper.extract import PHONE, TIMING
from apps.scraper.safety import UnsafeURL, check_public_url

from .models import MapPlace, PlaceWebsite

log = logging.getLogger(__name__)
S = PlaceWebsite.Status

READS_PER_HOUR = 10
MAX_PAGES = 4
STUCK_AFTER = timedelta(minutes=10)
RETRY_AFTER = timedelta(minutes=60)
# The pages worth opening on a pharmacy's or lab's site.
PLACE_LINK = re.compile(r"contact|timing|hours|test|price|package|service|about|location|reach|branch|home[- ]?(collection|delivery)", re.I)

SERVICES = [  # label shown to patients ← words on the site
    ("Home sample collection", re.compile(r"home\s*(sample)?\s*collection|sample\s*collection\s*(at|from)\s*home", re.I)),
    ("Home delivery", re.compile(r"home\s*delivery|door\s*(step)?\s*delivery|deliver(y|ed)?\s*to\s*your\s*(home|door)", re.I)),
    ("Open 24 hours", re.compile(r"24\s*[x×/]\s*7|24\s*hours|round\s*the\s*clock|open\s*24", re.I)),
    ("Online reports", re.compile(r"online\s*reports?|reports?\s*(on|via)\s*(whatsapp|email|online)|download\s*(your\s*)?reports?", re.I)),
    ("NABL accredited", re.compile(r"\bNABL\b", re.I)),
    ("Health packages", re.compile(r"health\s*(check)?\s*packages?|full\s*body\s*check", re.I)),
    ("Online orders", re.compile(r"order\s*online|upload\s*(your\s*)?prescription", re.I)),
    ("Insurance / cashless", re.compile(r"cashless|insurance", re.I)),
]
PRICE = re.compile(r"(?:₹|rs\.?|inr)\s*([0-9][0-9,]{0,6}(?:\.\d{1,2})?)", re.I)
TEST_WORD = re.compile(r"test|profile|panel|count|sugar|glucose|thyroid|lipid|liver|kidney|vitamin|hba1c|cbc|tsh|"
                       r"urine|culture|x-?ray|scan|ultrasound|ecg|package|screening|haemoglobin|hemoglobin", re.I)
HOURS_LINE = re.compile(r"\b(?:timings?|hours|open|working)\b", re.I)
ADDRESS_LINE = re.compile(r"^\s*(?:address|location|visit us|find us)\s*[:\-–]\s*(.{8,})$", re.I)


# ---------------- reading the text (rules only) ----------------

def _phones(text: str) -> list[str]:
    out = []
    for m in PHONE.findall(text):
        digits = re.sub(r"\D", "", m)
        if 10 <= len(digits) <= 13 and m.strip() not in out:  # a phone, not a date or a price
            out.append(m.strip())
    return out[:3]


def _hours(text: str) -> str:
    for line in text.splitlines():
        if re.search(r"24\s*[x×/]\s*7|open\s*24\s*hours", line, re.I):
            return "Open 24 hours"
        if HOURS_LINE.search(line):
            t = TIMING.search(line)
            if t:
                return " ".join(line.split())[:200]
    return ""


def _address(text: str) -> str:
    for line in text.splitlines():
        m = ADDRESS_LINE.match(line)
        if m:
            return " ".join(m.group(1).split())[:300]
    return ""


def _tests(text: str) -> list[dict]:
    """Lines like "Complete Blood Count (CBC) – ₹350": a test name and a price, as the site lists them."""
    out, seen = [], set()
    for line in text.splitlines():
        m = PRICE.search(line)
        if not m:
            continue
        name = " ".join(PRICE.sub("", line).replace("|", " ").split()).strip(" -–:—.,")
        if not (3 <= len(name) <= 80) or not TEST_WORD.search(name) or name.lower() in seen:
            continue
        seen.add(name.lower())
        out.append({"name": name, "price": m.group(1).replace(",", "")})
        if len(out) >= 40:
            break
    return out


def read_text(pages: list[dict], kind: str) -> dict:
    text = "\n".join(p["text"] for p in pages)
    return {
        "phones": _phones(text),
        "hours": _hours(text),
        "address": _address(text),
        "services": [label for label, pattern in SERVICES if pattern.search(text)],
        "tests": _tests(text) if kind == MapPlace.Kind.LAB else [],
    }


# ---------------- asking for a read ----------------

def _fresh(site: PlaceWebsite) -> bool:
    now = timezone.now()
    if site.status in (S.PENDING, S.RUNNING):
        return now - site.updated_at < STUCK_AFTER  # a crashed job may be retried after 10 minutes
    if site.status == S.DONE and site.read_at:
        return now - site.read_at < timedelta(hours=settings.SCRAPER_FRESH_HOURS)
    return now - site.updated_at < RETRY_AFTER  # failed or blocked: wait an hour


def request_read(user, place: MapPlace) -> PlaceWebsite:
    """Queue one read of the place's website, unless one is running or a copy is fresh. Returns its row."""
    from apps.scraper.tasks import read_place_site_task

    if not place.website:
        raise ValidationError({"detail": "This place has no website on OpenStreetMap."})
    site = PlaceWebsite.objects.filter(place=place).first()
    if site and _fresh(site):
        return site  # nothing new to do: the patient sees the current copy (or the read in progress)
    since = timezone.now() - timedelta(hours=1)
    if PlaceWebsite.objects.filter(requested_by=user, requested_at__gte=since).count() >= READS_PER_HOUR:
        raise Throttled(detail="You've asked for many website reads this hour. Please try again later.")
    now = timezone.now()
    with transaction.atomic():
        if site is None:
            try:
                with transaction.atomic():
                    site = PlaceWebsite.objects.create(place=place, url=place.website, requested_by=user, requested_at=now)
            except IntegrityError:  # another patient pressed at the same moment
                return PlaceWebsite.objects.get(place=place)
        else:
            # A conditional update is the lock: only the request that still sees the old state queues the job.
            claimed = PlaceWebsite.objects.filter(pk=site.pk, status=site.status, updated_at=site.updated_at).update(
                status=S.PENDING, url=place.website, message="", requested_by=user, requested_at=now, updated_at=now)
            site.refresh_from_db()
            if not claimed:
                return site
        transaction.on_commit(lambda pk=site.pk: read_place_site_task.delay(pk))
    return site


# ---------------- the job ----------------

def _end(site: PlaceWebsite, status: str, message: str = "", **fields) -> str:
    PlaceWebsite.objects.filter(pk=site.pk).update(status=status, message=message[:300], updated_at=timezone.now(), **fields)
    return status


def read_place(site_id: int) -> str:
    site = PlaceWebsite.objects.select_related("place").get(pk=site_id)
    if site.status not in (S.PENDING, S.RUNNING):
        return site.status  # already handled (a retried task): do nothing again
    PlaceWebsite.objects.filter(pk=site.pk).update(status=S.RUNNING, updated_at=timezone.now())
    try:
        url = check_public_url(site.url)
    except UnsafeURL as e:
        return _end(site, S.BLOCKED, str(e))
    try:
        pages = browser.fetch_pages(url, max_pages=MAX_PAGES, useful=PLACE_LINK, use_sitemap=False)
    except browser.RobotsBlocked:
        return _end(site, S.BLOCKED, "The website doesn't allow automated reading (robots.txt).")
    except Exception:
        log.exception("Reading %s failed", site.url)
        return _end(site, S.FAILED, "The website didn't load. Please try again later.")
    if not pages:
        return _end(site, S.FAILED, "The website didn't load. Please try again later.")
    data = read_text(pages, site.place.kind)
    return _end(site, S.DONE, "", read_at=timezone.now(), source_url=pages[0]["url"][:300], pages_read=len(pages), **data)


def site_data(site: PlaceWebsite | None) -> dict | None:
    """What patients see: the status, and once read, the details with their source page and time."""
    if site is None:
        return None
    out = {"status": site.status, "status_label": site.get_status_display(), "message": site.message}
    if site.status == S.DONE or site.read_at:
        out.update({"phones": site.phones, "hours": site.hours, "address": site.address, "services": site.services,
                    "tests": site.tests, "source_url": site.source_url, "read_at": site.read_at})
    return out
