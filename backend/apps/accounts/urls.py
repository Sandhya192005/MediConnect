from django.urls import path
from rest_framework_simplejwt.views import TokenRefreshView

from .photos import MyPhotoView
from .views import (
    ChangePasswordView,
    HospitalRegisterView,
    LoginView,
    MeView,
    PasswordResetConfirmView,
    PasswordResetRequestView,
    PatientDetailsView,
    ProviderRegisterView,
    RegisterView,
)

urlpatterns = [
    path("register/", RegisterView.as_view(), name="register"),
    path("register-hospital/", HospitalRegisterView.as_view(), name="register-hospital"),
    path("register-provider/", ProviderRegisterView.as_view(), name="register-provider"),
    path("login/", LoginView.as_view(), name="login"),
    path("refresh/", TokenRefreshView.as_view(), name="token_refresh"),
    path("me/", MeView.as_view(), name="me"),
    path("me/patient/", PatientDetailsView.as_view(), name="me-patient"),
    path("me/photo/", MyPhotoView.as_view(), name="me-photo"),  # profile photo (2026-12-07)
    path("change-password/", ChangePasswordView.as_view(), name="change-password"),
    path("password-reset/", PasswordResetRequestView.as_view(), name="password-reset"),
    path("password-reset/confirm/", PasswordResetConfirmView.as_view(), name="password-reset-confirm"),
]
