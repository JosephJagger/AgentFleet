import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildControlPlane } from "./server-fixture.js";
import { loadConfig } from "../src/config.js";
import { AuthService } from "../src/auth.js";
import { RegistryService } from "../src/registry.js";
import { totp } from "../src/panel-totp.js";
test("HTTP binding, CSRF, unbound redirect and workspace isolation", async (t) => {
  const config = {
    ...loadConfig({
      AUTH_MODE: "password",
      ADMIN_EMAIL: "archive@test.invalid",
      ADMIN_PASSWORD: "test-admin-password-long",
      PUBLIC_ORIGIN: "http://archive.test",
      COOKIE_SECURE: "false",
      LOG_LEVEL: "silent",
    }),
    databasePath: ":memory:",
  };
  const { app, db } = await buildControlPlane(config);
  t.after(() => app.close());
  const auth = new AuthService(db, config),
    owner = auth.login(
      config.adminEmail,
      config.adminPassword,
      "127.0.0.1",
      "test",
    ),
    other = auth.loginVerifiedIdentity(
      { id: randomUUID(), email: "other@test.invalid" },
      "127.0.0.1",
      "test",
    );
  const headers = (who = owner) => ({
    cookie: `${config.cookieName}=${who.sessionToken}`,
    origin: config.publicOrigin,
    "x-csrf-token": who.csrfToken,
  });
  const at = new Date().toISOString();
  db.run(
    `INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,reachability,compatibility,created_at,updated_at) VALUES('m',?,'key','fp','Host','linux','24','x64','0.30.150','online','compatible',?,?)`,
    owner.principal.workspaceId,
    at,
    at,
  );
  db.run(
    `INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at) VALUES('p',?,'m','p','Project','/opt/project','hash',?,?)`,
    owner.principal.workspaceId,
    at,
    at,
  );
  db.run("UPDATE machines SET last_heartbeat_at=?", at);
  const session = new RegistryService(db, config).createSession(
    owner.principal,
    "m",
    "p",
    "Session",
  );
  assert.equal(
    (await app.inject({ method: "GET", url: "/api/archives" })).statusCode,
    401,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/settings/totp/begin",
        headers: { cookie: headers().cookie },
        payload: {},
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: "/api/projects/p/delete-preview",
        headers: headers(other),
      })
    ).statusCode,
    404,
  );
  const unbound = await app.inject({
    method: "POST",
    url: "/api/projects/p/archive",
    headers: headers(),
    payload: { requestId: randomUUID(), version: "v", code: "123456" },
  });
  assert.equal(unbound.statusCode, 403);
  assert.equal(unbound.json().error.code, "TOTP_REQUIRED");
  const start = await app.inject({
    method: "POST",
    url: "/api/settings/totp/begin",
    headers: headers(),
    payload: {},
  });
  assert.equal(start.statusCode, 200);
  assert.equal(start.headers["cache-control"], "no-store");
  const setup = start.json();
  const confirmation = await app.inject({
    method: "POST",
    url: "/api/settings/totp/confirm",
    headers: headers(),
    payload: {
      id: setup.id,
      code: totp(setup.secret, Math.floor(Date.now() / 30000)),
    },
  });
  assert.equal(confirmation.statusCode, 200);
  assert.equal(confirmation.json().recoveryCodes.length, 10);
  const status = await app.inject({
    method: "GET",
    url: "/api/settings/totp/status",
    headers: headers(),
  });
  assert.deepEqual(status.json(), { bound: true, recoveryCodesRemaining: 10 });
  const preview = (
    await app.inject({
      method: "GET",
      url: "/api/projects/p/delete-preview",
      headers: headers(),
    })
  ).json();
  const input = {
    requestId: randomUUID(),
    version: preview.version,
    code: totp(setup.secret, Math.floor(Date.now() / 30000) + 1),
  };
  const archive = await app.inject({
    method: "POST",
    url: "/api/projects/p/archive",
    headers: headers(),
    payload: input,
  });
  assert.equal(archive.statusCode, 200, archive.body);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/p/archive",
        headers: headers(),
        payload: input,
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `/api/sessions/${session.logicalSessionId}/control-lease`,
        headers: headers(),
        payload: {},
      })
    ).statusCode,
    409,
  );
  const list = await app.inject({
    method: "GET",
    url: "/api/archives?kind=project",
    headers: headers(),
  });
  assert.equal(list.json().items.length, 1);
  const empty = await app.inject({
    method: "GET",
    url: "/api/archives?kind=project",
    headers: headers(other),
  });
  assert.equal(empty.json().items.length, 0);
});
