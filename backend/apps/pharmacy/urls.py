from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import (
    BatchViewSet,
    FindView,
    MedicineViewSet,
    MyPharmacyBillsView,
    PatientPrescriptionsView,
    PharmacyDashboardView,
    RackViewSet,
    SaleViewSet,
)

router = SimpleRouter()
router.register("racks", RackViewSet, basename="pharmacy-rack")
router.register("medicines", MedicineViewSet, basename="pharmacy-medicine")
router.register("batches", BatchViewSet, basename="pharmacy-batch")
router.register("sales", SaleViewSet, basename="pharmacy-sale")  # Step 7

urlpatterns = [
    path("find/", FindView.as_view(), name="pharmacy-find"),
    path("dashboard/", PharmacyDashboardView.as_view(), name="pharmacy-dashboard"),
    path("my-bills/", MyPharmacyBillsView.as_view(), name="pharmacy-my-bills"),  # patients
    path("patients/<str:patient_id>/prescriptions/", PatientPrescriptionsView.as_view(), name="pharmacy-prescriptions"),
    *router.urls,
]
