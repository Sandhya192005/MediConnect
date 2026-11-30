from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import ConnectedLabsView, LabOrderViewSet, LabTestViewSet, MyLabOrderViewSet, MyTrendsView

# /api/lab/ — the lab's own side
lab_router = SimpleRouter()
lab_router.register("tests", LabTestViewSet, basename="lab-test")
lab_router.register("orders", LabOrderViewSet, basename="lab-order")
lab_urlpatterns = lab_router.urls

# /api/labs/ — patients and doctors
public_router = SimpleRouter()
public_router.register("orders", MyLabOrderViewSet, basename="my-lab-order")
public_urlpatterns = [
    path("", ConnectedLabsView.as_view(), name="connected-labs"),
    path("trends/", MyTrendsView.as_view(), name="lab-trends"),
    *public_router.urls,
]
