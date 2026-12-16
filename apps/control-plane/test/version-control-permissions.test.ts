import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildControlPlane } from "./server-fixture.js";
import { loadConfig } from "../src/config.js";
import { AuthService } from "../src/auth.js";

async function fixture(t: test.TestContext) {
  const config = { ...loadConfig({ AUTH_MODE: "password", ADMIN_EMAIL: "operator@example.test", ADMIN_PASSWORD: "isolated-version-control-password", PUBLIC_ORIGIN: "http://versions.test", COOKIE_SECURE: "false", LOG_LEVEL: "silent" }), databasePath: ":memory:" };
  const { db, app } = await buildControlPlane(config);
  t.after(() => app.close());
  const auth = new AuthService(db, config);
  const owner = auth.loginVerifiedIdentity({ id: randomUUID(), email: "owner@example.test" }, "127.0.0.1", "test");
  const other = auth.loginVerifiedIdentity({ id: randomUUID(), email: "other@example.test" }, "127.0.0.1", "test");
  const admin = auth.login(config.adminEmail, config.adminPassword, "127.0.0.1", "test");
  const headers = (credentials = owner) => ({ cookie: `${config.cookieName}=${credentials.sessionToken}`, origin: config.publicOrigin, "x-csrf-token": credentials.csrfToken });
  const profile = { source: "managed", runtimeVersion: "0.164.0", runtimeUpdateState: "awaiting_confirmation", runtimeUpdateTarget: "0.167.0", runtimeUpdateError: "previous update failed" };
  const now = new Date().toISOString();
  for (const [id, credentials] of [["host-owner", owner], ["host-other", other]] as const) {
    db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,created_at,updated_at,reachability,compatibility,capacity,last_heartbeat_at,maintenance_types_json,codex_version,codex_profile_json)
      VALUES(?,?,?, ?,?,'linux','fixture','x64',?,?,'online','compatible','idle',?,?,'0.164.0',?)`, id, credentials.principal.workspaceId, id, id, id, now, now, now, JSON.stringify(["agent.update", "provider.runtime"]), JSON.stringify(profile));
  }
  const confirm = { action: "confirm", provider: "codex", version: "0.167.0" };
  const start = (machineId: string, type: string, nativeRequest?: unknown, requestHeaders = headers(), clientMutationId = randomUUID()) => app.inject({ method: "POST", url: `/api/machines/${machineId}/operations`, headers: requestHeaders, payload: { type, nativeRequest, clientMutationId } });
  return { app, db, config, owner, other, admin, headers, confirm, start, profile };
}

test("ordinary host owners can update the connection service and confirm an exact Codex version", async t => {
  const { app, db, headers, start, confirm, owner } = await fixture(t);
  assert.equal((await app.inject({ method: "GET", url: "/api/auth/me", headers: headers() })).json().user.platformAdmin, false);
  for (const [type, request] of [["agent.update", undefined], ["provider.runtime", confirm]] as const) {
    const mutation = randomUUID();
    const response = await start("host-owner", type, request, headers(), mutation);
    assert.equal(response.statusCode, 202, response.body);
    const replay = await start("host-owner", type, request, headers(), mutation);
    assert.equal(replay.statusCode, 202, replay.body);
    assert.deepEqual(replay.json(), response.json(), "retrying the same mutation does not enqueue another operation");
    const row = db.get<{workspace_id: string; request_json: string; actor_client_session_id: string}>("SELECT workspace_id,request_json,actor_client_session_id FROM machine_operations WHERE client_mutation_id=?", mutation)!;
    assert.equal(row.workspace_id, owner.principal.workspaceId);
    assert.equal(row.actor_client_session_id, owner.principal.clientSessionId);
    if (request) assert.deepEqual(JSON.parse(row.request_json), confirm);
    db.run("UPDATE machine_operations SET state='succeeded'");
  }
  assert.equal(db.get<{n:number}>("SELECT count(*) n FROM machine_operations")!.n, 2);
});

test("host software updates remain workspace scoped, authenticated, CSRF protected and bounded", async t => {
  const { app, db, headers, start, confirm, admin } = await fixture(t);
  for (const [type, request] of [["agent.update", undefined], ["provider.runtime", confirm]] as const) {
    assert.equal((await start("host-other", type, request)).statusCode, 404);
    assert.equal((await start("host-owner", type, request, headers(admin))).statusCode, 404, "platform admin is not a cross-workspace host owner");
    assert.equal((await start("host-owner", type, request, { ...headers(), "x-csrf-token": "" })).statusCode, 403);
    assert.equal((await start("host-owner", type, request, { ...headers(), cookie: "" })).statusCode, 401);
  }
  for (const request of [{ ...confirm, version: "latest" }, { ...confirm, url: "https://invalid.test/runtime" }, { ...confirm, provider: "cursor" }]) {
    assert.equal((await start("host-owner", "provider.runtime", request)).statusCode, 400);
  }
  for (const type of ["agent.update", "provider.runtime"]) {
    db.run("UPDATE machines SET reachability='offline' WHERE machine_id='host-owner'");
    assert.equal((await start("host-owner", type, type === "provider.runtime" ? confirm : undefined)).statusCode, 409);
    db.run("UPDATE machines SET reachability='online',maintenance_types_json='[]' WHERE machine_id='host-owner'");
    assert.equal((await start("host-owner", type, type === "provider.runtime" ? confirm : undefined)).statusCode, 409);
    db.run("UPDATE machines SET maintenance_types_json=? WHERE machine_id='host-owner'", JSON.stringify(["agent.update", "provider.runtime"]));
  }
  assert.equal(db.get<{n:number}>("SELECT count(*) n FROM machine_operations")!.n, 0, "rejected requests enqueue no host operations");
  for (const url of ["/api/release", "/api/runtime-release"]) assert.equal((await app.inject({ method: "GET", url, headers: headers() })).statusCode, 403);
  for (const action of ["check", "pause", "resume", "rollback"]) assert.equal((await app.inject({ method: "POST", url: "/api/runtime-release/control", headers: headers(), payload: { action } })).statusCode, 403, action);
});

test("ordinary owners see their Codex rollout status, but cannot see another workspace's hosts", async t => {
  const { app, headers, profile, admin } = await fixture(t);
  for (const url of ["/api/dashboard", "/api/machines", "/api/machines/host-owner"]) {
    const response = await app.inject({ method: "GET", url, headers: headers() });
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    const machine = url === "/api/machines/host-owner" ? body : body.machines[0];
    assert.equal(machine.codexVersion, "0.164.0");
    assert.deepEqual(machine.codexProfile, profile);
    assert.equal(JSON.stringify(body).includes("host-other"), false);
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/machines/host-other", headers: headers() })).statusCode, 404);
  const dashboard = (await app.inject({ method: "GET", url: "/api/dashboard", headers: headers() })).json();
  const adminDashboard = (await app.inject({ method: "GET", url: "/api/dashboard", headers: headers(admin) })).json();
  assert.deepEqual(dashboard.compatibilityProfile, adminDashboard.compatibilityProfile, "all owners see the same verified compatibility target");
});

test('ordinary owners can request native Antigravity upgrades only on supported own hosts',async t=>{
 const {db,start,headers,admin}=await fixture(t);
 const request={action:'update-native',provider:'antigravity',expectedVersion:'1.5.9'};
 db.run("UPDATE machines SET agent_version='0.30.186',discovery_json=?",JSON.stringify({agentRuntimes:{antigravity:{installed:true,version:'1.5.9'}}}));
 assert.equal((await start('host-other','provider.runtime',request)).statusCode,404);
 assert.equal((await start('host-owner','provider.runtime',request,headers(admin))).statusCode,404);
 assert.equal((await start('host-owner','provider.runtime',request,{...headers(),'x-csrf-token':''})).statusCode,403);
 const mutation=randomUUID();const response=await start('host-owner','provider.runtime',request,headers(),mutation);
 assert.equal(response.statusCode,202,response.body);
 assert.deepEqual((await start('host-owner','provider.runtime',request,headers(),mutation)).json(),response.json());
 assert.equal((await start('host-owner','provider.runtime',request)).statusCode,409,'coalesce concurrent update attempts');
 db.run("UPDATE machine_operations SET state='succeeded'");
 for(const state of ['old','offline','missing','changed']){
  db.run("UPDATE machines SET agent_version=?,reachability=?,discovery_json=? WHERE machine_id='host-owner'",state==='old'?'0.30.185':'0.30.186',state==='offline'?'offline':'online',JSON.stringify({agentRuntimes:{antigravity:{installed:state!=='missing',version:state==='changed'?'1.5.10':'1.5.9'}}}));
  assert.equal((await start('host-owner','provider.runtime',request)).statusCode,409,state);
 }
 assert.equal(db.get<{n:number}>("SELECT count(*) n FROM machine_operations")!.n,1);
});
