import time
import uuid
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from django.conf import settings
from django.test import TestCase, override_settings
from django.utils import timezone

from .models import AppleChallenge, AppleClientGrant, AppleIdentity, User


@override_settings(APPLE_CLIENT_IDS=("com.example.mobile",), APPLE_TEAM_ID="test-team",
                   APPLE_KEY_ID="test-key", APPLE_PRIVATE_KEY="test-placeholder")
class AppleLoginTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def setUp(self):
        self.keys = patch("accounts.apple.keys.get_signing_key_from_jwt", return_value=SimpleNamespace(key=self.key.public_key())).start()
        self.exchange = patch("accounts.apple_grant.exchange_code", return_value=(
            "test-refresh-token", self.token({"nonce": "unused-for-token-exchange"}),
        )).start()
        self.addCleanup(patch.stopall)

    def post(self, action, body, auth=True):
        return self.client.post('/internal/auth/apple-' + action, body, content_type='application/json',
            HTTP_AUTHORIZATION=f'Bearer {settings.SERVICE_TOKEN}' if auth else '')

    def challenge(self, user=None):
        body = {'clientId': 'com.example.mobile', 'clientIp': '192.0.2.1'}
        if user: body['linkUserId'] = str(user.id)
        response = self.post('challenge', body)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def token(self, challenge, **overrides):
        claims = {'iss': 'https://appleid.apple.com', 'aud': 'com.example.mobile', 'iat': int(time.time()),
            'exp': int(time.time())+300, 'sub': 'apple-subject', 'nonce': challenge['nonce'],
            'email': 'relay@privaterelay.appleid.com', 'email_verified': 'true'}
        claims.update(overrides)
        return jwt.encode(claims, self.key, algorithm='RS256', headers={'kid': 'test-key'})

    def verify(self, challenge, token=None, user=None):
        body = {'challengeId': challenge['challengeId'], 'identityToken': token or self.token(challenge), 'authorizationCode': 'test-code', 'clientIp': '192.0.2.1'}
        if user: body['linkUserId'] = str(user.id)
        return self.post('verify', body)

    def test_verified_signup_repeat_login_and_single_use(self):
        challenge = self.challenge()
        first = self.verify(challenge)
        self.assertEqual(first.status_code, 200, first.content)
        self.assertEqual(self.verify(challenge).status_code, 401)
        user = User.objects.get()
        self.assertFalse(user.has_usable_password())
        self.assertFalse(user.is_superuser)
        second = self.challenge()
        result = self.verify(second, self.token(second, email=None, email_verified=False))
        self.assertEqual(result.json()['user']['id'], str(user.id))
        self.assertEqual(User.objects.count(), 1)

    def test_bad_signature_issuer_audience_nonce_expiry_and_missing_claims(self):
        for change in [{'iss':'https://evil.example'}, {'aud':'other-app'}, {'nonce':'wrong'},
                       {'exp':int(time.time())-1}, {'sub':None}, {'iat':int(time.time())+300}]:
            challenge = self.challenge()
            self.assertEqual(self.verify(challenge, self.token(challenge, **change)).status_code, 401, change)
        challenge = self.challenge()
        wrong_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        claims = jwt.decode(self.token(challenge), options={'verify_signature':False})
        token = jwt.encode(claims, wrong_key, algorithm='RS256')
        self.assertEqual(self.verify(challenge, token).status_code, 401)
        self.assertEqual(User.objects.count(), 0)

    def test_existing_email_requires_explicit_link(self):
        user = User.objects.create(username='old', email='relay@privaterelay.appleid.com')
        challenge = self.challenge()
        response = self.verify(challenge)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()['error']['code'], 'APPLE_LINK_REQUIRED')
        self.assertEqual(AppleIdentity.objects.count(), 0)
        linked = self.challenge(user)
        self.assertEqual(self.verify(linked, user=user).json()['user']['id'], str(user.id))
        login = self.challenge()
        self.assertEqual(self.verify(login).json()['user']['id'], str(user.id))

    def test_link_target_and_purpose_cannot_be_changed(self):
        first = User.objects.create(username='first', email='first@example.com')
        second = User.objects.create(username='second', email='second@example.com')
        challenge = self.challenge(first)
        self.assertEqual(self.verify(challenge, user=second).status_code, 401)
        self.assertEqual(self.verify(challenge).status_code, 401)
        login = self.challenge()
        self.assertEqual(self.verify(login, user=first).status_code, 401)
        self.assertEqual(AppleIdentity.objects.count(), 0)

    def test_cannot_reassign_an_existing_apple_identity(self):
        challenge = self.challenge()
        self.assertEqual(self.verify(challenge).status_code, 200)
        other = User.objects.create(username='other', email='other@example.com')
        link = self.challenge(other)
        self.assertEqual(self.verify(link, user=other).status_code, 409)
        self.assertNotEqual(AppleIdentity.objects.get().user_id, other.id)

    def test_expired_challenge_disabled_account_and_unverified_email(self):
        challenge = self.challenge()
        AppleChallenge.objects.filter(pk=challenge['challengeId']).update(expires_at=timezone.now()-timedelta(seconds=1))
        self.assertEqual(self.verify(challenge).status_code, 401)
        challenge = self.challenge()
        self.assertEqual(self.verify(challenge, self.token(challenge, email_verified=False)).status_code, 400)
        challenge = self.challenge()
        self.assertEqual(self.verify(challenge).status_code, 200)
        User.objects.update(is_active=False)
        challenge = self.challenge()
        self.assertEqual(self.verify(challenge).status_code, 401)

    def test_unknown_bundle_internal_auth_and_disabled_configuration(self):
        body = {'clientId':'evil.app', 'clientIp':'192.0.2.1'}
        self.assertEqual(self.post('challenge', body).status_code, 400)
        self.assertEqual(self.post('challenge', body, auth=False).status_code, 401)
        with override_settings(APPLE_CLIENT_IDS=()):
            self.assertEqual(self.post('challenge', body).status_code, 503)

    def test_key_service_outage_fails_closed_without_creating_user(self):
        self.keys.side_effect = jwt.PyJWKClientConnectionError('unavailable')
        challenge = self.challenge()
        self.assertEqual(self.verify(challenge).status_code, 503)
        self.assertEqual(User.objects.count(), 0)

    def test_exchanged_grant_must_belong_to_the_same_apple_subject(self):
        challenge = self.challenge()
        self.exchange.return_value = ("test-refresh-token", self.token(challenge, sub="someone-else"))
        self.assertEqual(self.verify(challenge).status_code, 401)
        self.assertFalse(User.objects.exists())

    def test_account_deletion_revokes_the_grant_and_clears_only_that_identity(self):
        challenge = self.challenge()
        self.assertEqual(self.verify(challenge).status_code, 200)
        grant = AppleIdentity.objects.get()
        from .apple_grant import AppleGrantError

        self.assertNotIn("test-refresh-token", AppleClientGrant.objects.get(identity=grant).encrypted_refresh_token)
        other = User.objects.create(username="other", email="other@example.com")
        def delete():
            return self.client.post("/internal/auth/delete-account", {"userId": str(grant.user_id)},
                                    content_type="application/json", HTTP_AUTHORIZATION=f"Bearer {settings.SERVICE_TOKEN}")

        with patch("accounts.apple_grant._post", side_effect=AppleGrantError):
            self.assertEqual(delete().status_code, 503)
            self.assertFalse(User.objects.get(pk=grant.user_id).is_active)
        with patch("accounts.apple_grant._post") as send:
            self.assertEqual(delete().status_code, 200)
            self.assertEqual(delete().status_code, 200)
            send.assert_called_once_with("revoke", "com.example.mobile",
                                         {"token": "test-refresh-token", "token_type_hint": "refresh_token"})
        self.assertFalse(User.objects.filter(pk=grant.user_id).exists())
        self.assertFalse(AppleIdentity.objects.filter(pk=grant.id).exists())
        self.assertTrue(User.objects.filter(pk=other.id).exists())

    @override_settings(APPLE_WEB_CLIENT_ID="cn.agentfleets.web", APPLE_WEB_REDIRECT_URI="https://panel.example.com/api/auth/apple/web/callback")
    def test_web_and_native_share_the_identity_and_keep_separate_grants(self):
        native = self.challenge()
        first = self.verify(native)
        self.assertEqual(first.status_code, 200, first.content)

        redirect = "https://panel.example.com/api/auth/apple/web/callback"
        web = {"clientId": "cn.agentfleets.web", "clientIp": "192.0.2.1"}
        self.assertEqual(self.post("challenge", web).status_code, 400)
        challenge = self.post("challenge", {**web, "redirectURI": redirect}).json()
        token = self.token(challenge, aud=web["clientId"])
        self.exchange.return_value = ("web-refresh-token", token)
        body = {"challengeId": challenge["challengeId"], "identityToken": token,
                "authorizationCode": "test-web-code", "clientIp": web["clientIp"]}
        self.assertEqual(self.post("verify", body).status_code, 401)
        signed_in = self.post("verify", {**body, "redirectURI": redirect})
        self.assertEqual(signed_in.status_code, 200, signed_in.content)
        self.assertEqual(signed_in.json()["user"]["id"], first.json()["user"]["id"])
        self.exchange.assert_called_with(web["clientId"], "test-web-code", redirect)
        self.assertCountEqual(AppleClientGrant.objects.values_list("client_id", flat=True),
                              ["com.example.mobile", "cn.agentfleets.web"])
