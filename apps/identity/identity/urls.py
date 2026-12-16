from django.urls import path
from accounts import account_deletion, apple, views

urlpatterns = [
    path("internal/auth/apple-challenge", apple.challenge),
    path("internal/auth/apple-verify", apple.verify),
    path("internal/auth/delete-account", account_deletion.delete_account),
    path("healthz", views.health),
    path("internal/auth/request-code", views.request_code),
    path("internal/auth/verify-code", views.verify_code),
    path("internal/auth/register", views.register),
    path("internal/auth/password-login", views.password_login),
]
