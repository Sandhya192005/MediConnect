from django.contrib import admin

from .models import LabOrder, LabTest, LabTestParameter


class ParameterInline(admin.TabularInline):
    model = LabTestParameter
    extra = 0


@admin.register(LabTest)
class LabTestAdmin(admin.ModelAdmin):
    list_display = ["name", "lab", "price", "sample_type", "is_active"]
    list_filter = ["sample_type", "is_active"]
    search_fields = ["name", "lab__name"]
    inlines = [ParameterInline]


@admin.register(LabOrder)
class LabOrderAdmin(admin.ModelAdmin):
    """Read-only: orders move only through the lab's pages, which notify the patient."""

    list_display = ["id", "lab", "patient", "source", "status", "sample_id", "created_at"]
    list_filter = ["status", "source"]
    search_fields = ["sample_id", "lab__name", "patient__email"]

    def has_change_permission(self, request, obj=None):
        return False

    def has_add_permission(self, request):
        return False
