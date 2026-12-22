"""
A doctor's written prescription, turned into a PDF (owner request 2026-12-22).

Doctors don't always have a PDF or a photo of a prescription, so they can type it instead: one row per medicine
(name, dose, morning / afternoon / night, before or after food, days, instructions), plus advice and a note.
`build_pdf` turns that into a printed-style A4 PDF with reportlab; the view then saves it exactly like an
uploaded prescription (a record of type "prescription"), so the patient, the patient's records and pharmacies
see it with nothing new.
"""

import io
import json
from xml.sax.saxutils import escape

from django.utils import timezone
from rest_framework.exceptions import ValidationError

MAX_ITEMS = 20
FOOD = {"": "", "before": "Before food", "after": "After food"}
TIMES = ("morning", "afternoon", "night")


def _text(value, limit: int, field: str, row: int) -> str:
    text = " ".join(str(value or "").split())
    if len(text) > limit:
        raise ValidationError({"items": f"Medicine {row}: {field} is too long (at most {limit} characters)."})
    return text


def parse_items(raw) -> list[dict]:
    """The medicine rows from the request (a list, or a JSON string from a form), checked and cleaned."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except ValueError:
            raise ValidationError({"items": "The medicines couldn't be read."})
    if not isinstance(raw, list):
        raise ValidationError({"items": "The medicines couldn't be read."})
    items = []
    for n, item in enumerate(raw, start=1):
        if not isinstance(item, dict):
            raise ValidationError({"items": "The medicines couldn't be read."})
        medicine = _text(item.get("medicine"), 120, "the medicine name", n)
        if not medicine:
            if any(str(item.get(k) or "").strip() for k in ("dose", "days", "instructions")):
                raise ValidationError({"items": f"Medicine {n}: write the medicine's name."})
            continue  # an empty row the doctor didn't fill in
        days = item.get("days")
        if days in (None, ""):
            days = None
        else:
            try:
                days = int(days)
            except (TypeError, ValueError):
                raise ValidationError({"items": f"Medicine {n}: days must be a number."})
            if not 1 <= days <= 365:
                raise ValidationError({"items": f"Medicine {n}: days must be between 1 and 365."})
        food = str(item.get("food") or "")
        if food not in FOOD:
            raise ValidationError({"items": f"Medicine {n}: food must be before or after."})
        items.append({
            "medicine": medicine,
            "dose": _text(item.get("dose"), 60, "the dose", n),
            **{t: item.get(t) in (True, "true", "1", 1) for t in TIMES},
            "food": food,
            "days": days,
            "instructions": _text(item.get("instructions"), 200, "the instructions", n),
        })
    if not items:
        raise ValidationError({"items": "Add at least one medicine."})
    if len(items) > MAX_ITEMS:
        raise ValidationError({"items": f"At most {MAX_ITEMS} medicines in one prescription."})
    return items


def timing(item: dict) -> str:
    """Morning-afternoon-night as doctors write it: 1-0-1."""
    return "-".join("1" if item[t] else "0" for t in TIMES)


def build_pdf(*, doctor, patient, items: list[dict], advice: str = "", note: str = "", clinic: str | None = None) -> bytes:
    """clinic = written at the doctor's own clinic (its name is printed instead of the hospital)."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    navy, blue, grey = colors.HexColor("#00295c"), colors.HexColor("#1f4f9e"), colors.HexColor("#64748b")
    base = getSampleStyleSheet()["Normal"]
    style = lambda name, **kw: ParagraphStyle(name, parent=base, **{"fontName": "Helvetica", "fontSize": 10, "leading": 13, **kw})  # noqa: E731
    p = lambda text, st: Paragraph(escape(text).replace("\n", "<br/>"), st)  # noqa: E731
    body, small, cell = style("body"), style("small", textColor=grey, fontSize=8.5, leading=11), style("cell", fontSize=9.5, leading=12)
    head = style("head", fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=navy)
    label = style("label", fontName="Helvetica-Bold", textColor=navy)

    profile = getattr(doctor, "doctor_profile", None)
    hospital = profile.hospital if profile else None
    patient_profile = getattr(patient, "patient_profile", None)
    today = timezone.localdate()

    story = [p(f"Dr. {doctor.get_full_name() or doctor.email}", head)]
    about = " · ".join(x for x in (profile and profile.qualification, profile and profile.specialization) if x)
    if about:
        story.append(p(about, body))
    if clinic:
        story.append(p(clinic, body))
    elif hospital:
        story.append(p(", ".join(x for x in (hospital.name, hospital.city) if x), body))
    story.append(Spacer(1, 4 * mm))

    age = patient_profile.age if patient_profile else None
    gender = patient_profile.get_gender_display() if patient_profile and patient_profile.gender else ""
    facts = [["Patient", patient.get_full_name() or "Patient", "Date", today.strftime("%d %b %Y")],
             ["Patient ID", patient_profile.patient_id if patient_profile else "", "Age / gender",
              " / ".join(x for x in (f"{age} years" if age is not None else "", gender) if x) or "-"]]
    info = Table([[p(a, label), p(b, body), p(c, label), p(d, body)] for a, b, c, d in facts],
                 colWidths=[24 * mm, 66 * mm, 28 * mm, 52 * mm])
    info.setStyle(TableStyle([("LINEABOVE", (0, 0), (-1, 0), 1, navy), ("LINEBELOW", (0, -1), (-1, -1), 1, navy),
                              ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
    story += [info, Spacer(1, 5 * mm), p("Rx", style("rx", fontName="Helvetica-Bold", fontSize=18, leading=22, textColor=blue)),
              Spacer(1, 2 * mm)]

    rows = [[p(h, style("th", fontName="Helvetica-Bold", fontSize=9, leading=11, textColor=colors.white))
             for h in ("#", "Medicine", "Dose", "When", "Food", "Days")]]
    for n, item in enumerate(items, start=1):
        name = escape(item["medicine"])
        if item["instructions"]:
            name += f'<br/><font size="8.5" color="#64748b">{escape(item["instructions"])}</font>'
        rows.append([p(str(n), cell), Paragraph(name, cell), p(item["dose"] or "-", cell), p(timing(item), cell),
                     p(FOOD[item["food"]] or "-", cell), p(str(item["days"]) if item["days"] else "-", cell)])
    table = Table(rows, colWidths=[8 * mm, 62 * mm, 25 * mm, 30 * mm, 25 * mm, 20 * mm], repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), navy),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f3f6fb")]),
        ("LINEBELOW", (0, 1), (-1, -1), 0.5, colors.HexColor("#dbe3ef")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    story += [table, Spacer(1, 3 * mm), p("When: morning-afternoon-night, 1 = take, 0 = skip (1-0-1 = morning and night).", small)]

    for title, text in (("Advice", advice), ("Note", note)):
        if text:
            story += [Spacer(1, 5 * mm), p(title, label), p(text, body)]
    story += [Spacer(1, 12 * mm),
              p(f"Written by Dr. {doctor.get_full_name() or doctor.email} on MediConnect, {today.strftime('%d %b %Y')}. "
                "Typed by the doctor; no handwritten signature.", small)]

    out = io.BytesIO()
    SimpleDocTemplate(out, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=18 * mm, bottomMargin=18 * mm,
                      title="Prescription", author=f"Dr. {doctor.get_full_name()}").build(story)
    return out.getvalue()
