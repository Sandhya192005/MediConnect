from django.urls import path
from rest_framework.routers import SimpleRouter

from .customers import CustomersView, CustomerView
from .revenue import PharmacyRevenueView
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
    path("revenue/", PharmacyRevenueView.as_view(), name="pharmacy-revenue"),  # 2026-12-16
    path("my-bills/", MyPharmacyBillsView.as_view(), name="pharmacy-my-bills"),  # patients
    path("customers/", CustomersView.as_view(), name="pharmacy-customers"),  # 2026-12-15
    path("customers/<str:key>/", CustomerView.as_view(), name="pharmacy-customer"),
    path("patients/<str:patient_id>/prescriptions/", PatientPrescriptionsView.as_view(), name="pharmacy-prescriptions"),
    *router.urls,
]
