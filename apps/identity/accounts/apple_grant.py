"""Exchange native Apple authorization codes and protect revocable grants."""
import base64
import hashlib
import time

import httpx
import jwt
from cryptography.fernet import Fernet
from django.conf import settings


class AppleGrantError(Exception):
    pass


def configured():
    return bool(settings.APPLE_TEAM_ID and settings.APPLE_KEY_ID and settings.APPLE_PRIVATE_KEY)


def _client_secret(client_id):
    now = int(time.time())
    try:
        return jwt.encode(
            {"iss": settings.APPLE_TEAM_ID, "sub": client_id, "aud": "https://appleid.apple.com",
             "iat": now, "exp": now + 300},
            settings.APPLE_PRIVATE_KEY.replace("\\n", "\n"),
            algorithm="ES256", headers={"kid": settings.APPLE_KEY_ID},
        )
    except (TypeError, ValueError, jwt.PyJWTError) as exc:
        raise AppleGrantError from exc


def _post(endpoint, client_id, data):
    try:
        response = httpx.post(
            f"https://appleid.apple.com/auth/{endpoint}",
            data={"client_id": client_id, "client_secret": _client_secret(client_id), **data},
            timeout=httpx.Timeout(5.0), follow_redirects=False,
        )
        response.raise_for_status()
        return response
    except httpx.HTTPError as exc:
        raise AppleGrantError from exc


def exchange_code(client_id, code, redirect_uri=None):
    try:
        fields = {"grant_type": "authorization_code", "code": code}
        if redirect_uri:
            fields["redirect_uri"] = redirect_uri
        data = _post("token", client_id, fields).json()
        refresh_token, id_token = data["refresh_token"], data["id_token"]
        if not isinstance(refresh_token, str) or not 1 <= len(refresh_token) <= 8192 or not isinstance(id_token, str):
            raise ValueError()
        return refresh_token, id_token
    except (TypeError, KeyError, ValueError) as exc:
        raise AppleGrantError from exc


def _cipher():
    key = hashlib.sha256(b"agentfleets:apple-refresh:v1:" + settings.SECRET_KEY.encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def protect(refresh_token):
    return _cipher().encrypt(refresh_token.encode()).decode()


def revoke(client_id, encrypted_token):
    from cryptography.fernet import InvalidToken

    try:
        token = _cipher().decrypt(encrypted_token.encode()).decode()
    except (InvalidToken, UnicodeError) as exc:
        raise AppleGrantError from exc
    _post("revoke", client_id, {"token": token, "token_type_hint": "refresh_token"})
