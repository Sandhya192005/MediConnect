"""
Walk-in reports (owner request 2026-12-14): a patient walks into the lab, the lab does the test and, in one step,
uploads the report by patient ID and makes the bill.

  POST /api/lab/walk-in-reports/  (multipart)
       patient_id, tests (JSON: [{"name", "price", "test"?}]), file, record_type? (lab_report | scan | xray | other),
       title?, hospital? (a connected hospital the patient's prescription names), method? ("" = not paid yet),
       discount?, notes?, phone?, address? (the lab keeps them on its Patients list, 2026-12-15)

Behind the scenes it is an ordinary lab order that is already finished (status "report ready"), so everything
else keeps working with it: the report is in the patient's My Medical Records and the lab's Patient Reports, the
patient's My Lab Orders timeline shows Completed, the bill is in the patient's My Payments, and a connected hospital
named on the prescription sees it in its report and its profit share.
"""

import json
from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsLab
from apps.billing.services import money
from apps.providers.models import Provider
from apps.providers.records import LAB_RECORD_TYPES
from apps.records.models import MedicalRecord, RecordAccess
from apps.records.services import log_access
from apps.staff.patients import _clean_phone

from . import billing, services
from .billing import METHODS
from .models import LabBill, LabOrder, LabOrderItem, LabTest

MAX_TESTS = services.MAX_TESTS


def _tests(lab: Provider, raw) -> list[dict]:
    """The test lines: a name and a price each; `test` links a test from the lab's own list (optional)."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except ValueError:
            raise ValidationError({"tests": "Add the tests with their prices."})
    if not isinstance(raw, list) or not raw:
        raise ValidationError({"tests": "Add at least one test with its price."})
    if len(raw) > MAX_TESTS:
        raise ValidationError({"tests": f"At most {MAX_TESTS} tests in one visit."})
    own = {t.id: t for t in LabTest.objects.filter(lab=lab)}
    rows = []
    for row in raw:
        if not isinstance(row, dict):
            raise ValidationError({"tests": "Add the tests with their prices."})
        name = " ".join(str(row.get("name") or "").split())[:120]
        if not name:
            raise ValidationError({"tests": "Every test needs a name."})
        price = money(row.get("price", 0), "tests")
        test_id = row.get("test")
        test = own.get(int(test_id)) if str(test_id or "").isdigit() else None
        rows.append({"name": name, "price": price, "test": test})
    return rows


def walk_in_report(lab: Provider, *, request, patient, data) -> tuple[LabOrder, LabBill]:
    from apps.records.serializers import MedicalRecordSerializer

    rows = _tests(lab, data.get("tests"))
    record_type = data.get("record_type") or MedicalRecord.Type.LAB_REPORT
    if record_type not in LAB_RECORD_TYPES:
        raise ValidationError({"record_type": "A lab can upload lab reports, scans, X-rays or other reports."})
    if not data.get("file"):
        raise ValidationError({"file": "Upload the report (PDF, JPG or PNG)."})
    method = str(data.get("method") or "")
    if method and method not in METHODS.values:
        raise ValidationError({"method": "Choose how it was paid, or 'Not paid yet'."})
    subtotal = sum((r["price"] for r in rows), Decimal("0"))
    if money(data.get("discount") or 0, "discount") > subtotal:
        raise ValidationError({"discount": "The discount can't be more than the bill."})
    hospital = services.connected_hospital(lab, data.get("hospital"))
    try:
        phone = _clean_phone(str(data.get("phone") or ""))
    except serializers.ValidationError as e:
        raise ValidationError({"phone": e.detail})
    names = ", ".join(r["name"] for r in rows)
    title = (str(data.get("title") or "").strip() or f"{names} report")[:150]

    with transaction.atomic():
        now = timezone.now()
        order = LabOrder.objects.create(
            lab=lab, patient=patient, source=LabOrder.Source.LAB, ordered_by=request.user, referred_by_hospital=hospital,
            notes=" ".join(str(data.get("notes") or "").split())[:500], status=LabOrder.Status.REPORT_READY,
            sample_collected_at=now, processing_at=now, report_ready_at=now)
        LabOrderItem.objects.bulk_create([LabOrderItem(order=order, test=r["test"], name=r["name"], price=r["price"])
                                          for r in rows])
        s = MedicalRecordSerializer(
            data={"title": title, "record_type": record_type, "record_date": timezone.localdate().isoformat(),
                  "notes": str(data.get("notes") or "")[:1000], "file": data["file"]},
            context={"request": request, "patient": patient, "provider": lab})
        s.is_valid(raise_exception=True)
        order.report = s.save()
        order.save(update_fields=["report"])
        bill = billing.create(lab, order.id, request.user, {
            "discount": data.get("discount") or 0,
            **({"status": LabBill.Status.COMPLETED, "method": method} if method else {}),
        })

    from .patients import remember

    remember(lab, patient, phone=phone, address=data.get("address", ""), by=request.user)
    services._notify([patient], "lab_report_ready", "Lab report ready",
                     f"{lab.name}: your report for {names} is ready. It's in your medical records.",
                     f"/patient/records#record-{order.report_id}" if order.report_id else "/patient/records")
    # The lab learned who the patient is from their ID: in the patient's access history, as for any lookup.
    log_access(viewer=request.user, patient=patient, hospital=None, action=RecordAccess.Action.VIEW_LIST, place=lab.name)
    return order, bill


class WalkInReportView(APIView):
    permission_classes = [IsLab]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        from .views import BILL_QS, _patient_by_id

        patient = _patient_by_id(request.data.get("patient_id"))
        order, bill = walk_in_report(request.provider, request=request, patient=patient, data=request.data)
        return Response({"order": order.id, "report": order.report_id, "bill": billing.bill_data(BILL_QS.get(pk=bill.pk))},
                        status=status.HTTP_201_CREATED)
