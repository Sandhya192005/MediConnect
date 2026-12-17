"""
Rules for a business's connection documents (owner decisions 2026-12-04):
- the business uploads them before it sends its connection request; a required one missing = it can't send;
- while the request waits, or once connected, they're locked (the admin approves exactly what is stored);
- the admin may "Ask for changes": the business replaces documents and sends the same request again;
- the admin can't approve while a required one is missing;
- only the business's own account and the platform admin may open them. Businesses already connected without
  documents stay connected.
"""

from django.db import transaction
from rest_framework.exceptions import ValidationError

from apps.records.services import check_upload

from .models import DOC_TYPES, BusinessDocument


def business_of(user):
    """The hospital, lab or pharmacy this account runs, or the doctor's own profile (2026-12-17); else None."""
    from apps.accounts.permissions import account_provider, admin_hospital

    if user.is_authenticated and user.role == "doctor":
        from apps.doctors.models import DoctorProfile

        return DoctorProfile.objects.get_or_create(user=user)[0]
    return admin_hospital(user) or account_provider(user)


def kind_of(owner) -> str:
    from apps.doctors.models import DoctorProfile
    from apps.hospitals.models import Hospital

    if isinstance(owner, DoctorProfile):
        return "doctor"
    return "hospital" if isinstance(owner, Hospital) else owner.kind


def owner_filter(owner) -> dict:
    kind = kind_of(owner)
    return {"hospital": owner} if kind == "hospital" else {"doctor": owner} if kind == "doctor" else {"provider": owner}


def documents_of(owner):
    return BusinessDocument.objects.filter(**owner_filter(owner))


def missing_required(owner) -> list[str]:
    have = set(documents_of(owner).values_list("doc_type", flat=True))
    return [label for key, label, required in DOC_TYPES[kind_of(owner)] if required and key not in have]


def editable(owner) -> bool:
    """Open for changes only before sending, or when MediConnect asked for changes (or after a decline)."""
    return not owner.is_approved and not owner.connection_requests.filter(status="pending").exists()


def documents_data(owner) -> list[dict]:
    """Every document type for this kind of business, with the uploaded file if there is one."""
    have = {d.doc_type: d for d in documents_of(owner)}
    rows = []
    for key, label, required in DOC_TYPES[kind_of(owner)]:
        d = have.get(key)
        rows.append({"type": key, "label": label, "required": required,
                     "document": {"id": d.id, "original_name": d.original_name, "size": d.size,
                                  "content_type": d.content_type, "uploaded_at": d.uploaded_at} if d else None})
    return rows


def save_document(owner, user, doc_type: str, file) -> BusinessDocument:
    if not editable(owner):
        raise ValidationError({"detail": "Your documents are locked while MediConnect checks your request, and once you're connected."})
    if doc_type not in {k for k, _, _ in DOC_TYPES[kind_of(owner)]}:
        raise ValidationError({"doc_type": "Choose one of the listed documents."})
    if file is None:
        raise ValidationError({"file": "Choose a file."})
    try:
        content_type = check_upload(file)
    except Exception as e:  # check_upload raises Django's ValidationError with a plain message
        raise ValidationError({"file": getattr(e, "messages", [str(e)])[0]})
    with transaction.atomic():
        old = documents_of(owner).select_for_update().filter(doc_type=doc_type).first()
        if old:
            old.delete()  # its file goes on commit (signals.py)
        return BusinessDocument.objects.create(**owner_filter(owner), doc_type=doc_type, file=file,
                                               original_name=file.name[:255], content_type=content_type,
                                               size=file.size, uploaded_by=user)


def delete_document(owner, doc: BusinessDocument):
    if not editable(owner):
        raise ValidationError({"detail": "Your documents are locked while MediConnect checks your request, and once you're connected."})
    doc.delete()


def require_documents(owner):
    """Before sending (or approving) a request: every required document is there."""
    if missing := missing_required(owner):
        raise ValidationError({"documents": f"Upload these documents first: {', '.join(missing)}."})
