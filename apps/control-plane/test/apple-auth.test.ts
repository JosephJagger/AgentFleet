import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { buildControlPlane, cookieFromSetCookie, csrfHeaders } from '../src/server.js';

test('Apple login issues a scoped session; linking requires session CSRF and a server-derived identity', async t => {
  const origin = 'http://apple.test', serviceToken = 's'.repeat(48), userId = randomUUID();
  const calls: Array<Record<string, unknown>> = [];
  const service = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${serviceToken}`);
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); calls.push(body);
    res.setHeader('Content-Type', 'application/json');
    if (req.url?.endsWith('apple-challenge')) res.end(JSON.stringify({ challengeId: randomUUID(), nonce: 'a'.repeat(64), expiresIn: 300 }));
    else if (body.identityToken === 'valid-token' && body.authorizationCode === 'valid-code') res.end(JSON.stringify({ user: { id: userId, email: 'apple@example.com' }, appleUserId: 'apple-subject' }));
    else { res.statusCode = 401; res.end(JSON.stringify({ error: { code: 'APPLE_INVALID_CREDENTIAL' } })); }
  });
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => service.close(err => err ? reject(err) : resolve())));
  const config = loadConfig({ ADMIN_EMAIL: 'owner@example.com', DJANGO_AUTH_URL: `http://127.0.0.1:${(service.address() as { port: number }).port}`,
    DJANGO_AUTH_SERVICE_TOKEN: serviceToken, ACCOUNT_DELETION_REQUESTS_ENABLED: 'true', DATABASE_PATH: ':memory:', PUBLIC_ORIGIN: origin, COOKIE_SECURE: 'false', LOG_LEVEL: 'silent' });
  config.databasePath = ':memory:';
  const { app } = await buildControlPlane(config); t.after(() => app.close());
  const payload = { clientId: 'com.example.mobile' };
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/apple/challenge', payload })).statusCode, 403);
  const challenge = await app.inject({ method: 'POST', url: '/api/auth/apple/challenge', headers: { origin }, payload });
  assert.equal(challenge.statusCode, 200, challenge.body);
  assert.equal(challenge.headers['cache-control'], 'no-store');
  const verify = { challengeId: challenge.json().challengeId, identityToken: 'valid-token', authorizationCode: 'valid-code' };
  const signedIn = await app.inject({ method: 'POST', url: '/api/auth/apple/verify', headers: { origin }, payload: verify });
  assert.equal(signedIn.statusCode, 200, signedIn.body);
  assert.equal(signedIn.json().appleUserId, 'apple-subject');
  assert.match(String(signedIn.headers['set-cookie']), /HttpOnly/);
  const headers = { cookie: cookieFromSetCookie(signedIn.headers['set-cookie']), ...csrfHeaders(signedIn.json().csrfToken, origin) };
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/me', headers })).json().user.workspaceId, signedIn.json().user.workspaceId);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/apple/link/challenge', headers: { origin }, payload })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/apple/link/challenge', headers: { origin, cookie: headers.cookie }, payload })).statusCode, 403);
  const linked = await app.inject({ method: 'POST', url: '/api/auth/apple/link/challenge', headers, payload });
  assert.equal(linked.statusCode, 200, linked.body);
  assert.equal(calls.at(-1)?.linkUserId, userId, 'Django identity, not local user ID or client payload');
  const completed = await app.inject({ method: 'POST', url: '/api/auth/apple/link/verify', headers, payload: { challengeId: linked.json().challengeId, identityToken: 'valid-token', authorizationCode: 'valid-code' } });
  assert.equal(completed.statusCode, 200, completed.body);
  assert.equal(calls.at(-1)?.linkUserId, userId);
  assert.equal(completed.headers['set-cookie'], undefined, 'binding does not switch the current workspace/session');
  const denied = await app.inject({ method: 'POST', url: '/api/auth/apple/verify', headers: { origin }, payload: { ...verify, identityToken: 'forged' } });
  assert.equal(denied.statusCode, 401); assert.equal(denied.headers['set-cookie'], undefined);

  assert.equal((await app.inject({ method: 'POST', url: '/api/account/deletion', headers: { origin }, payload: { confirm: true } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/account/deletion', headers, payload: { confirm: false } })).statusCode, 400);
  const deletion = { method: 'POST' as const, url: '/api/account/deletion', headers, payload: { confirm: true } };
  const first = await app.inject(deletion);
  assert.equal(first.statusCode, 202, first.body);
  assert.equal(first.json().status, 'pending');
  assert.deepEqual((await app.inject(deletion)).json(), first.json(), 'retry returns the same receipt');
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/account-deletions', headers })).statusCode, 403);
});
