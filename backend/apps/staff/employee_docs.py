"""
Employees' ID proofs and certificate copies (owner request 2026-12-22): Aadhaar, PAN, degree certificates.

Every business that adds employees gets them: a hospital for its doctors, nurses and other staff
(/api/hospital-admin/staff/<id>/documents/), a lab or pharmacy for its employees (/api/provider/staff/<id>/documents/).
Both viewsets mix in EmployeeDocumentsMixin, so the employee comes from the viewset's own get_object(): another
business's employee is a 404, the same as for the employee's other details.

  GET     …/staff/<id>/documents/                       the employee's documents
  POST    …/staff/<id>/documents/ {doc_type, label?, file}  multipart; PDF, JPG or PNG (checked like records)
  DELETE  …/staff/<id>/documents/<doc_id>/
  GET     …/staff/<id>/documents/<doc_id>/file/         the file (private, never cached)
"""

from django.db import transaction
from django.db.models.signals import post_delete
from django.dispatch import receiver
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from apps.records.services import check_upload

from .models import EmployeeDocument

MAX_PER_EMPLOYEE = 20
T = EmployeeDocument.Type


def document_data(d: EmployeeDocument) -> dict:
    return {"id": d.id, "doc_type": d.doc_type, "doc_type_label": d.get_doc_type_display(), "label": d.label,
            "name": d.label if d.doc_type == T.OTHER else (f"{d.get_doc_type_display()} · {d.label}" if d.label else d.get_doc_type_display()),
            "original_name": d.original_name, "content_type": d.content_type, "size": d.size, "uploaded_at": d.uploaded_at}


class EmployeeDocumentsMixin:
    """Adds documents/ to an employee viewset; `owner_field` says which kind of employee it is."""

    owner_field = "staff_member"  # or "provider_staff"

    def _docs(self, employee):
        return EmployeeDocument.objects.filter(**{self.owner_field: employee})

    @action(detail=True, methods=["get", "post"], url_path="documents",
            parser_classes=[MultiPartParser, FormParser, JSONParser])
    def documents(self, request, pk=None):
        employee = self.get_object()
        if request.method == "GET":
            return Response([document_data(d) for d in self._docs(employee)])
        doc_type = str(request.data.get("doc_type") or "")
        if doc_type not in T.values:
            raise ValidationError({"doc_type": "Choose Aadhaar card, PAN card, Degree certificate or Other."})
        label = " ".join(str(request.data.get("label") or "").split())[:100]
        if doc_type == T.OTHER and not label:
            raise ValidationError({"label": "Write what this document is."})
        file = request.data.get("file")
        if not file:
            raise ValidationError({"file": "Choose a file (PDF, JPG or PNG)."})
        try:
            content_type = check_upload(file)
        except Exception as e:  # check_upload raises Django's ValidationError with a plain message
            raise ValidationError({"file": getattr(e, "messages", [str(e)])[0]})
        with transaction.atomic():
            # Lock the employee row so two uploads at once can't pass the limit together.
            type(employee).objects.select_for_update().filter(pk=employee.pk).first()
            if self._docs(employee).count() >= MAX_PER_EMPLOYEE:
                raise ValidationError({"file": f"At most {MAX_PER_EMPLOYEE} documents per employee: remove one first."})
            doc = EmployeeDocument.objects.create(**{self.owner_field: employee}, doc_type=doc_type, label=label,
                                                  file=file, original_name=file.name[:255], content_type=content_type,
                                                  size=file.size, uploaded_by=request.user)
        return Response(document_data(doc), status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"documents/(?P<doc_id>\d+)")
    def delete_document(self, request, pk=None, doc_id=None):
        get_object_or_404(self._docs(self.get_object()), pk=doc_id).delete()  # the file goes on commit (below)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["get"], url_path=r"documents/(?P<doc_id>\d+)/file")
    def document_file(self, request, pk=None, doc_id=None):
        doc = get_object_or_404(self._docs(self.get_object()), pk=doc_id)
        response = FileResponse(doc.file.open("rb"), as_attachment=True, filename=doc.original_name,
                                content_type=doc.content_type)
        response["Cache-Control"] = "private, no-store"
        return response


@receiver(post_delete, sender=EmployeeDocument)
def delete_employee_document_file(sender, instance, **kwargs):
    """Deleting a document (or the employee, or the business) removes its file, once the delete is committed."""
    if instance.file:
        storage, name = instance.file.storage, instance.file.name
        transaction.on_commit(lambda: storage.delete(name))
