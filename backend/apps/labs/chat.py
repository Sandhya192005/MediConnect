"""
Chat between a patient and a lab about one lab order (owner request 2026-12-23).

  GET  /api/labs/orders/<id>/messages/   the patient: their own order only
  POST /api/labs/orders/<id>/messages/   {"body": "..."}
  GET  /api/lab/orders/<id>/messages/    the lab: its own orders only
  POST /api/lab/orders/<id>/messages/
  DELETE /api/labs/orders/<id>/messages/  or  /api/lab/orders/<id>/messages/   "Delete chat": for the asker only
  GET  /api/labs/chat-unread/  and  /api/lab/chat-unread/   {order_id: unread count} for the asker

Opening the chat (GET) marks the other side's messages read. A cancelled order's chat stays readable but takes no
new messages. Each new message notifies the other side in the app, once until they read it (no flood).
"""
from django.db.models import Count
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsLab, IsPatient

from .models import LabOrder, LabOrderMessage
from .services import lab_accounts, test_names


class MessageSerializer(serializers.ModelSerializer):
    sender_name = serializers.SerializerMethodField()

    class Meta:
        model = LabOrderMessage
        fields = ["id", "from_lab", "sender_name", "body", "created_at", "read_at"]

    def get_sender_name(self, m):
        return m.order.lab.name if m.from_lab else m.order.patient.get_full_name() or "Patient"


def _hidden(from_lab: bool) -> str:
    return "hidden_for_lab" if from_lab else "hidden_for_patient"


def _thread(order, from_lab: bool):
    # Opening the chat reads what the other side wrote.
    visible = order.messages.filter(**{_hidden(from_lab): False})
    visible.filter(from_lab=not from_lab, read_at__isnull=True).update(read_at=timezone.now())
    msgs = visible.select_related("order__lab", "order__patient")
    return {"order": order.id, "can_write": order.status != LabOrder.Status.CANCELLED,
            "messages": MessageSerializer(msgs, many=True).data}


def _post(request, order, from_lab: bool):
    body = str(request.data.get("body", "")).strip()
    if not body:
        raise ValidationError({"body": "Type a message."})
    if len(body) > 1000:
        raise ValidationError({"body": "Keep it under 1000 characters."})
    if order.status == LabOrder.Status.CANCELLED:
        raise ValidationError({"detail": "This order was cancelled, so its chat is closed. Call the lab instead."})
    m = LabOrderMessage.objects.create(order=order, sender=request.user, from_lab=from_lab, body=body)
    _notify_other_side(order, from_lab, body)
    return Response(MessageSerializer(m).data, status=201)


def _delete(order, from_lab: bool):
    """Delete chat: hide every message so far for this side; the other side keeps its copy (owner request 2026-12-23)."""
    order.messages.filter(**{_hidden(from_lab): False}).update(**{_hidden(from_lab): True})
    order.messages.filter(hidden_for_patient=True, hidden_for_lab=True).delete()  # nobody sees these any more
    return Response(status=204)


def _notify_other_side(order, from_lab: bool, body: str):
    from apps.notifications.models import Notification

    from .services import _notify

    tests = test_names(order)
    if from_lab:
        users, title, link = [order.patient], f"Message from {order.lab.name}", f"/patient/lab-tests#lab-order-{order.id}"
    else:
        name = order.patient.get_full_name() or "A patient"
        users, title, link = lab_accounts(order.lab), f"Message from {name}", f"/lab/orders#lab-order-{order.id}"
    # One unread notification per chat is enough: don't add another while the last one is still unread.
    users = [u for u in users if not Notification.objects.filter(user=u, kind="lab_chat", link=link, is_read=False).exists()]
    _notify(users, "lab_chat", title[:120], f"About {tests}: {body}", link)


class _Unread(APIView):
    from_lab = False

    def orders(self, request):
        raise NotImplementedError

    def get(self, request):
        rows = (LabOrderMessage.objects.filter(order__in=self.orders(request), from_lab=not self.from_lab, read_at__isnull=True,
                                               **{_hidden(self.from_lab): False})
                .values("order").annotate(n=Count("id")))
        return Response({str(r["order"]): r["n"] for r in rows})


class PatientOrderChatView(APIView):
    permission_classes = [IsPatient]

    def order(self, request, pk):
        return get_object_or_404(LabOrder.objects.select_related("lab", "patient"), pk=pk, patient=request.user)

    def get(self, request, pk):
        return Response(_thread(self.order(request, pk), from_lab=False))

    def post(self, request, pk):
        return _post(request, self.order(request, pk), from_lab=False)

    def delete(self, request, pk):
        return _delete(self.order(request, pk), from_lab=False)


class LabOrderChatView(APIView):
    permission_classes = [IsLab]

    def order(self, request, pk):
        return get_object_or_404(LabOrder.objects.select_related("lab", "patient"), pk=pk, lab=request.provider)

    def get(self, request, pk):
        return Response(_thread(self.order(request, pk), from_lab=True))

    def post(self, request, pk):
        return _post(request, self.order(request, pk), from_lab=True)

    def delete(self, request, pk):
        return _delete(self.order(request, pk), from_lab=True)


class PatientChatUnreadView(_Unread):
    permission_classes = [IsPatient]

    def orders(self, request):
        return LabOrder.objects.filter(patient=request.user)


class LabChatUnreadView(_Unread):
    permission_classes = [IsLab]
    from_lab = True

    def orders(self, request):
        return LabOrder.objects.filter(lab=request.provider)
