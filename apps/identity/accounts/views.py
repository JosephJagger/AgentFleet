import json
import math
import os
import re
import secrets
import uuid
from datetime import timedelta
from functools import wraps
from contextlib import contextmanager

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import connection, transaction
from django.http import JsonResponse
from django.utils import timezone
from django.utils.crypto import constant_time_compare, salted_hmac

from .email import DeliveryError, send_code
from .models import EmailChallenge, RateEvent, User


def error(status, code, message, retry_after=None):
    response = JsonResponse({"error": {"code": code, "message": message},
                             **({"retryAfter": retry_after} if retry_after else {})}, status=status)
    if retry_after:
        response["Retry-After"] = str(retry_after)
    return response


def internal(view):
    @wraps(view)
    def wrapped(request):
        if request.method != "POST":
            return error(405, "METHOD_NOT_ALLOWED", "POST required")
        if not constant_time_compare(request.headers.get("Authorization", ""), f"Bearer {settings.SERVICE_TOKEN}"):
            return error(401, "AUTH_REQUIRED", "Service authentication required")
        try:
            body = json.loads(request.body)
            if not isinstance(body, dict):
                raise ValueError()
        except (ValueError, UnicodeDecodeError):
            return error(400, "INVALID_INPUT", "Invalid request")
        response = view(body)
        response["Cache-Control"] = "no-store"
        return response
    return wrapped


def digest(namespace, value):
    return salted_hmac(namespace, value, algorithm="sha256").hexdigest()


def code_digest(challenge_id, email, code):
    return digest("agentfleets-otp", f"{challenge_id}:{email}:{code}")


@contextmanager
def identity_transaction():
    """Preserve SQLite IMMEDIATE serialization across PostgreSQL/gunicorn workers.

    The lock includes rate buckets which do not yet have a row, as well as OTPs.
    Email delivery remains outside the transaction. PostgreSQL releases the lock
    on commit, rollback, or connection loss.
    """
    with transaction.atomic():
        if connection.vendor == "postgresql":
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':agentfleet-identity', 0))")
        yield


def rate_limit(rules):
    """Called inside identity_transaction; all workers share durable limits."""
    now = timezone.now()
    RateEvent.objects.filter(created_at__lt=now - timedelta(days=1)).delete()
    retry = 0
    for scope, value, limit, seconds in rules:
        events = RateEvent.objects.filter(scope=scope, key_digest=digest(scope, value),
                                          created_at__gt=now - timedelta(seconds=seconds))
        if events.count() >= limit:
            oldest = events.order_by("created_at").first()
            retry = max(retry, math.ceil((oldest.created_at + timedelta(seconds=seconds) - now).total_seconds()))
    if retry:
        return error(429, "RATE_LIMITED", "Too many attempts. Please try again later.", max(1, retry))
    RateEvent.objects.bulk_create([RateEvent(scope=s, key_digest=digest(s, v)) for s, v, _, _ in rules])
    return None


@internal
def request_code(body):
    email = body.get("email")
    ip = body.get("clientIp")
    purpose = body.get("purpose", "login")
    if purpose not in ("login", "register"):
        return error(400, "INVALID_INPUT", "Invalid verification purpose")
    if not isinstance(email, str) or not isinstance(ip, str) or not 1 <= len(ip) <= 100:
        return error(400, "INVALID_INPUT", "Invalid email address")
    email = email.strip().lower()
    try:
        validate_email(email)
        if len(email) > 254:
            raise ValidationError("email")
    except ValidationError:
        return error(400, "INVALID_INPUT", "Invalid email address")
    if not settings.RESEND_API_KEY or not settings.RESEND_FROM_EMAIL:
        return error(503, "EMAIL_DELIVERY_UNAVAILABLE", "Email delivery is temporarily unavailable")
    now = timezone.now()
    with identity_transaction():
        limited = rate_limit([
            ("send-cooldown", email, 1, settings.OTP_RESEND_SECONDS),
            ("send-email", email, 5, 3600), ("send-ip", ip, 20, 3600),
            ("send-global-hour", "all", 200, 3600), ("send-global-day", "all", 1000, 86400),
        ])
        if limited is not None:
            return limited
        EmailChallenge.objects.filter(created_at__lt=now - timedelta(days=1)).delete()
        challenge_id = uuid.uuid4()
        code = f"{secrets.randbelow(1_000_000):06d}"
        challenge = EmailChallenge.objects.create(
            id=challenge_id, email=email, purpose=purpose, code_digest=code_digest(challenge_id, email, code),
            expires_at=now + timedelta(seconds=settings.OTP_TTL_SECONDS))
    try:
        send_code(email, code, challenge.id, body.get("locale", "en"), purpose=purpose)
    except DeliveryError:
        EmailChallenge.objects.filter(pk=challenge.id).update(consumed=True)
        return error(503, "EMAIL_DELIVERY_UNAVAILABLE", "Email delivery is temporarily unavailable")
    with identity_transaction():
        # A newer send invalidates every older code for this email.
        EmailChallenge.objects.filter(email=email, purpose=purpose, created_at__lt=challenge.created_at).update(consumed=True)
        EmailChallenge.objects.filter(pk=challenge.id).update(sent=True)
    return JsonResponse({"challengeId": str(challenge.id), "expiresIn": settings.OTP_TTL_SECONDS,
                         "resendAfter": settings.OTP_RESEND_SECONDS})


def verify_email_code(body, purpose, redeem):
    try:
        challenge_id = uuid.UUID(body.get("challengeId", ""))
    except (ValueError, TypeError, AttributeError):
        return error(400, "INVALID_INPUT", "Invalid verification request")
    code, ip = body.get("code"), body.get("clientIp")
    if not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code) or not isinstance(ip, str) or not 1 <= len(ip) <= 100:
        return error(400, "INVALID_INPUT", "Enter a six-digit code")
    invalid = error(401, "INVALID_OR_EXPIRED_CODE", "The code is invalid or expired")
    with identity_transaction():
        limited = rate_limit([("verify-ip", ip, 60, 3600)])
        if limited is not None:
            return limited
        challenge = EmailChallenge.objects.select_for_update().filter(pk=challenge_id).first()
        if (not challenge or not challenge.sent or challenge.consumed
                or challenge.purpose != purpose
                or challenge.expires_at <= timezone.now() or challenge.attempts >= settings.OTP_MAX_ATTEMPTS):
            return invalid
        challenge.attempts += 1
        if not constant_time_compare(challenge.code_digest, code_digest(challenge.id, challenge.email, code)):
            challenge.save(update_fields=["attempts"])
            return invalid
        result = redeem(challenge.email)
        if result.status_code != 409:
            challenge.consumed = True
            challenge.save(update_fields=["attempts", "consumed"])
        return result


def user_response(user):
    return JsonResponse({"user": {"id": str(user.id), "email": user.email}})


def email_login(email):
    user = User.objects.filter(email=email).first()
    if user is None:
        user = User(email=email, username=str(uuid.uuid4()))
        user.set_unusable_password()
    if not user.is_active:
        return error(401, "INVALID_OR_EXPIRED_CODE", "The code is invalid or expired")
    user.last_login = timezone.now()
    user.save()
    return user_response(user)


@internal
def verify_code(body):
    return verify_email_code(body, "login", email_login)


def normalized_login_name(value):
    if isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}", value):
        return value.lower()
    return None


@internal
def register(body):
    name = normalized_login_name(body.get("username"))
    password = body.get("password")
    if not name or not isinstance(password, str) or not 12 <= len(password) <= 128:
        return error(400, "INVALID_REGISTRATION", "Use a 3–32 character username and a 12–128 character password")

    def set_credentials(email):
        user = User.objects.filter(email=email).first()
        if user and (not user.is_active or user.is_staff or user.is_superuser):
            return error(401, "INVALID_OR_EXPIRED_CODE", "The code is invalid or expired")
        if user and user.login_name:
            return error(409, "PASSWORD_ACCOUNT_EXISTS", "This email already has a password account")
        if User.objects.filter(login_name=name).exists():
            return error(409, "USERNAME_UNAVAILABLE", "This username is already taken")
        if user is None:
            user = User(email=email, username=str(uuid.uuid4()))
        user.login_name = name
        user.set_password(password)
        user.last_login = timezone.now()
        user.save()
        return user_response(user)

    return verify_email_code(body, "register", set_credentials)


# A real hash verification also runs for unknown identities to avoid a cheap
# account-enumeration timing signal.
DUMMY_PASSWORD = make_password("agentfleets-password-verification-placeholder")


@internal
def password_login(body):
    name, password, ip = normalized_login_name(body.get("username")), body.get("password"), body.get("clientIp")
    invalid = error(401, "INVALID_CREDENTIALS", "Username or password is incorrect")
    if not name or not isinstance(password, str) or not 1 <= len(password) <= 128 or not isinstance(ip, str) or not 1 <= len(ip) <= 100:
        return invalid
    with identity_transaction():
        limited = rate_limit([("password-ip", ip, 30, 300), ("password-pair", f"{name}:{ip}", 8, 300),
                              ("password-account", name, 50, 300),
                              ("password-global", "all", 600, 60)])
        if limited is not None:
            return limited
    user = User.objects.filter(login_name=name, is_active=True, is_staff=False, is_superuser=False).first()
    usable = bool(user and user.has_usable_password())
    if not check_password(password, user.password if usable else DUMMY_PASSWORD) or not usable:
        return invalid
    # Do not issue an identity disabled or changed during password verification.
    with identity_transaction():
        if not User.objects.filter(pk=user.pk, password=user.password, is_active=True, is_staff=False,
                                   is_superuser=False).update(last_login=timezone.now()):
            return invalid
    return user_response(user)


def health(request):
    with connection.cursor() as cursor:
        cursor.execute("SELECT 1")
    return JsonResponse({"status": "ok", "databaseBackend": connection.vendor,
                         "build": os.getenv("AGENTFLEET_BUILD_SHA", "local")})
