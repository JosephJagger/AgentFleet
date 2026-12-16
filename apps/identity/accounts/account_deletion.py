"""Finish removing the identity after the control plane has purged its workspace."""
import uuid

from django.http import JsonResponse

from . import apple_grant
from .models import AppleIdentity, EmailChallenge, RateEvent, User
from .views import digest, error, identity_transaction, internal


@internal
def delete_account(body):
    try:
        user_id = uuid.UUID(body.get("userId", ""))
    except (ValueError, TypeError, AttributeError):
        return error(400, "INVALID_INPUT", "Invalid account deletion")
    with identity_transaction():
        user = User.objects.filter(pk=user_id).first()
        if user is None:
            return JsonResponse({"deleted": True})
        if user.is_staff or user.is_superuser:
            return error(409, "ADMIN_ACCOUNT_PROTECTED", "The identity administrator is protected")
        if user.is_active:
            user.is_active = False
            user.save(update_fields=["is_active"])
        identity = AppleIdentity.objects.filter(user=user).first()
        grants = dict(identity.appleclientgrant_set.values_list("client_id", "encrypted_refresh_token")) if identity else {}
        if identity and identity.encrypted_refresh_token:
            grants.setdefault(identity.client_id, identity.encrypted_refresh_token)

    try:
        for client_id, encrypted_token in grants.items():
            apple_grant.revoke(client_id, encrypted_token)
    except apple_grant.AppleGrantError:
        return error(503, "APPLE_UNAVAILABLE", "Apple authorization revocation needs to be retried")

    with identity_transaction():
        user = User.objects.filter(pk=user_id, is_active=False).first()
        if user is not None:
            EmailChallenge.objects.filter(email=user.email).delete()
            for scope in ("send-cooldown", "send-email"):
                RateEvent.objects.filter(scope=scope, key_digest=digest(scope, user.email)).delete()
            user.delete()
    return JsonResponse({"deleted": True, "manualAppleRevocation": bool(identity and not grants)})
