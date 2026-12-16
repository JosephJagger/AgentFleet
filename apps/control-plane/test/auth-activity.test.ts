import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AuthService } from "../src/auth.js";
import { loadConfig } from "../src/config.js";
import { ControlPlaneDatabase } from "./database-fixture.js";

test("bursts still check every credential but only touch stale activity once", t => {
  const db = new ControlPlaneDatabase(":memory:");
  t.after(() => db.close());
  const password = randomUUID();
  const config = loadConfig({ AUTH_MODE: "password", ADMIN_EMAIL: "activity@example.test",
    ADMIN_PASSWORD: password, PUBLIC_ORIGIN: "http://test.local", COOKIE_SECURE: "false" });
  db.bootstrap(config);
  const auth = new AuthService(db, config);
  const { principal, sessionToken } = auth.login("activity@example.test", password, "127.0.0.1", "test");
  const { clientSessionId: id } = principal;
  db.run("UPDATE client_sessions SET last_seen_at=? WHERE client_session_id=?", new Date(Date.now()-61_000).toISOString(), id);
  const reads = t.mock.method(db, "get");
  const writes = t.mock.method(db, "run");
  for (let i=0; i<100; i++) assert.equal(auth.authenticateToken(sessionToken).clientSessionId, id);
  assert.equal(reads.mock.callCount(), 100);
  assert.equal(writes.mock.callCount(), 1);
  const past = new Date(0).toISOString();
  db.run("UPDATE users SET disabled_at=? WHERE user_id=?", past, principal.userId);
  assert.throws(() => auth.authenticateToken(sessionToken), /expired or revoked/);
  db.run("UPDATE users SET disabled_at=NULL WHERE user_id=?", principal.userId);
  db.run("UPDATE client_sessions SET expires_at=? WHERE client_session_id=?", past, id);
  assert.throws(() => auth.authenticateToken(sessionToken), /expired or revoked/);
  db.run("UPDATE client_sessions SET expires_at=?,revoked_at=? WHERE client_session_id=?", principal.expiresAt, past, id);
  assert.throws(() => auth.authenticateToken(sessionToken), /expired or revoked/);
});
