from django.urls import path

from . import connection, views

urlpatterns = [
    path("", views.DoctorListView.as_view()),
    path("me/", views.MyDoctorProfileView.as_view()),
    path("me/availability/", views.MyAvailabilityView.as_view()),
    # Connection with MediConnect (2026-12-17)
    path("me/connection/", connection.MyDoctorConnectionView.as_view()),
    path("me/connection/withdraw/", connection.MyDoctorConnectionWithdrawView.as_view()),
    path("me/connection/leave/", connection.MyDoctorConnectionLeaveView.as_view()),
    path("<int:pk>/", views.DoctorDetailView.as_view()),
    path("<int:pk>/slots/", views.DoctorSlotsView.as_view()),
]
