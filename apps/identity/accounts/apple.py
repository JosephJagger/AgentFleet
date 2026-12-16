"""Native Apple ID-token login. Never trust client email, subject, or signing keys."""
import secrets
import uuid
from datetime import timedelta

import jwt
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.http import JsonResponse
from django.utils import timezone
from django.utils.crypto import constant_time_compare

from . import apple_grant
from .models import AppleChallenge, AppleClientGrant, AppleIdentity, User
from .views import error, identity_transaction, internal, rate_limit

keys = jwt.PyJWKClient("https://appleid.apple.com/auth/keys", lifespan=3600, timeout=5)


def verify_token(token, client_id, nonce=None):
    key = keys.get_signing_key_from_jwt(token)
    claims = jwt.decode(token, key.key, algorithms=["RS256"], audience=client_id,
                        issuer="https://appleid.apple.com",
                        options={"require": ["iss", "aud", "exp", "iat", "sub"] + (["nonce"] if nonce else []),
                                 "strict_aud": True})
    if (not isinstance(claims["sub"], str) or not 1 <= len(claims["sub"]) <= 255
            or (nonce and (not isinstance(claims["nonce"], str)
                           or not constant_time_compare(claims["nonce"], nonce)))):
        raise jwt.InvalidTokenError()
    return claims


def client_allowed(client_id, redirect_uri):
    if client_id == settings.APPLE_WEB_CLIENT_ID:
        return bool(client_id and settings.APPLE_WEB_REDIRECT_URI and redirect_uri == settings.APPLE_WEB_REDIRECT_URI)
    return redirect_uri is None and client_id in settings.APPLE_CLIENT_IDS


@internal
def challenge(body):
    client_id, ip = body.get("clientId"), body.get("clientIp")
    if not (settings.APPLE_CLIENT_IDS or settings.APPLE_WEB_CLIENT_ID) or not apple_grant.configured():
        return error(503, "APPLE_NOT_CONFIGURED", "Apple sign-in is not configured")
    if not isinstance(client_id, str) or not client_allowed(client_id, body.get("redirectURI")):
        return error(400, "APPLE_CLIENT_NOT_ALLOWED", "This app is not registered for Apple sign-in")
    if not isinstance(ip, str) or not 1 <= len(ip) <= 100:
        return error(400, "INVALID_INPUT", "Invalid client")
    link_user = None
    if body.get("linkUserId") is not None:
        try:
            link_user = User.objects.get(pk=uuid.UUID(body["linkUserId"]), is_active=True)
        except (User.DoesNotExist, ValueError, TypeError, AttributeError):
            return error(401, "AUTH_REQUIRED", "Sign in to the account before linking Apple")
    with identity_transaction():
        limited = rate_limit([("apple-start-ip", ip, 30, 3600)])
        if limited is not None:
            return limited
        AppleChallenge.objects.filter(expires_at__lt=timezone.now()).delete()
        item = AppleChallenge.objects.create(client_id=client_id, nonce=secrets.token_hex(32),
            link_user=link_user, expires_at=timezone.now() + timedelta(minutes=5))
    return JsonResponse({"challengeId": str(item.id), "nonce": item.nonce, "expiresIn": 300})


@internal
def verify(body):
    invalid = error(401, "APPLE_INVALID_CREDENTIAL", "Apple authorization expired or is invalid. Please sign in again.")
    try:
        challenge_id = uuid.UUID(body.get("challengeId", ""))
    except (ValueError, TypeError, AttributeError):
        return invalid
    token, ip, code = body.get("identityToken"), body.get("clientIp"), body.get("authorizationCode")
    if not apple_grant.configured():
        return error(503, "APPLE_NOT_CONFIGURED", "Apple sign-in is not configured")
    if not isinstance(code, str) or not 1 <= len(code) <= 2048:
        return invalid
    if not isinstance(token, str) or not 1 <= len(token) <= 6000 or not isinstance(ip, str) or not 1 <= len(ip) <= 100:
        return error(400, "INVALID_INPUT", "Invalid Apple authorization")
    # Consume before network verification. Failed attempts need a new authorization,
    # and concurrent workers can never redeem one challenge twice.
    with identity_transaction():
        limited = rate_limit([("apple-verify-ip", ip, 60, 3600)])
        if limited is not None:
            return limited
        item = AppleChallenge.objects.filter(pk=challenge_id, consumed=False, expires_at__gt=timezone.now()).first()
        if (item is None or not client_allowed(item.client_id, body.get("redirectURI"))
                or (str(item.link_user_id) if item.link_user_id else None) != body.get("linkUserId")):
            return invalid
        item.consumed = True
        item.save(update_fields=["consumed"])
    try:
        claims = verify_token(token, item.client_id, item.nonce)
        refresh_token, exchanged_token = apple_grant.exchange_code(item.client_id, code, body.get("redirectURI"))
        if verify_token(exchanged_token, item.client_id)["sub"] != claims["sub"]:
            return invalid
    except (jwt.PyJWKClientConnectionError, apple_grant.AppleGrantError):
        return error(503, "APPLE_UNAVAILABLE", "Apple verification is temporarily unavailable")
    except (jwt.PyJWTError, ValueError, TypeError, KeyError):
        return invalid
    with identity_transaction():
        identity = AppleIdentity.objects.select_related("user").filter(subject=claims["sub"]).first()
        if item.link_user_id:
            user = User.objects.filter(pk=item.link_user_id, is_active=True).first()
            if user is None:
                return invalid
            if (identity and identity.user_id != user.id) or AppleIdentity.objects.filter(user=user).exclude(subject=claims["sub"]).exists():
                return error(409, "APPLE_ALREADY_LINKED", "Apple or this account is already linked to another account")
        elif identity:
            user = identity.user
        else:
            email = claims.get("email")
            if claims.get("email_verified") not in (True, "true") or not isinstance(email, str):
                return error(400, "APPLE_EMAIL_REQUIRED", "Allow Apple to share an email address, or link from an existing account")
            email = email.strip().lower()
            try:
                validate_email(email)
                if len(email) > 254:
                    raise ValidationError("email")
            except ValidationError:
                return invalid
            # Do not merge accounts on an email match. Require an authenticated link.
            if User.objects.filter(email=email).exists():
                return error(409, "APPLE_LINK_REQUIRED", "Sign in with your email first, then link Apple in Settings to keep your workspace")
            user = User(email=email, username=str(uuid.uuid4()))
            user.set_unusable_password()
            user.save()
        if not user.is_active:
            return invalid
        identity, _ = AppleIdentity.objects.get_or_create(subject=claims["sub"], defaults={"user": user})
        AppleClientGrant.objects.update_or_create(identity=identity, client_id=item.client_id, defaults={
            "encrypted_refresh_token": apple_grant.protect(refresh_token),
        })
        user.last_login = timezone.now()
        user.save(update_fields=["last_login"])
        return JsonResponse({"user": {"id": str(user.id), "email": user.email}, "appleUserId": claims["sub"]})
