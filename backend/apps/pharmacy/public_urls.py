from django.urls import path

from .views import MedicineFinderView

# /api/pharmacies/ — for patients (lab & pharmacy Step 9)
urlpatterns = [
    path("find/", MedicineFinderView.as_view(), name="medicine-finder"),
]
