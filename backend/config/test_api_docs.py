"""Swagger / OpenAPI docs (drf-spectacular): /api/schema/, /api/docs/, /api/redoc/."""

import pytest
from django.contrib.auth import get_user_model
from drf_spectacular.generators import SchemaGenerator
from drf_spectacular.validation import validate_schema
from rest_framework.test import APIClient

User = get_user_model()
DOCS = ["/api/schema/", "/api/docs/", "/api/redoc/"]


def test_the_schema_builds_and_is_valid_openapi():
    schema = SchemaGenerator().get_schema(request=None, public=True)
    validate_schema(schema)  # raises if it isn't valid OpenAPI 3
    paths = schema["paths"]
    assert len(paths) > 150
    # Login is described with its real fields, and the JWT "Authorize" button exists.
    login = schema["components"]["schemas"]["TokenWithRoleRequest"]["properties"]
    assert {"email", "password", "role"} <= set(login)
    assert "jwtAuth" in schema["components"]["securitySchemes"]
    # Every POST/PUT/PATCH has a body to type into (plain views fall back to any JSON, uploads get a file picker).
    no_body = [(p, m) for p, ops in paths.items() for m, op in ops.items()
               if m in ("post", "put", "patch") and "requestBody" not in op]
    assert no_body == []
    assert "multipart/form-data" in paths["/api/auth/me/photo/"]["post"]["requestBody"]["content"]
    # Removed on purpose (2026-12-17): nothing for the platform admin to confirm.
    assert "/api/appointment-requests/{id}/confirm/" not in paths


@pytest.mark.django_db
def test_docs_are_open_during_development(settings):
    settings.DEBUG = True
    for url in DOCS:
        assert APIClient().get(url).status_code == 200, url


@pytest.mark.django_db
def test_docs_are_staff_only_otherwise(settings):
    settings.DEBUG = False
    patient = User.objects.create_user("p@example.com", "pw", role="patient")
    staff = User.objects.create_superuser("boss@example.com", "pw")
    for url in DOCS:
        assert APIClient().get(url).status_code in (401, 403), url  # logged out: refused
        c = APIClient()
        c.force_authenticate(patient)
        assert c.get(url).status_code == 403, url
        c.force_authenticate(staff)
        assert c.get(url).status_code == 200, url
