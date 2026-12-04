from django.urls import path

from .views import BusinessDocumentFileView, BusinessDocumentsView, BusinessDocumentView

urlpatterns = [
    path("", BusinessDocumentsView.as_view(), name="business-documents"),
    path("<int:pk>/", BusinessDocumentView.as_view(), name="business-document"),
    path("<int:pk>/file/", BusinessDocumentFileView.as_view(), name="business-document-file"),
]
