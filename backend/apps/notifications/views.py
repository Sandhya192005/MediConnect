from datetime import timedelta

from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.generics import get_object_or_404
from rest_framework.response import Response

from .models import Notification
from .serializers import NotificationSerializer


RECENT_DAYS = 7  # "Recent" = the last 7 days; "Past" = older (Notifications page, owner request 2026-12-17)


@api_view(["GET"])
def notification_list(request):
    """
    Your notifications, newest first, plus the unread count. With no filters: the latest 30 (the bell).
    The Notifications page adds filters (all optional, combined):
      ?when=recent (last 7 days) | past (older than that)
      ?date=YYYY-MM-DD (that day, India time)
      ?q=words (search, 2026-12-22): every word must be in the title or the message, any order and case
      ?limit=30 (1–100) &offset=0 ("Load more"); `total` = how many match.
    """
    mine = Notification.objects.filter(user=request.user)
    qs = mine
    when = request.query_params.get("when", "")
    if when not in ("", "recent", "past"):
        raise ValidationError({"when": "Use recent or past."})
    if when:
        since = timezone.now() - timedelta(days=RECENT_DAYS)
        qs = qs.filter(created_at__gte=since) if when == "recent" else qs.filter(created_at__lt=since)
    if raw := request.query_params.get("date", ""):
        try:
            day = parse_date(raw) if len(raw) == 10 else None
        except ValueError:  # well-formed but not a real day, e.g. 2026-02-30
            day = None
        if day is None:
            raise ValidationError({"date": "Use a date like 2026-12-17."})
        qs = qs.filter(created_at__date=day)  # in TIME_ZONE (Asia/Kolkata)
    for word in request.query_params.get("q", "").split()[:10]:  # at most 10 words
        word = word[:100]
        qs = qs.filter(Q(title__icontains=word) | Q(message__icontains=word))
    limit = _int_param(request, "limit", 30, 1, 100)
    offset = _int_param(request, "offset", 0, 0, 10**6)
    return Response({
        "unread": mine.filter(is_read=False).count(),
        "total": qs.count(),
        "results": NotificationSerializer(qs[offset:offset + limit], many=True).data,
    })


def _int_param(request, name, default, low, high):
    raw = request.query_params.get(name)
    if raw in (None, ""):
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ValidationError({name: "Use a whole number."})
    return min(max(value, low), high)


@api_view(["POST"])
def mark_read(request, pk):
    n = get_object_or_404(Notification, pk=pk, user=request.user)
    n.is_read = True
    n.save(update_fields=["is_read"])
    return Response({"unread": Notification.objects.filter(user=request.user, is_read=False).count()})


def _unread(user) -> int:
    return Notification.objects.filter(user=user, is_read=False).count()


@api_view(["DELETE"])
def delete_one(request, pk):
    """DELETE /api/notifications/<id>/ — remove one of your own notifications."""
    get_object_or_404(Notification, pk=pk, user=request.user).delete()
    return Response({"unread": _unread(request.user)})


@api_view(["POST"])
def clear_all(request):
    """POST /api/notifications/clear/ — remove all of your notifications (never anyone else's)."""
    deleted, _ = Notification.objects.filter(user=request.user).delete()
    return Response({"unread": 0, "deleted": deleted})


@api_view(["POST"])
def mark_all_read(request):
    Notification.objects.filter(user=request.user, is_read=False).update(is_read=True)
    return Response({"unread": 0})
