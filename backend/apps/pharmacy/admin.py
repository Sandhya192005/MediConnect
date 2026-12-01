from django.contrib import admin

from .models import Medicine, Rack, StockBatch


@admin.register(Rack)
class RackAdmin(admin.ModelAdmin):
    list_display = ["name", "pharmacy", "rows", "columns"]
    search_fields = ["name", "pharmacy__name"]


class BatchInline(admin.TabularInline):
    model = StockBatch
    extra = 0


@admin.register(Medicine)
class MedicineAdmin(admin.ModelAdmin):
    list_display = ["brand_name", "strength", "form", "pharmacy", "sale_price", "is_active"]
    list_filter = ["form", "prescription_required", "is_active"]
    search_fields = ["brand_name", "generic_name", "pharmacy__name"]
    inlines = [BatchInline]
