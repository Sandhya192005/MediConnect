from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import BatchViewSet, FindView, MedicineViewSet, PharmacyDashboardView, RackViewSet

router = SimpleRouter()
router.register("racks", RackViewSet, basename="pharmacy-rack")
router.register("medicines", MedicineViewSet, basename="pharmacy-medicine")
router.register("batches", BatchViewSet, basename="pharmacy-batch")

urlpatterns = [
    path("find/", FindView.as_view(), name="pharmacy-find"),
    path("dashboard/", PharmacyDashboardView.as_view(), name="pharmacy-dashboard"),
    *router.urls,
]
