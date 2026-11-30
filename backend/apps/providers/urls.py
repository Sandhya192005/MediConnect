from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import ProviderConnectionView, ProviderOverviewView, ProviderProfileView, ProviderStaffViewSet

router = SimpleRouter()
router.register("staff", ProviderStaffViewSet, basename="provider-staff")

urlpatterns = [
    path("overview/", ProviderOverviewView.as_view(), name="provider-overview"),
    path("profile/", ProviderProfileView.as_view(), name="provider-profile"),
    path("connection/", ProviderConnectionView.as_view(), name="provider-connection"),
    *router.urls,
]
