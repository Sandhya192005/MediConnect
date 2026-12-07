from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.accounts.photos import PublicPhotoView
from apps.appointments.external_api import ExternalAppointmentViewSet
from apps.appointments.requests_api import AppointmentRequestViewSet
from apps.appointments.views import AppointmentViewSet
from apps.billing import urls as billing_urls
from apps.providers import urls as provider_urls
from apps.labs import urls as lab_urls
from apps.hospitals.views import DepartmentViewSet, HospitalViewSet


def health(request):
    return JsonResponse({"status": "ok"})


router = DefaultRouter()
router.register("hospitals", HospitalViewSet, basename="hospital")
router.register("departments", DepartmentViewSet, basename="department")
router.register("appointments", AppointmentViewSet, basename="appointment")
router.register("appointment-requests", AppointmentRequestViewSet, basename="appointment-request")
router.register("external-appointments", ExternalAppointmentViewSet, basename="external-appointment")

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/health/", health),
    path("api/auth/", include("apps.accounts.urls")),
    path("api/doctors/", include("apps.doctors.urls")),
    path("api/notifications/", include("apps.notifications.urls")),
    path("api/search/", include("apps.search.urls")),
    path("api/chat/", include("apps.chatbot.urls")),
    path("api/scraper/", include("apps.scraper.urls")),
    path("api/records/", include("apps.records.urls")),
    path("api/photos/<int:user_id>/<int:version>/", PublicPhotoView.as_view(), name="public-photo"),  # 2026-12-07
    # Payment slips (2026-11-21): before the other hospital-admin URLs.
    path("api/hospital-admin/payments/", include(billing_urls.hospital_urlpatterns)),
    # Connect Pharmacy / Connect Labs (2026-12-01): before the other hospital-admin URLs too.
    path("api/hospital-admin/provider-links/", include(provider_urls.hospital_urlpatterns)),
    path("api/hospital-admin/", include("apps.staff.urls")),
    path("api/provider/", include("apps.providers.urls")),  # lab and pharmacy accounts (2026-11-30)
    path("api/lab/", include(lab_urls.lab_urlpatterns)),  # a lab's tests and orders (Step 3)
    path("api/labs/", include(lab_urls.public_urlpatterns)),  # patients and doctors: labs, orders, trends
    path("api/pharmacy/", include("apps.pharmacy.urls")),  # a pharmacy's medicines, shelves and stock (Step 6)
    path("api/pharmacies/", include("apps.pharmacy.public_urls")),  # patients: the medicine finder (Step 9)
    path("api/places/", include(provider_urls.places_urlpatterns)),  # every pharmacy and lab on the map (2026-12-04)
    path("api/payments/", include(billing_urls.patient_urlpatterns)),
    path("api/support/", include("apps.support.urls")),
    path("api/business-documents/", include("apps.verification.urls")),  # connection documents (2026-12-04)
    path("api/platform/", include("apps.analytics.urls")),
    path("api/", include(router.urls)),
]
