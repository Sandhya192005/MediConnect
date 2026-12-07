from django.urls import path
from rest_framework.routers import SimpleRouter

from apps.accounts.photos import PatientPhotoView

from .prescriptions import DoctorPrescriptionsView, MyPrescriptionsView
from .views import MyRecordViewSet, PatientLookupView, RecordFileView

router = SimpleRouter()
router.register("", MyRecordViewSet, basename="record")

urlpatterns = [
    path("prescriptions/", DoctorPrescriptionsView.as_view(), name="doctor-prescriptions"),  # 2026-12-01
    path("my-prescriptions/", MyPrescriptionsView.as_view(), name="my-prescriptions"),  # 2026-12-07
    path("patients/<str:patient_id>/", PatientLookupView.as_view(), name="record-patient-lookup"),
    path("patients/<str:patient_id>/photo/", PatientPhotoView.as_view(), name="record-patient-photo"),  # 2026-12-07
    path("<int:pk>/file/", RecordFileView.as_view(), name="record-file"),
    *router.urls,
]
