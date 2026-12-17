"""
Swagger / OpenAPI schema for MediConnect (drf-spectacular), used by /api/schema/ and /api/docs/.

drf-spectacular describes each endpoint from its serializer. Many MediConnect endpoints are plain APIViews
(or viewsets that pick a serializer per request) that build their JSON by hand, so there is no serializer to read.
Instead of dropping their body (Swagger would then show no box to type into), this schema falls back to:
  - a request body of any JSON object (plus a file picker for views that accept uploads), and
  - a response of "some JSON object".
So every endpoint can be tried in Swagger; the exact fields for those are in the view's code and the README.
"""

from drf_spectacular.openapi import AutoSchema
from drf_spectacular.types import OpenApiTypes
from rest_framework.generics import GenericAPIView
from rest_framework.views import APIView

ANY_JSON = {"type": "object", "additionalProperties": True, "description": "JSON fields: see this endpoint's view."}
UPLOAD = {
    "type": "object",
    "additionalProperties": True,
    "properties": {"file": {"type": "string", "format": "binary", "description": "The file (PDF, JPG or PNG)"}},
}


def _has_serializer(view) -> bool:
    """True when drf-spectacular can find a serializer the normal way (no guessing, no warning)."""
    if isinstance(view, GenericAPIView):
        own_class = type(view).get_serializer_class is not GenericAPIView.get_serializer_class
        own_get = type(view).get_serializer is not GenericAPIView.get_serializer
        return own_class or own_get or getattr(view, "serializer_class", None) is not None
    if isinstance(view, APIView):
        return any(callable(getattr(view, n, None)) for n in ("get_serializer", "get_serializer_class")) \
            or hasattr(view, "serializer_class")
    return False


class MediConnectSchema(AutoSchema):
    def _get_serializer(self):
        if not _has_serializer(self.view):
            return None  # plain view: the fallbacks below describe it
        try:
            return super()._get_serializer()
        except Exception:  # e.g. get_serializer_class() needs the real request
            return None

    def get_request_serializer(self):
        serializer = super().get_request_serializer()
        if serializer is not None or self.method not in ("POST", "PUT", "PATCH"):
            return serializer
        return {media: (UPLOAD if media.startswith("multipart") else ANY_JSON) for media in self.map_parsers()}

    def get_response_serializers(self):
        serializer = super().get_response_serializers()
        return OpenApiTypes.OBJECT if serializer is None else serializer
