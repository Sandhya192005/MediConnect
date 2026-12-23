from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import (
    ConnectedLabsView,
    HomeSlotsView,
    LabBillViewSet,
    LabDashboardView,
    LabHomeHoursView,
    LabHomeVisitsView,
    LabOrderViewSet,
    LabRevenueView,
    LabTestViewSet,
    MyLabBillViewSet,
    MyLabOrderViewSet,
    MyTrendsView,
)
from .recommend import LabRecommendationViewSet, TestNamesView
from .patients import LabPatientsView
from .walkin import WalkInReportView
from .chat import LabChatUnreadView, LabOrderChatView, PatientChatUnreadView, PatientOrderChatView

# /api/lab/ — the lab's own side
lab_router = SimpleRouter()
lab_router.register("tests", LabTestViewSet, basename="lab-test")
lab_router.register("orders", LabOrderViewSet, basename="lab-order")
lab_router.register("bills", LabBillViewSet, basename="lab-bill")  # Step 5
lab_urlpatterns = [
    path("home-hours/", LabHomeHoursView.as_view(), name="lab-home-hours"),  # Step 4
    path("home-visits/", LabHomeVisitsView.as_view(), name="lab-home-visits"),
    path("dashboard/", LabDashboardView.as_view(), name="lab-dashboard"),  # Step 5
    path("revenue/", LabRevenueView.as_view(), name="lab-revenue"),  # 2026-12-16
    path("walk-in-reports/", WalkInReportView.as_view(), name="lab-walk-in-report"),  # 2026-12-14
    path("patients/", LabPatientsView.as_view(), name="lab-patients"),  # 2026-12-15
    path("orders/<int:pk>/messages/", LabOrderChatView.as_view(), name="lab-order-chat"),  # 2026-12-23
    path("chat-unread/", LabChatUnreadView.as_view(), name="lab-chat-unread"),
    *lab_router.urls,
]

# /api/labs/ — patients and doctors
public_router = SimpleRouter()
public_router.register("orders", MyLabOrderViewSet, basename="my-lab-order")
public_router.register("bills", MyLabBillViewSet, basename="my-lab-bill")  # Step 5
public_router.register("recommendations", LabRecommendationViewSet, basename="lab-recommendation")  # 2026-12-01
public_urlpatterns = [
    path("", ConnectedLabsView.as_view(), name="connected-labs"),
    path("trends/", MyTrendsView.as_view(), name="lab-trends"),
    path("test-names/", TestNamesView.as_view(), name="lab-test-names"),
    path("<int:lab_id>/home-slots/", HomeSlotsView.as_view(), name="lab-home-slots"),
    path("orders/<int:pk>/messages/", PatientOrderChatView.as_view(), name="my-lab-order-chat"),  # 2026-12-23
    path("chat-unread/", PatientChatUnreadView.as_view(), name="my-lab-chat-unread"),
    *public_router.urls,
]
