import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { loadConfig } from "../src/config.js";
import { buildControlPlane, cookieFromSetCookie } from "../src/server.js";

test("password registration and sign-in issue separate sessions for the same workspace", async t => {
  const origin = "https://identity.test";
  const subject = { id: randomUUID(), email: "verified@example.com" };
  const requests: Array<{ action: string; body: Record<string, unknown> }> = [];
  const service = createServer(async (req, res) => {
    let raw = "";
    for await (const bytes of req) raw += bytes;
    const body = JSON.parse(raw);
    const action = req.url!.split("/").at(-1)!;
    requests.push({ action, body });
    const output = action === "request-code"
      ? { challengeId: randomUUID(), expiresIn: 600, resendAfter: 60 }
      : { user: subject };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(output));
  });
  await new Promise<void>(resolve => service.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())));
  const port = (service.address() as { port: number }).port;
  const config = loadConfig({ PUBLIC_ORIGIN: origin, DJANGO_AUTH_URL: `http://127.0.0.1:${port}`,
    DJANGO_AUTH_SERVICE_TOKEN: "s".repeat(48), ADMIN_EMAIL: "owner@example.com", LOG_LEVEL: "silent" });
  config.databasePath = ":memory:";
  const { app } = await buildControlPlane(config);
  t.after(() => app.close());

  const post = (url: string, payload: object, headers: Record<string, string> = { origin }) => app.inject({ method: "POST", url, headers, payload });
  const sent = await post("/api/auth/request-code", { email: subject.email, purpose: "register" });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.equal(requests.at(-1)?.body.purpose, "register");
  const credentials = { username: "review-user", password: "local-test-password" };
  const registered = await post("/api/auth/register", { ...credentials, code: "123456", challengeId: sent.json().challengeId });
  assert.equal(registered.statusCode, 200, registered.body);
  assert.match(String(registered.headers["set-cookie"]), /HttpOnly/);

  const login = await post("/api/auth/password/login", credentials);
  assert.equal(login.statusCode, 200, login.body);
  assert.equal(login.json().user.workspaceId, registered.json().user.workspaceId);
  assert.notEqual(login.json().clientSessionId, registered.json().clientSessionId);
  assert.notEqual(cookieFromSetCookie(login.headers["set-cookie"]), cookieFromSetCookie(registered.headers["set-cookie"]));
  assert.equal((await post("/api/auth/password/login", credentials, {})).statusCode, 403);
});

test("Apple web callback requires the initiating browser state and the exact configured redirect", async t => {
  const origin = "https://identity.test";
  const redirectURI = origin + "/api/auth/apple/web/callback";
  const webClient = "cn.agentfleets.web.test";
  const challengeId = randomUUID();
  const requests: Array<Record<string, unknown>> = [];
  const service = createServer(async (req, res) => {
    let raw = "";
    for await (const bytes of req) raw += bytes;
    requests.push(JSON.parse(raw));
    res.setHeader("content-type", "application/json");
    const output = req.url?.endsWith("apple-challenge")
      ? { challengeId, nonce: "a".repeat(64), expiresIn: 300 }
      : { user: { id: randomUUID(), email: "apple@example.com" }, appleUserId: "verified-apple-subject" };
    res.end(JSON.stringify(output));
  });
  await new Promise<void>(resolve => service.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => service.close(() => resolve())));
  const port = (service.address() as { port: number }).port;
  const config = loadConfig({ PUBLIC_ORIGIN: origin, DJANGO_AUTH_URL: `http://127.0.0.1:${port}`,
    DJANGO_AUTH_SERVICE_TOKEN: "s".repeat(48), ADMIN_EMAIL: "owner@example.com", LOG_LEVEL: "silent",
    APPLE_WEB_CLIENT_ID: webClient, APPLE_WEB_REDIRECT_URI: redirectURI });
  config.databasePath = ":memory:";
  const { app } = await buildControlPlane(config);
  t.after(() => app.close());

  const initiated = await app.inject("/api/auth/apple/web/start");
  assert.equal(initiated.statusCode, 302, initiated.body);
  const authorize = new URL(initiated.headers.location!);
  assert.equal(authorize.origin, "https://appleid.apple.com");
  assert.equal(authorize.searchParams.get("client_id"), webClient);
  assert.equal(authorize.searchParams.get("redirect_uri"), redirectURI);
  assert.match(String(initiated.headers["set-cookie"]), /^__Host-.*Path=\/.*HttpOnly.*Secure.*SameSite=None/i);
  const cookie = cookieFromSetCookie(initiated.headers["set-cookie"]);
  const state = authorize.searchParams.get("state")!;
  const callback = (state: string, cookie?: string) => app.inject({
    method: "POST", url: "/api/auth/apple/web/callback",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) },
    payload: new URLSearchParams({ state, id_token: "fixture-id-token", code: "fixture-code" }).toString(),
  });
  assert.equal((await callback(state)).headers.location, "/?appleLogin=failed");
  assert.equal((await callback("unrelated-state", cookie)).headers.location, "/?appleLogin=failed");
  assert.equal(requests.length, 1);
  const completed = await callback(state, cookie);
  assert.equal(completed.statusCode, 303, completed.body);
  assert.equal(completed.headers.location, "/");
  assert.match(String(completed.headers["set-cookie"]), /SameSite=Strict/);
  assert.equal(requests.at(-1)?.challengeId, challengeId);
  assert.equal(requests.at(-1)?.redirectURI, redirectURI);
});
