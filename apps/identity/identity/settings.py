import os
from pathlib import Path
from .database import database_config

BASE_DIR = Path(__file__).resolve().parent.parent
SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
SERVICE_TOKEN = os.environ["DJANGO_AUTH_SERVICE_TOKEN"]
if len(SECRET_KEY) < 32 or len(SERVICE_TOKEN) < 32:
    raise ValueError("Django secrets must contain at least 32 characters")
DEBUG = False
ALLOWED_HOSTS = os.getenv("DJANGO_ALLOWED_HOSTS", "identity,localhost,127.0.0.1,testserver").split(",")
INSTALLED_APPS = ["django.contrib.auth", "django.contrib.contenttypes", "accounts"]
MIDDLEWARE = ["django.middleware.security.SecurityMiddleware", "django.middleware.common.CommonMiddleware"]
ROOT_URLCONF = "identity.urls"
WSGI_APPLICATION = "identity.wsgi.application"
AUTH_USER_MODEL = "accounts.User"
DATABASES = {"default": database_config(BASE_DIR)}
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
RESEND_API_KEY = os.getenv("RESEND_API_KEY", "")
RESEND_FROM_EMAIL = os.getenv("RESEND_FROM_EMAIL", "")
RESEND_FROM_NAME = os.getenv("RESEND_FROM_NAME", "AgentFleets")
OTP_TTL_SECONDS = 600
OTP_RESEND_SECONDS = 60
OTP_MAX_ATTEMPTS = 5
DATA_UPLOAD_MAX_MEMORY_SIZE = 8192
SECURE_CONTENT_TYPE_NOSNIFF = True

# Explicit native bundle allowlist and server-only grant credentials.
APPLE_CLIENT_IDS = tuple(x.strip() for x in os.getenv("APPLE_CLIENT_IDS", "").split(",") if x.strip())

APPLE_TEAM_ID = os.getenv("APPLE_TEAM_ID", "")
APPLE_KEY_ID = os.getenv("APPLE_KEY_ID", "")
APPLE_PRIVATE_KEY = os.getenv("APPLE_PRIVATE_KEY", "")

APPLE_WEB_CLIENT_ID = os.getenv("APPLE_WEB_CLIENT_ID", "")
APPLE_WEB_REDIRECT_URI = os.getenv("APPLE_WEB_REDIRECT_URI", "")
