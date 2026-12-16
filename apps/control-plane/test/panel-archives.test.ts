import { ScheduledTasksService } from "../src/scheduled-tasks.js";
import { payloadHash } from "../src/crypto.js";
import { rejectInsert } from "./database-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ControlPlaneDatabase } from "./database-fixture.js";
import { loadConfig } from "../src/config.js";
import { AuthService } from "../src/auth.js";
import { RegistryService } from "../src/registry.js";
import { CoordinationService } from "../src/coordination.js";
import { PanelTotp, base32, totp } from "../src/panel-totp.js";
import { PanelArchives } from "../src/panel-archives.js";
import { PROVIDER_IDS } from "../src/provider-catalog.js";
import { assertPanelAccess } from "../src/panel-visibility.js";
import { projectCatalog } from "../src/project-catalog.js";
function fixture() {
  const config = {
    ...loadConfig({
      AUTH_MODE: "password",
      ADMIN_EMAIL: "archive@test.invalid",
      ADMIN_PASSWORD: "fixture-password",
      PUBLIC_ORIGIN: "http://fixture.test",
      COOKIE_SECURE: "false",
      LOG_LEVEL: "silent",
    }),
    databasePath: ":memory:",
  };
  const db = new ControlPlaneDatabase(":memory:");
  const { workspaceId } = db.bootstrap(config);
  const auth = new AuthService(db, config),
    p = auth.servicePrincipal("archive-fixture");
  const registry = new RegistryService(db, config),
    coordination = new CoordinationService(db, config);
  let now = 1800000000000;
  const security = new PanelTotp(db, ":memory:", () => now),
    archives = new PanelArchives(db, security, coordination);
  const enrollment = security.begin(p, {});
  const recovery = security.confirm(p, {
    id: enrollment.id,
    code: totp(enrollment.secret, Math.floor(now / 30000)),
  });
  const code = () => {
    now += 30000;
    return totp(enrollment.secret, Math.floor(now / 30000));
  };
  const at = new Date().toISOString();
  for (const provider of PROVIDER_IDS) {
    db.run(
      `INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,reachability,compatibility,command_types_json,last_heartbeat_at,created_at,updated_at,discovery_json) VALUES(?,?,?,?,?,'linux','24','x64','0.30.150','online','compatible','["turn.start"]',?,?,?,?)`,
      provider,
      workspaceId,
      provider,
      provider,
      provider,
      at,
      at,
      at,
      JSON.stringify({
        agentRuntimes: Object.fromEntries(
          PROVIDER_IDS.map((id) => [
            id,
            { installed: true, state: "ready", capabilities: { create: true } },
          ]),
        ),
      }),
    );
    db.run(
      `INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,provider,created_at,last_reported_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      provider,
      workspaceId,
      provider,
      provider,
      provider,
      "/opt/project",
      provider,
      provider,
      at,
      at,
    );
  }
  const session = (provider: string, title = "fixture") => {
    if (provider !== "cursor") return registry.createSession(p, provider, provider, title);
    // Seed a historical session while keeping the ban on new Cursor sessions under test.
    assert.throws(() => registry.createSession(p, provider, provider, title), { code: "CURSOR_RUNTIME_RETIRED" });
    db.run("UPDATE projects SET provider='grok' WHERE project_id='cursor'");
    try {
      return registry.createSession(p, provider, provider, title);
    } finally {
      db.run("UPDATE projects SET provider='cursor' WHERE project_id='cursor'");
    }
  };
  const mutate = (
    kind: "project" | "session",
    id: string,
    action: "archive" | "restore" | "delete",
  ) => {
    const preview = archives.preview(p, kind, id);
    return archives.mutate(p, kind, id, action, {
      version: preview.version,
      name: preview.name,
      code: code(),
      requestId: randomUUID(),
    });
  };
  return {
    db,
    p,
    auth,
    registry,
    coordination,
    security,
    archives,
    enrollment,
    recovery,
    code,
    session,
    mutate,
    advance: (ms: number) => (now += ms),
    now: () => now,
    close: () => db.close(),
  };
}
test("TOTP SHA1 matches RFC 6238 truncated to six digits", () => {
  const key = base32(Buffer.from("12345678901234567890"));
  for (const [time, expected] of [
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ] as const)
    assert.equal(totp(key, Math.floor(time / 30)), expected);
});
test("all registered providers archive and restore projects and sessions without native operations", (t) => {
  const f = fixture();
  t.after(f.close);
  for (const provider of PROVIDER_IDS) {
    const a = f.session(provider, "A"),
      b = f.session(provider, "B");
    f.mutate("session", a.logicalSessionId, "archive");
    assert.equal(
      f.registry.listSessionsPage(f.p, { projectId: provider, limit: 100 })
        .items.length,
      1,
    );
    f.mutate("project", provider, "archive");
    assert.equal(
      f.registry.listProjects(f.p).some((p) => p.projectId === provider),
      false,
    );
    assert.equal(
      projectCatalog(f.db, f.p, { limit: 100 }).items.some(
        (p) => p.projectId === provider,
      ),
      false,
    );
    assert.equal(
      f.registry.listSessionsPage(f.p, { projectId: provider, limit: 100 })
        .total,
      0,
    );
    assert.throws(
      () => f.registry.createSession(f.p, provider, provider, "blocked"),
      /恢复/,
    );
    assert.throws(
      () => f.mutate("session", b.logicalSessionId, "restore"),
      /先恢复所属项目/,
    );
    f.mutate("project", provider, "restore");
    assert.equal(
      f.registry.listSessionsPage(f.p, { projectId: provider, limit: 100 })
        .total,
      1,
    );
    f.mutate("session", a.logicalSessionId, "restore");
    assert.equal(
      f.registry.listSessionsPage(f.p, { projectId: provider, limit: 100 })
        .total,
      2,
    );
  }
  assert.equal(
    f.db.get<{ n: number }>("SELECT count(*) AS n FROM commands")!.n,
    0,
  );
});
test("binding refresh, expiry, replay, rate limit and one-time recovery", (t) => {
  const f = fixture();
  t.after(f.close);
  const used = f.code();
  assert.equal(
    f.security.verified(f.p, used, () => 42),
    42,
  );
  assert.throws(() => f.security.verified(f.p, used, () => 0), /已使用/);
  for (let i = 0; i < 4; i++)
    assert.throws(() => f.security.verified(f.p, "invalid", () => 0));
  assert.throws(() => f.security.verified(f.p, f.code(), () => 0), /5 分钟/);
  f.advance(300001);
  const first = f.security.begin(f.p, { code: f.code() }),
    second = f.security.begin(f.p, { pendingId: first.id });
  assert.throws(
    () =>
      f.security.confirm(f.p, {
        id: first.id,
        code: totp(first.secret, Math.floor(f.now() / 30000)),
      }),
    /失效/,
  );
  f.advance(600001);
  assert.throws(
    () => f.security.confirm(f.p, { id: second.id, code: "123456" }),
    /失效/,
  );
  const recovered = f.security.begin(f.p, {
    recoveryCode: f.recovery.recoveryCodes[0],
  });
  assert.throws(
    () => f.security.begin(f.p, { recoveryCode: f.recovery.recoveryCodes[0] }),
    /错误/,
  );
  const result = f.security.confirm(f.p, {
    id: recovered.id,
    code: totp(recovered.secret, Math.floor(f.now() / 30000)),
  });
  assert.equal(result.recoveryCodes.length, 10);
  assert.throws(() => f.security.verified(f.p, f.code(), () => 0));
  const raw = JSON.stringify(f.db.all("SELECT * FROM panel_totp"));
  assert.ok(!raw.includes(recovered.secret));
  assert.ok(
    !JSON.stringify(f.db.all("SELECT * FROM panel_recovery_codes")).includes(
      result.recoveryCodes[0]!,
    ),
  );
});
test("busy states, workspace boundaries, optimistic version and idempotent retries", (t) => {
  const f = fixture();
  t.after(f.close);
  const s = f.session("codex");
  assert.throws(
    () =>
      f.archives.preview(
        { ...f.p, workspaceId: "other" },
        "session",
        s.logicalSessionId,
      ),
    /不存在/,
  );
  for (const state of ["running", "awaiting_approval", "unknown"]) {
    f.db.run(
      "UPDATE logical_sessions SET execution_state=? WHERE logical_session_id=?",
      state,
      s.logicalSessionId,
    );
    assert.throws(() => f.mutate("project", "codex", "archive"), /状态不明确/);
  }
  f.db.run(
    "UPDATE logical_sessions SET execution_state='idle' WHERE logical_session_id=?",
    s.logicalSessionId,
  );
  const preview = f.archives.preview(f.p, "session", s.logicalSessionId),
    input = {
      version: preview.version,
      requestId: randomUUID(),
      code: f.code(),
    };
  const first = f.archives.mutate(
    f.p,
    "session",
    s.logicalSessionId,
    "archive",
    input,
  );
  assert.deepEqual(
    f.archives.mutate(f.p, "session", s.logicalSessionId, "archive", input),
    first,
  );
  assert.throws(
    () =>
      f.archives.mutate(f.p, "session", s.logicalSessionId, "restore", {
        ...input,
        requestId: randomUUID(),
        code: f.code(),
      }),
    /状态已变化/,
  );
  assert.throws(
    () => assertPanelAccess(f.db, f.p, "session", s.logicalSessionId),
    /恢复/,
  );
  assert.doesNotThrow(() =>
    assertPanelAccess(f.db, f.p, "session", s.logicalSessionId, true),
  );
});
test("permanent panel deletion purges cloud content, preserves identity and excludes all reads", (t) => {
  const f = fixture();
  t.after(f.close);
  const s = f.session("grok"),
    at = new Date().toISOString();
  f.db.run(
    "INSERT INTO content_blobs VALUES('blob',?,'secret content','hash',?,'9999-01-01',NULL)",
    f.p.workspaceId,
    at,
  );
  f.db.run(
    `INSERT INTO durable_events(event_id,payload_hash,source_kind,workspace_id,logical_session_id,execution_segment_id,machine_id,project_id,session_seq,projection_epoch,type,schema_version,occurred_at,received_at,payload_ref,payload_state) VALUES('event','hash','agent',?,?,?,?,?,1,1,'item.completed','1',?,?,'blob','present')`,
    f.p.workspaceId,
    s.logicalSessionId,
    s.executionSegmentId,
    "grok",
    "grok",
    at,
    at,
  );
  f.mutate("project", "grok", "archive");
  f.mutate("project", "grok", "delete");
  assert.throws(
    () => f.registry.getSession(f.p, s.logicalSessionId),
    /永久删除/,
  );
  assert.throws(
    () => f.coordination.replayEvents(f.p, s.logicalSessionId),
    /永久删除/,
  );
  f.archives.cleanup();
  assert.equal(
    f.db.get<{ body_json: string }>(
      "SELECT body_json FROM content_blobs WHERE payload_ref='blob'",
    )!.body_json,
    "null",
  );
  assert.equal(
    f.db.get<{ cleanup_state: string }>(
      "SELECT cleanup_state FROM panel_resource_states WHERE kind='session' AND resource_id=?",
      s.logicalSessionId,
    )!.cleanup_state,
    "complete",
  );
  assert.equal(
    f.db.get<{ canonical_root: string }>(
      "SELECT canonical_root FROM projects WHERE project_id='grok'",
    )!.canonical_root,
    "/opt/project",
  );
  assert.ok(
    f.db.get(
      "SELECT 1 FROM logical_sessions WHERE logical_session_id=?",
      s.logicalSessionId,
    ),
  );
  assert.equal(
    f.registry.listSessionsPage(f.p, { projectId: "grok", limit: 100 }).total,
    0,
  );
});

test("all-agent host replay acknowledges sequence without restoring deleted content or metadata", (t) => {
  const f = fixture();
  t.after(f.close);
  for (const provider of PROVIDER_IDS) {
    const s = f.session(provider, "Preserved tombstone name"),
      at = new Date().toISOString();
    f.db.run(
      "INSERT INTO agent_connections(connection_id,machine_id,transport_generation,producer_epoch,app_server_epoch,connected_at) VALUES(?,?,1,'producer','runtime',?)",
      `conn-${provider}`,
      provider,
      at,
    );
    const connection = {
      connectionId: `conn-${provider}`,
      machineId: provider,
      workspaceId: f.p.workspaceId,
      transportGeneration: 1,
      publicKey: "",
    };
    f.mutate("session", s.logicalSessionId, "archive");
    f.mutate("session", s.logicalSessionId, "delete");
    for (const [index, type, payload] of [
      [
        1,
        "item.completed",
        {
          item: {
            type: "agentMessage",
            id: "item",
            text: "Do not store this private content",
          },
        },
      ],
      [2, "thread.updated", { title: "Do not restore this title" }],
    ] as const) {
      const event = {
        eventId: `deleted-${provider}-${index}`,
        payloadHash: payloadHash(payload),
        logicalSessionId: s.logicalSessionId,
        executionSegmentId: s.executionSegmentId,
        projectId: provider,
        producerEpoch: "producer",
        appServerEpoch: "runtime",
        hostSeq: index,
        type,
        schemaVersion: "1.0",
        occurredAt: at,
        payload,
      };
      const receipt = f.coordination.appendEvent(connection, event);
      assert.equal(receipt.ok, true);
      assert.equal(
        f.coordination.appendEvent(connection, event).ok,
        true,
        "duplicate host retry is acknowledged",
      );
      assert.equal(
        f.db.get<{ payload_state: string }>(
          "SELECT payload_state FROM durable_events WHERE event_id=?",
          event.eventId,
        )!.payload_state,
        "deleted",
      );
    }
    assert.equal(
      f.db.get<{ title: string }>(
        "SELECT title FROM logical_sessions WHERE logical_session_id=?",
        s.logicalSessionId,
      )!.title,
      "Preserved tombstone name",
    );
    assert.equal(
      f.registry.listSessionsPage(f.p, { projectId: provider, limit: 100 })
        .total,
      0,
    );
  }
  assert.equal(
    f.db.get<{ n: number }>("SELECT count(*) AS n FROM content_blobs")!.n,
    0,
  );
});

test("cleanup retries atomically and retains images shared with another session", (t) => {
  const f = fixture();
  t.after(f.close);
  const a = f.session("codex", "A"),
    b = f.session("codex", "B"),
    at = new Date().toISOString();
  f.db.run(
    "INSERT INTO cloud_images VALUES('codex','shared','data:image/png;base64,pixels',6,?,NULL)",
    at,
  );
  for (const s of [a, b]) {
    f.db.run(
      "INSERT INTO content_blobs VALUES(?,?,'private','hash',?,'9999-01-01',NULL)",
      s.logicalSessionId,
      f.p.workspaceId,
      at,
    );
    f.db.run(
      `INSERT INTO durable_events(event_id,payload_hash,source_kind,workspace_id,logical_session_id,execution_segment_id,machine_id,project_id,session_seq,projection_epoch,type,schema_version,occurred_at,received_at,payload_ref,payload_state) VALUES(?,'hash','agent',?,?,?,'codex','codex',1,1,'item.completed','1.0',?,?,?,'present')`,
      s.logicalSessionId,
      f.p.workspaceId,
      s.logicalSessionId,
      s.executionSegmentId,
      at,
      at,
      s.logicalSessionId,
    );
    f.db.run(
      "INSERT INTO cloud_image_refs VALUES('event',?,'codex','shared')",
      s.logicalSessionId,
    );
  }
  f.mutate("session", a.logicalSessionId, "archive");
  f.mutate("session", a.logicalSessionId, "delete");
  const release = rejectInsert(
    f.db,
    "content_tombstones",
    "archive_cleanup_failure",
    "simulated failure",
  );
  f.archives.cleanup();
  assert.equal(
    f.db.get<{ cleanup_state: string }>(
      "SELECT cleanup_state FROM panel_resource_states WHERE resource_id=?",
      a.logicalSessionId,
    )!.cleanup_state,
    "pending",
  );
  assert.equal(
    f.db.get<{ body_json: string }>(
      "SELECT body_json FROM content_blobs WHERE payload_ref=?",
      a.logicalSessionId,
    )!.body_json,
    "private",
  );
  release();
  f.archives.cleanup();
  assert.ok(
    f.db.get<{ data_url: string }>("SELECT data_url FROM cloud_images")!
      .data_url,
  );
  f.mutate("session", b.logicalSessionId, "archive");
  f.mutate("session", b.logicalSessionId, "delete");
  f.archives.cleanup();
  assert.equal(
    f.db.get<{ data_url: string | null }>("SELECT data_url FROM cloud_images")!
      .data_url,
    null,
  );
});

test("archiving pauses schedules, restoration leaves them paused, and pending work blocks archiving", (t) => {
  const f = fixture();
  t.after(f.close);
  const s = f.session("codex");
  const scheduler = new ScheduledTasksService(
    f.db,
    f.registry,
    f.coordination,
    f.p,
    () => null,
    () => true,
  );
  const task = scheduler.create(f.p, {
    projectId: "codex",
    destinationSessionId: s.logicalSessionId,
    title: "Task",
    prompt: "Private task",
    timezone: "UTC",
    schedule: {
      kind: "minutes",
      everyMinutes: 60,
      startsAt: new Date(Date.now() + 3600000).toISOString(),
    },
  });
  const id = String(task.id);
  f.mutate("session", s.logicalSessionId, "archive");
  assert.equal(
    f.db.get<{ enabled: number }>(
      "SELECT enabled FROM scheduled_tasks WHERE task_id=?",
      id,
    )!.enabled,
    0,
  );
  assert.throws(() => scheduler.setEnabled(f.p, id, true), /恢复/);
  f.mutate("session", s.logicalSessionId, "restore");
  assert.equal(
    f.db.get<{ enabled: number }>(
      "SELECT enabled FROM scheduled_tasks WHERE task_id=?",
      id,
    )!.enabled,
    0,
  );
  scheduler.setEnabled(f.p, id, true);
  const at = new Date().toISOString();
  f.db.run(
    "INSERT INTO scheduled_runs(run_id,task_id,scheduled_at,status,created_at,updated_at) VALUES('pending-run',?,?,'pending',?,?)",
    id,
    at,
    at,
    at,
  );
  assert.throws(() => f.mutate("project", "codex", "archive"), /定时任务/);
});
