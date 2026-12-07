"""Test helper: give a business the documents its connection request needs (tiny made-up PDFs)."""

from django.core.files.base import ContentFile

from .models import DOC_TYPES, BusinessDocument
from .services import kind_of, owner_filter

PDF = b"%PDF-1.4\n% made-up test document\n%%EOF\n"


def give_documents(owner, optional=False):
    for key, label, required in DOC_TYPES[kind_of(owner)]:
        if required or optional:
            BusinessDocument.objects.create(**owner_filter(owner), doc_type=key, file=ContentFile(PDF, name=f"{key}.pdf"),
                                            original_name=f"{key}.pdf", content_type="application/pdf", size=len(PDF))
