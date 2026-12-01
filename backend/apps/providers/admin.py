from django.contrib import admin

from .models import Provider, ProviderAccount, ProviderConnectionRequest, ProviderStaff


@admin.register(Provider)
class ProviderAdmin(admin.ModelAdmin):
    list_display = ["name", "kind", "city", "is_approved", "approved_at", "created_at"]
    list_filter = ["kind", "is_approved"]
    search_fields = ["name", "city", "email"]
    readonly_fields = ["approved_at", "created_at", "updated_at"]


@admin.register(ProviderAccount)
class ProviderAccountAdmin(admin.ModelAdmin):
    list_display = ["user", "provider", "created_at"]
    search_fields = ["user__email", "provider__name"]


@admin.register(ProviderConnectionRequest)
class ProviderConnectionRequestAdmin(admin.ModelAdmin):
    """Read-mostly: approve or decline on the platform admin's Connection requests page, which also notifies."""

    list_display = ["provider", "status", "requested_by", "created_at", "decided_at"]
    list_filter = ["status", "provider__kind"]
    readonly_fields = ["provider", "requested_by", "decided_by", "decided_at", "created_at"]


@admin.register(ProviderStaff)
class ProviderStaffAdmin(admin.ModelAdmin):
    list_display = ["full_name", "kind", "provider", "join_date", "left_on"]
    list_filter = ["kind", "provider__kind"]
    search_fields = ["full_name", "provider__name"]
