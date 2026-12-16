import uuid
from django.contrib.auth.models import AbstractUser
from django.db import models


class User(AbstractUser):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    email = models.EmailField(unique=True)
    login_name = models.CharField(max_length=32, unique=True, null=True, blank=True)


class EmailChallenge(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    email = models.EmailField(db_index=True)
    purpose = models.CharField(max_length=16, default="login")
    code_digest = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    expires_at = models.DateTimeField()
    attempts = models.PositiveSmallIntegerField(default=0)
    sent = models.BooleanField(default=False)
    consumed = models.BooleanField(default=False)


class RateEvent(models.Model):
    scope = models.CharField(max_length=32)
    key_digest = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["scope", "key_digest", "created_at"])]


class AppleIdentity(models.Model):
    subject = models.CharField(max_length=255, unique=True)
    user = models.OneToOneField(User, on_delete=models.CASCADE)
    client_id = models.CharField(max_length=255, blank=True)
    encrypted_refresh_token = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)


class AppleClientGrant(models.Model):
    identity = models.ForeignKey(AppleIdentity, on_delete=models.CASCADE)
    client_id = models.CharField(max_length=255)
    encrypted_refresh_token = models.TextField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["identity", "client_id"], name="accounts_apple_grant_identity_client")
        ]


class AppleChallenge(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    nonce = models.CharField(max_length=64)
    client_id = models.CharField(max_length=255)
    link_user = models.ForeignKey(User, null=True, on_delete=models.CASCADE)
    expires_at = models.DateTimeField(db_index=True)
    consumed = models.BooleanField(default=False)
