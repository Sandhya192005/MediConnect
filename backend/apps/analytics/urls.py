from django.urls import path
from rest_framework.routers import SimpleRouter

from apps.doctors.connection import ConnectedDoctorViewSet, DoctorConnectionRequestViewSet
from apps.hospitals.connections import ConnectedHospitalViewSet, ConnectionRequestViewSet
from apps.providers.platform import ConnectedProviderViewSet, ProviderConnectionRequestViewSet

from .views import PlatformOverviewView, PlatformReportsView

router = SimpleRouter()
router.register("connection-requests", ConnectionRequestViewSet, basename="connection-request")
router.register("connected-hospitals", ConnectedHospitalViewSet, basename="connected-hospital")
# Labs and pharmacies (2026-11-30)
router.register("provider-requests", ProviderConnectionRequestViewSet, basename="provider-request")
router.register("doctor-requests", DoctorConnectionRequestViewSet, basename="doctor-request")  # 2026-12-17
router.register("connected-doctors", ConnectedDoctorViewSet, basename="connected-doctor")
router.register("connected-providers", ConnectedProviderViewSet, basename="connected-provider")

urlpatterns = [
    path("overview/", PlatformOverviewView.as_view(), name="platform-overview"),
    path("reports/", PlatformReportsView.as_view(), name="platform-reports"),
    *router.urls,
]
