"""
GET    /api/business-documents/              my business's document list (kind, editable, every type)
POST   /api/business-documents/              multipart {doc_type, file}: upload or replace one
DELETE /api/business-documents/<id>/          remove one (only while editable)
GET    /api/business-documents/<id>/file/     the file: the business's own account or the platform admin
"""

from django.http import FileResponse, Http404
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import is_platform_admin

from .models import BusinessDocument
from .services import business_of, delete_document, documents_data, documents_of, editable, kind_of, missing_required, save_document


def _mine(request):
    owner = business_of(request.user)
    if owner is None:
        raise Http404
    return owner


def list_data(owner) -> dict:
    return {"kind": kind_of(owner), "editable": editable(owner), "missing": missing_required(owner),
            "documents": documents_data(owner)}


class BusinessDocumentsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(list_data(_mine(request)))

    def post(self, request):
        owner = _mine(request)
        save_document(owner, request.user, str(request.data.get("doc_type", "")), request.FILES.get("file"))
        return Response(list_data(owner), status=201)


class BusinessDocumentView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, pk):
        owner = _mine(request)
        doc = documents_of(owner).filter(pk=pk).first()
        if doc is None:
            raise Http404
        delete_document(owner, doc)
        return Response(list_data(owner))


class BusinessDocumentFileView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, pk):
        doc = BusinessDocument.objects.filter(pk=pk).first()
        if doc is None:
            raise Http404
        if not is_platform_admin(request.user):
            owner = business_of(request.user)
            if owner is None or not documents_of(owner).filter(pk=pk).exists():
                raise Http404  # another business's document: as if it didn't exist
        response = FileResponse(doc.file.open("rb"), as_attachment=True, filename=doc.original_name,
                                content_type=doc.content_type)
        response["Cache-Control"] = "private, no-store"
        return response
