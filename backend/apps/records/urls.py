from django.urls import path
from rest_framework.routers import SimpleRouter

from .prescriptions import DoctorPrescriptionsView
from .views import MyRecordViewSet, PatientLookupView, RecordFileView

router = SimpleRouter()
router.register("", MyRecordViewSet, basename="record")

urlpatterns = [
    path("prescriptions/", DoctorPrescriptionsView.as_view(), name="doctor-prescriptions"),  # 2026-12-01
    path("patients/<str:patient_id>/", PatientLookupView.as_view(), name="record-patient-lookup"),
    path("<int:pk>/file/", RecordFileView.as_view(), name="record-file"),
    *router.urls,
]
