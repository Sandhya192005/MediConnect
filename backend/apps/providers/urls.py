from django.urls import path
from rest_framework.routers import SimpleRouter

from .records import LabPatientRecordDeleteView, LabPatientRecordsView, LabPatientView, LabReportsView
from .views import ProviderConnectionView, ProviderOverviewView, ProviderProfileView, ProviderStaffViewSet

router = SimpleRouter()
router.register("staff", ProviderStaffViewSet, basename="provider-staff")

urlpatterns = [
    path("overview/", ProviderOverviewView.as_view(), name="provider-overview"),
    path("profile/", ProviderProfileView.as_view(), name="provider-profile"),
    path("connection/", ProviderConnectionView.as_view(), name="provider-connection"),
    # Lab reports into patients' records (Step 2)
    path("reports/", LabReportsView.as_view(), name="lab-reports"),
    path("patients/<str:patient_id>/", LabPatientView.as_view(), name="lab-patient"),
    path("patients/<str:patient_id>/records/", LabPatientRecordsView.as_view(), name="lab-patient-records"),
    path("patients/<str:patient_id>/records/<int:pk>/", LabPatientRecordDeleteView.as_view(), name="lab-patient-record"),
    *router.urls,
]
