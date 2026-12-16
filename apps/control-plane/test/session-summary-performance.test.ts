import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import { ControlPlaneDatabase } from "./database-fixture.js";
import { loadConfig } from "../src/config.js";
import { compactSessionCatalogs, RegistryService } from "../src/registry.js";
import { UsageService } from "../src/usage.js";

const config = () => loadConfig({ AUTH_MODE: "password", ADMIN_EMAIL: "summary@example.test", ADMIN_PASSWORD: randomUUID(), DATABASE_PATH: ":memory:", PUBLIC_ORIGIN: "http://summary.test", COOKIE_SECURE: "false" });

test("session summaries use indexed message and terminal timestamps and preserve event-time ordering across migration", t => {
  const directory = mkdtempSync(join(tmpdir(), "session-summary-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "db.sqlite");
  let db = new ControlPlaneDatabase(path);
  t.after(() => db.close());
  const settings = config();
  const { workspaceId, userId } = db.bootstrap(settings);
  const at = new Date().toISOString();
  const principal = { workspaceId, userId, clientSessionId: "test-client", email: "summary@example.test", csrfHash: "", expiresAt: at };
  db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,created_at,updated_at)
    VALUES('m',?,'key','fingerprint','host','linux','6','x64',?,?)`, workspaceId, at, at);
  db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at)
    VALUES('p',?,'m','external','project','/work','identity',?,?)`, workspaceId, at, at);
  for (const id of ["history", "empty"]) {
    db.run(`INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,created_at,updated_at)
      VALUES(?,?,'m','p',?,1,'idle','live',?,?)`, id, workspaceId, id, at, at);
    db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,created_at) VALUES(?,?,'m','p',?)", `segment-${id}`, id, at);
  }
  const insert = db.sqlite.prepare(`INSERT INTO durable_events(event_id,payload_hash,source_kind,workspace_id,logical_session_id,execution_segment_id,machine_id,project_id,session_seq,projection_epoch,type,schema_version,occurred_at,received_at,payload_state)
    VALUES(?,'hash','agent',?,'history','segment-history','m','p',?,1,?,'1',?,?,'suppressed')`);
  db.transaction(() => {
    for (let i = 1; i <= 1_000; i++) insert.run(`event-${i}`, workspaceId, i, "item.output.delta", "2026-10-22T12:00:00.000Z", at);
    insert.run("message", workspaceId, 1_004, "item.completed", "2026-10-22T13:00:00.000Z", at);
    insert.run("new-message", workspaceId, 1_005, "item.started", "2026-10-22T14:00:00.000Z", at);
    insert.run("old-message-replay", workspaceId, 1_006, "item.completed", "2026-10-19T13:00:00.000Z", at);
    insert.run("metadata", workspaceId, 1_007, "thread.updated", "2026-10-23T13:00:00.000Z", at);
    // A late replay of an older terminal event must not replace the latest time.
    insert.run("completed", workspaceId, 1_001, "turn.completed", "2026-10-20T12:00:00.000Z", at);
    insert.run("interrupted", workspaceId, 1_002, "turn.interrupted", "2026-10-21T12:00:00.000Z", at);
    insert.run("failed-replay", workspaceId, 1_003, "turn.failed", "2026-10-19T12:00:00.000Z", at);
  });
  // Exercise an actual v70 -> v71 upgrade with existing event history.
  db.sqlite.exec("DROP INDEX durable_events_terminal_time_idx; DROP INDEX durable_events_message_time_idx; PRAGMA user_version=70");
  db.close();
  db = new ControlPlaneDatabase(path);
  assert.equal(db.get<{ user_version: number }>("PRAGMA user_version")?.user_version, 76);
  const originalGet = db.get.bind(db);
  let summarySql = "";
  t.mock.method(db, "get", (sql: string, ...values: SQLInputValue[]) => {
    if (sql.includes("AS last_turn_ended_at")) summarySql = sql;
    return originalGet(sql, ...values);
  });
  const registry = new RegistryService(db, settings);
  assert.equal(registry.getSession(principal, "history").lastTurnEndedAt, "2026-10-21T12:00:00.000Z");
  assert.equal(registry.getSession(principal, "empty").lastTurnEndedAt, null);
  assert.equal(registry.getSession(principal, "history").lastMessageAt, "2026-10-22T14:00:00.000Z");
  assert.equal(registry.getSession(principal, "empty").lastMessageAt, null);
  db.run("UPDATE logical_sessions SET updated_at=? WHERE logical_session_id='history'", "2026-11-08T00:00:00.000Z");
  assert.equal(registry.getSession(principal, "history").lastMessageAt, "2026-10-22T14:00:00.000Z");
  const plan = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${summarySql}`, "history", workspaceId);
  assert.ok(plan.some(row => row.detail.includes("durable_events_terminal_time_idx")), JSON.stringify(plan));
  assert.ok(plan.some(row => row.detail.includes("durable_events_message_time_idx")), JSON.stringify(plan));
  assert.equal(db.get<{ total: number }>("SELECT count(*) AS total FROM durable_events")?.total, 1_007);
  db.run("DELETE FROM durable_events WHERE event_id='interrupted'");
  assert.equal(registry.getSession(principal, "history").lastTurnEndedAt, "2026-10-20T12:00:00.000Z");
  assert.throws(() => registry.getSession({ ...principal, workspaceId: "other-workspace" }, "history"), /not found/);
});

test("summary pages match individual reads across batches, project conflicts, usage and expiring leases", t => {
  const db = new ControlPlaneDatabase(":memory:"); t.after(() => db.close());
  const settings = config(), owner = db.bootstrap(settings), at = new Date().toISOString();
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const principal = { ...owner, clientSessionId:"browser", email:settings.adminEmail, csrfHash:"", expiresAt:future };
  db.transaction(() => {
    db.run("INSERT INTO client_sessions(client_session_id,workspace_id,user_id,token_hash,csrf_hash,created_at,last_seen_at,expires_at) VALUES('browser',?,?,'token','csrf',?,?,?)",owner.workspaceId,owner.userId,at,at,future);
    db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,reachability,compatibility,last_heartbeat_at,created_at,updated_at)
      VALUES('m',?,'key','fingerprint','host','linux','6','x64','online','compatible',?,?,?)`,owner.workspaceId,at,at,at);
    for (const id of ["p0","p1"]) db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at)
      VALUES(?,?,'m',?,?,?,?,?,?)`,id,owner.workspaceId,id,id,"/"+id,id,at,at);
    for (let i=0;i<40;i++) {
      const id="s"+String(i).padStart(2,"0"), project="p"+(i%2);
      db.run(`INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,active_turn_id,created_at,updated_at)
        VALUES(?,?,'m',?,?,1,?,'live',?,?,?)`,id,owner.workspaceId,project,id,i===0?"running":"idle",i===0?"turn":null,at,at);
      db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,native_thread_id,created_at) VALUES(?,?,'m',?,?,?)","e"+id,id,project,"native-"+id,at);
    }
    db.run(`INSERT INTO durable_events(event_id,payload_hash,source_kind,workspace_id,logical_session_id,execution_segment_id,machine_id,project_id,session_seq,projection_epoch,type,schema_version,occurred_at,received_at,payload_state)
      VALUES('message','hash','agent',?,'s01','es01','m','p1',1,1,'item.completed','1',?,?,'suppressed')`, owner.workspaceId, "2026-11-08T12:00:00.000Z", at);
    for (const [id,expires] of [["s03",future],["s05","2000-01-01T00:00:00.000Z"]]) db.run(`INSERT INTO control_leases(control_lease_id,logical_session_id,holder_client_session_id,version,state,acquired_at,renewed_at,expires_at)
      VALUES(?,?,'browser',1,'active',?,?,?)`,"lease-"+id,id!,at,at,expires!);
    db.run("UPDATE machines SET codex_catalog_json=? WHERE machine_id='m'",JSON.stringify({
      models:[], modes:["plan"], plugins:[{pluginId:"notes", pluginName:"Notes"}], fetchedAt:at,
    }));
    const usage = new UsageService(db);
    usage.quota("m",{observedAt:at,windows:[{bucket:"codex",window:"secondary",usedPercent:10,windowMinutes:10080,resetsAt:Math.floor(Date.now()/1000)+86400}]});
    const total={inputTokens:10,outputTokens:5,cachedInputTokens:2,reasoningOutputTokens:0,totalTokens:15};
    usage.record({logicalSessionId:"s01",nativeThreadId:"native-s01",appServerEpoch:"epoch",occurredAt:at,payload:{usage:{total,last:total}}});
  });
  const registry = new RegistryService(db,settings), page = registry.listSessionsPage(principal,{limit:40});
  assert.equal(page.total,40); assert.equal(page.items.length,40);
  assert.deepEqual(page.items,page.items.map(row => registry.getSession(principal,row.logicalSessionId)));
  const packed = compactSessionCatalogs(page.items);
  assert.equal(packed.sessionCatalogs.length,1);
  assert.deepEqual(packed.items.map(row => {
    const {catalogIndex,...rest} = row as typeof row & {catalogIndex:number};
    return {...rest,...packed.sessionCatalogs[catalogIndex]};
  }),page.items);

  const rows = new Map(page.items.map(row => [row.logicalSessionId,row]));
  assert.equal(rows.get("s01")!.weeklyTokens,15);
  assert.equal(rows.get("s01")!.lastMessageAt,"2026-11-08T12:00:00.000Z");
  assert.equal(rows.get("s00")!.lastMessageAt,null);
  if (db.backend === "postgresql") assert.ok(db.get("SELECT 1 FROM pg_indexes WHERE schemaname=current_schema() AND indexname='durable_events_message_time_idx'"));
  assert.equal(rows.get("s01")!.actions.start.allowed,true);
  assert.equal(rows.get("s02")!.actions.start.reasonCode,"PROJECT_TURN_RESERVED");
  assert.equal(rows.get("s03")!.controlLease?.isMine,true);
  assert.equal(rows.get("s05")!.controlLease,null);
  assert.equal(db.get<{state:string}>("SELECT state FROM control_leases WHERE control_lease_id='lease-s05'")!.state,"expired");
  assert.equal(db.get<{n:number}>("SELECT count(*) AS n FROM audit_entries WHERE action='control_lease.expire'")!.n,1);
});
