from django.urls import path
from rest_framework.routers import SimpleRouter

from .links import HospitalProviderLinkViewSet, ProviderHospitalLinkViewSet
from .patient_places import CityPlacesView, NamePlacesView, NearbyPlacesView, PlacePageView, ReadWebsiteView
from .records import LabPatientRecordDeleteView, LabPatientRecordsView, LabPatientView, LabReportsView
from .views import (ProviderConnectionLeaveView, ProviderConnectionView, ProviderConnectionWithdrawView,
                    ProviderOverviewView, ProviderProfileView, ProviderStaffViewSet)

router = SimpleRouter()
router.register("staff", ProviderStaffViewSet, basename="provider-staff")
router.register("hospital-links", ProviderHospitalLinkViewSet, basename="provider-hospital-link")  # 2026-12-01

# /api/hospital-admin/provider-links/ — the hospital's side (Connect Pharmacy / Connect Labs, 2026-12-01)
hospital_router = SimpleRouter()
hospital_router.register("", HospitalProviderLinkViewSet, basename="hospital-provider-link")
hospital_urlpatterns = hospital_router.urls

# /api/places/ — every pharmacy and lab on the patient's map (2026-12-04)
places_urlpatterns = [
    path("nearby/", NearbyPlacesView.as_view(), name="places-nearby"),
    path("city/", CityPlacesView.as_view(), name="places-city"),
    path("search/", NamePlacesView.as_view(), name="places-search"),
    path("item/<str:key>/", PlacePageView.as_view(), name="places-item"),
    path("<int:place_id>/read-website/", ReadWebsiteView.as_view(), name="places-read-website"),
]

urlpatterns = [
    path("overview/", ProviderOverviewView.as_view(), name="provider-overview"),
    path("profile/", ProviderProfileView.as_view(), name="provider-profile"),
    path("connection/", ProviderConnectionView.as_view(), name="provider-connection"),
    path("connection/withdraw/", ProviderConnectionWithdrawView.as_view(), name="provider-connection-withdraw"),  # 2026-12-17
    path("connection/leave/", ProviderConnectionLeaveView.as_view(), name="provider-connection-leave"),
    # Lab reports into patients' records (Step 2)
    path("reports/", LabReportsView.as_view(), name="lab-reports"),
    path("patients/<str:patient_id>/", LabPatientView.as_view(), name="lab-patient"),
    path("patients/<str:patient_id>/records/", LabPatientRecordsView.as_view(), name="lab-patient-records"),
    path("patients/<str:patient_id>/records/<int:pk>/", LabPatientRecordDeleteView.as_view(), name="lab-patient-record"),
    *router.urls,
]
