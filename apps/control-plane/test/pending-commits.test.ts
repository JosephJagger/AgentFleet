import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { ControlPlaneDatabase } from "./database-fixture.js";
import { loadConfig } from "../src/config.js";
import type { Principal } from "../src/auth.js";
import { RegistryService } from "../src/registry.js";
import { directoryReminderSettings, setDirectoryReminderEnabled, dismissPendingCommit, pendingCommits, parseWorkspaceGitStatus } from "../src/pending-commits.js";

function fixture(t: test.TestContext, path = ":memory:") {
  const db = new ControlPlaneDatabase(path); t.after(() => db.close());
  const config = loadConfig({ AUTH_MODE: "password", ADMIN_EMAIL: "pending@example.test", ADMIN_PASSWORD: randomUUID(), DATABASE_PATH: ":memory:", PUBLIC_ORIGIN: "http://test.local", COOKIE_SECURE: "false" });
  const { workspaceId, userId } = db.bootstrap(config);
  const at = new Date().toISOString();
  db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,identity_state,security_state,reachability,compatibility,capacity,created_at,updated_at) VALUES('m',?,'k','f','host','linux','6','x64','1','active','normal','online','compatible','idle',?,?)`, workspaceId, at, at);
  const add = (id: string, root: string, provider = "codex", state = "completed", updated = at) => {
    db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at,provider) VALUES(?,?,'m',?,?,?,?,?,?,?)`, id, workspaceId, id, id, root, id, at, at, provider);
    db.run(`INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,created_at,updated_at) VALUES(?,?,'m',?,?,1,?,'live',?,?)`, id, workspaceId, id, `task ${id}`, state, at, updated);
  };
  const report = (entries: unknown[]) => db.run("UPDATE machines SET discovery_json=? WHERE machine_id='m'", JSON.stringify({ workspaceGitStatus: entries }));
  const status = (root: string, dirty = true, checkedAt = at) => ({ cwd: root, root, dirty, checkedAt, fingerprintVersion:2 });
  const principal = { workspaceId, userId, clientSessionId: "test" } as Principal;
  return { db, add, report, status, principal, at, registry: new RegistryService(db, config) };
}

test("main and worktree reminders are separate, providers in one directory are deduplicated and scoped", t => {
  const { db, add, report, status, principal, at } = fixture(t);
  add("old", "/repo", "codex", "completed", "2020-01-01T00:00:00Z"); add("recent", "/repo", "claude"); add("lane", "/lane");
  report([status("/repo"), status("/lane")]);
  assert.deepEqual(pendingCommits(db, principal, Date.parse(at)).map(r => r.path).sort(), ["/lane", "/repo"]);
  assert.equal(pendingCommits(db, { ...principal, workspaceId: "another" }).length, 0);
  add("running", "/repo", "grok", "running");
  assert.deepEqual(pendingCommits(db, principal, Date.parse(at)).map(r => r.path), ["/lane"]);
});

test("clean, stale and offline directories are hidden; session lifecycle does not own directory reminders", t => {
  const { db, add, report, status, principal, at } = fixture(t); add("s", "/repo");
  report([status("/repo", false)]); assert.equal(pendingCommits(db, principal).length, 0);
  report([status("/repo", true, "2020-01-01T00:00:00Z")]); assert.equal(pendingCommits(db, principal).length, 0);
  report([status("/repo")]); assert.equal(pendingCommits(db, principal, Date.parse(at)).length, 1);
  db.run("UPDATE machines SET reachability='offline'"); assert.equal(pendingCommits(db, principal).length, 0);
  db.run("UPDATE machines SET reachability='online'");
  db.run("UPDATE logical_sessions SET runtime_settings_json=?", JSON.stringify({ archived: true })); assert.equal(pendingCommits(db, principal).length, 1);
  db.run("UPDATE logical_sessions SET runtime_settings_json=NULL,deleted_at=?", at); assert.equal(pendingCommits(db, principal).length, 1);
});

test("idle directories do not need a completed session and the newest directory sample wins", t => {
  const { db, add, report, status, principal, at } = fixture(t);
  add("done", "/repo"); add("idle", "/new", "claude", "idle");
  report([status("/repo"), status("/new"), { ...status("/repo", false, new Date(Date.parse(at) + 1).toISOString()), cwd: "/repo/subdir" }]);
  assert.deepEqual(pendingCommits(db, principal, Date.parse(at)).map(r=>r.path), ["/new"]);
  assert.deepEqual(parseWorkspaceGitStatus([null, {}, { cwd: "/repo", root: "/repo", dirty: "yes", checkedAt: at }]), []);
});


test("host discovery keeps only Git metadata and dashboard exposes reminders independently of approval count", t => {
  const { db, add, status, principal, at, registry } = fixture(t);
  add("s", "/repo");
  db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,created_at) VALUES('seg','s','m','s',?)", at);
  registry.updateDiscovery("m", { state: "ready", workspaceGitStatus: [{ ...status("/repo"), content: "must not store file contents" }] });
  const stored = db.get<{ discovery_json: string }>("SELECT discovery_json FROM machines WHERE machine_id='m'")!;
  assert.equal(stored.discovery_json.includes("must not store"), false);
  const dashboard = registry.dashboard(principal);
  assert.equal((dashboard.counts as Record<string, number>).pendingCommits, 1);
  assert.equal((dashboard.counts as Record<string, number>).pendingApprovals, 0);
  assert.equal((dashboard.pendingCommits as Array<{ projectId: string }>)[0]?.projectId, "s");
  assert.equal("logicalSessionId" in (dashboard.pendingCommits as object[])[0]!, false);
  registry.updateDiscovery("m", { state: "ready", workspaceGitStatus: [status("/repo", false)] });
  assert.deepEqual(registry.dashboard(principal).pendingCommits, []);
});


test("dismissal survives refresh and new sessions, is per-account, and new work reappears", t => {
  const { db, add, report, status, principal, at } = fixture(t); add("s", "/repo");
  db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,created_at) VALUES('seg','s','m','s',?)", at);
  const fingerprint = "a".repeat(64), next = "b".repeat(64);
  report([{ ...status("/repo"), fingerprint }]);
  const item = pendingCommits(db, principal)[0]!;
  assert.equal(item.dismissalToken, fingerprint);
  dismissPendingCommit(db, principal, { id: item.id, token: item.dismissalToken });
  dismissPendingCommit(db, principal, { id: item.id, token: item.dismissalToken }); // retry is idempotent
  assert.deepEqual(pendingCommits(db, principal), []);
  report([{ ...status("/repo", true, new Date(Date.parse(at) + 1).toISOString()), fingerprint }]);
  add("new-session", "/repo", "claude");
  assert.deepEqual(pendingCommits(db, { ...principal, clientSessionId: "another-browser" }), []);
  assert.equal(pendingCommits(db, { ...principal, userId: "another-user" }).length, 1);
  report([{ ...status("/repo"), fingerprint: next }]);
  assert.equal(pendingCommits(db, principal).length, 1);
  assert.throws(() => dismissPendingCommit(db, principal, { id: item.id, token: fingerprint }), /提醒已变化/);
  assert.equal(pendingCommits(db, principal)[0]!.dismissalToken, next);
  assert.throws(() => dismissPendingCommit(db, { ...principal, workspaceId: "another" }, { id: item.id, token: next }), /提醒已变化/);
  assert.equal(db.get<{token: string}>("SELECT token FROM pending_commit_dismissals")!.token, fingerprint);
});

test("legacy, invalid, stale and busy samples cannot be dismissed", t => {
  const { db, add, report, status, principal } = fixture(t); add("s", "/repo");
  const token = "a".repeat(64);
  for (const fingerprint of [undefined, "bad", "a".repeat(65)]) {
    report([{ ...status("/repo"), fingerprint }]);
    assert.equal(pendingCommits(db, principal)[0]?.dismissalToken, undefined);
    assert.throws(() => dismissPendingCommit(db, principal, { id: "m:/repo", token }), /提醒已变化/);
  }
  report([{ ...status("/repo", true, "2020-01-01"), fingerprint: token }]);
  assert.throws(() => dismissPendingCommit(db, principal, { id: "m:/repo", token }), /提醒已变化/);
  report([{ ...status("/repo"), fingerprint: token }]); add("running", "/repo", "claude", "running");
  assert.throws(() => dismissPendingCommit(db, principal, { id: "m:/repo", token }), /提醒已变化/);
  assert.equal(db.all("SELECT * FROM pending_commit_dismissals").length, 0);
});

test("dismiss endpoint requires login and CSRF and validates the observed revision", async t => {
  const { buildControlPlane, cookieFromSetCookie, csrfHeaders } = await import("./server-fixture.js");
  const password = randomUUID(), origin = "http://test.local";
  const { app } = await buildControlPlane({ ...loadConfig({ AUTH_MODE: "password", ADMIN_EMAIL: "pending@example.test", ADMIN_PASSWORD: password, DATABASE_PATH: ":memory:", PUBLIC_ORIGIN: origin, COOKIE_SECURE: "false", LOG_LEVEL: "silent" }), databasePath: ":memory:" });
  t.after(() => app.close());
  const url = "/api/pending-commits/dismiss", payload = {id: "m:/repo", token: "a".repeat(64)};
  const anonymous = await app.inject({method: "POST", url, headers: {origin}, payload});
  assert.equal(anonymous.statusCode, 401);
  const login = await app.inject({method: "POST", url: "/api/auth/login", headers: {origin}, payload: {email: "pending@example.test", password}});
  assert.equal(login.statusCode, 200);
  const cookie = cookieFromSetCookie(login.headers["set-cookie"]);
  assert.equal((await app.inject({method: "POST", url, headers: {origin, cookie}, payload})).statusCode, 403);
  const headers = {...csrfHeaders(login.json().csrfToken, origin), cookie};
  assert.equal((await app.inject({method: "POST", url, headers, payload: {id: payload.id, token: "bad"}})).statusCode, 400);
  assert.equal((await app.inject({method: "POST", url, headers, payload})).statusCode, 409);
});


test("dismissals are durable across database connections", t => {
  const directory = mkdtempSync(join(tmpdir(), "dismiss-pending-"));
  const path = join(directory, "db.sqlite");
  const { db, add, report, status, principal } = fixture(t, path);
  add("s", "/repo"); report([{ ...status("/repo"), fingerprint: "a".repeat(64) }]);
  const item = pendingCommits(db, principal)[0]!;
  dismissPendingCommit(db, principal, {id: item.id, token: item.dismissalToken});
  const reopened = new ControlPlaneDatabase(path);
  try { assert.deepEqual(pendingCommits(reopened, principal), []); }
  finally { reopened.close(); }
  t.after(() => rmSync(directory, {recursive: true, force: true}));
});

for (const provider of ["codex", "claude", "cursor", "grok", "qwen", "kimi", "codebuddy"]) {
  for (const kind of ["project"] as const) {
    test(`${provider}: panel ${kind} archive and permanent deletion suppress reminders across fresh reports`, t => {
      const { db, add, report, status, principal, at, registry } = fixture(t);
      add("hidden", "/hidden", provider); add("visible", "/visible", provider);
      for (const id of ["hidden", "visible"]) db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,created_at) VALUES(?,?,'m',?,?)", `seg-${id}`, id, id, at);
      const fingerprint = "a".repeat(64);
      const refresh = () => {
        db.run("UPDATE machines SET last_heartbeat_at=? WHERE machine_id='m'", new Date().toISOString());
        report([{ ...status("/hidden"), fingerprint }, status("/visible")]);
      };
      refresh();
      assert.equal(pendingCommits(db, principal).length, 2);
      db.run(`INSERT INTO panel_resource_states(workspace_id,kind,resource_id,archived_at,actor_user_id,updated_at) VALUES(?,?,'hidden',?,?,?)`, principal.workspaceId, kind, at, principal.userId, at);
      const assertHidden = () => {
        // A fresh Git report must not resurrect a panel-hidden session.
        refresh();
        assert.deepEqual(pendingCommits(db, principal).map(r => r.projectId), ["visible"]);
        assert.deepEqual(pendingCommits(db, principal, Date.now(), true).map(r => r.projectId), ["visible"]);
        const dashboard = registry.dashboard(principal);
        assert.equal((dashboard.counts as Record<string, number>).pendingCommits, 1);
        assert.deepEqual((dashboard.pendingCommits as Array<{projectId:string}>).map(r => r.projectId), ["visible"]);
        assert.throws(() => dismissPendingCommit(db, principal, {id:"m:/hidden",token:fingerprint}), /提醒已变化/);
      };
      assertHidden();
      db.run("UPDATE panel_resource_states SET archived_at=NULL WHERE resource_id='hidden'");
      assert.equal(pendingCommits(db, principal).length, 2, "restoring an archive restores its legitimate reminder");
      db.run("UPDATE panel_resource_states SET archived_at=?,deleted_at=? WHERE resource_id='hidden'", at, at);
      assertHidden();
      assert.equal(db.get<{deleted_at:string|null}>("SELECT deleted_at FROM logical_sessions WHERE logical_session_id='hidden'")!.deleted_at, null, "panel deletion does not rely on legacy/native deletion fields");
      db.run("UPDATE panel_resource_states SET archived_at=NULL WHERE resource_id='hidden'");
      assertHidden();
    });
  }
}

test("directory identity survives archived/deleted sessions without selecting an old conversation", t=>{
 const {db,add,report,status,principal,at}=fixture(t);
 add('c','/repo','claude');add('x','/repo','codex');report([status('/repo')]);
 for(const id of ['c','x'])db.run("INSERT INTO panel_resource_states(workspace_id,kind,resource_id,archived_at,deleted_at,actor_user_id,updated_at) VALUES(?,'session',?,?,?,?,?)",principal.workspaceId,id,at,at,principal.userId,at);
 const [item]=pendingCommits(db,principal);assert.equal(item!.path,'/repo');assert.equal(item!.projects.length,2);assert.equal('logicalSessionId' in item!,false);assert.equal('title' in item!,false);
 db.run("DELETE FROM logical_sessions");assert.equal(pendingCommits(db,principal).length,1);
});

test("mute persists across content changes and providers; restoring is per account and works after original project removal",t=>{
 const {db,add,report,status,principal,at}=fixture(t);add('a','/repo','claude');
 report([{...status('/repo'),fingerprint:'a'.repeat(64)}]);
 const [item]=pendingCommits(db,principal);dismissPendingCommit(db,principal,{id:item!.id,token:item!.dismissalToken});
 setDirectoryReminderEnabled(db,principal,{id:item!.id,enabled:false});
 setDirectoryReminderEnabled(db,principal,{id:item!.id,enabled:false});
 add('b','/repo','codex');report([{...status('/repo'),fingerprint:'b'.repeat(64)}]);
 assert.equal(pendingCommits(db,principal).length,0);assert.equal(pendingCommits(db,principal,Date.now(),true).length,0);
 assert.equal(pendingCommits(db,{...principal,userId:'another'}).length,1);
 assert.equal(directoryReminderSettings(db,principal,'b')[0]?.path,'/repo');
 db.run("INSERT INTO panel_resource_states(workspace_id,kind,resource_id,archived_at,deleted_at,actor_user_id,updated_at) VALUES(?,'project','a',?,?,?,?)",principal.workspaceId,at,at,principal.userId,at);
 assert.throws(()=>setDirectoryReminderEnabled(db,{...principal,workspaceId:'other'},{id:item!.id,enabled:true}));
 setDirectoryReminderEnabled(db,principal,{id:item!.id,enabled:true});
 assert.equal(pendingCommits(db,principal).length,1);assert.equal(db.all('SELECT * FROM pending_commit_dismissals').length,0);
});

test("legacy metadata hashes never permit unstable ignore, but mute remains available",t=>{
 const {db,add,report,status,principal}=fixture(t);add('s','/repo');report([{...status('/repo'),fingerprintVersion:undefined,fingerprint:'a'.repeat(64)}]);
 const [item]=pendingCommits(db,principal);assert.equal(item!.dismissalToken,undefined);
 setDirectoryReminderEnabled(db,principal,{id:item!.id,enabled:false});assert.equal(pendingCommits(db,principal).length,0);
});

test("active work in a subdirectory suppresses the whole directory reminder",t=>{
 const {db,add,report,status,principal}=fixture(t);add('s','/repo','claude','running');db.run("UPDATE logical_sessions SET session_cwd='/repo/subdir'");report([status('/repo')]);assert.equal(pendingCommits(db,principal).length,0);
});

test('directory preview is scoped, read only, bounded, short lived and excluded from routine operation downloads', async t=>{
 const {MaintenanceService}=await import('../src/maintenance.js');
 const {db,add,report,status,principal,at}=fixture(t);add('s','/repo');report([status('/repo')]);
 db.run("UPDATE projects SET sync_content=1");
 db.run("INSERT INTO client_sessions(client_session_id,user_id,workspace_id,token_hash,csrf_hash,created_at,last_seen_at,expires_at) VALUES('test',?,?,'refresh','csrf',?,?,?)",principal.userId,principal.workspaceId,at,at,'2099-01-01T00:00:00Z');
 const service=new MaintenanceService(db);
 const create=(id='directory-test-1',request:unknown={reminderId:'m:/repo'})=>service.create(principal,'m','directory.changes',id,undefined,undefined,undefined,request);
 assert.throws(()=>create(),/Update the connection service/);
 db.run("UPDATE machines SET maintenance_types_json=?",JSON.stringify(['directory.changes']));
 assert.throws(()=>create('directory-outside',{reminderId:'m:/outside'}),/提醒已变化/);
 assert.throws(()=>create('directory-extra',{reminderId:'m:/repo',cwd:'/etc'}),/Invalid directory/);
 db.run("UPDATE projects SET sync_content=0");assert.throws(()=>create(),/内容同步/);db.run("UPDATE projects SET sync_content=1");
 const operation=create();assert.equal(create().operationId,operation.operationId);
 const offer=service.offers('m')[0] as {recoveryTarget:{cwd:string;projectExternalId:string}};
 assert.equal(offer.recoveryTarget.cwd,'/repo');assert.equal(offer.recoveryTarget.projectExternalId,'s');
 const content={files:[{path:'source',status:' M',diff:'a'.repeat(40000)}],limited:false};
 service.result('m',String(operation.operationId),'succeeded',content,undefined);
 assert.deepEqual(service.get(principal,String(operation.operationId)).result,content);
 assert.deepEqual(service.list(principal,'m'),[]);assert.equal(db.all('SELECT * FROM commands').length,0);
 assert.throws(()=>service.get({...principal,workspaceId:'foreign'},String(operation.operationId)),/not found/);
 db.run("UPDATE projects SET sync_content=0");assert.equal(service.get(principal,String(operation.operationId)).result,null);
 db.run("UPDATE projects SET sync_content=1");db.run("UPDATE machine_operations SET expires_at='2000-01-01T00:00:00Z'");
 assert.equal(service.get(principal,String(operation.operationId)).result,null);assert.equal(db.get<{result_json:string|null}>('SELECT result_json FROM machine_operations')!.result_json,null);
});

test('directory routes exclude hidden sessions and enforce login, CSRF and project scope',async t=>{
 const {buildControlPlane,cookieFromSetCookie,csrfHeaders}=await import('./server-fixture.js');
 const origin='http://test.local',password=randomUUID();const {app,db}=await buildControlPlane({...loadConfig({AUTH_MODE:'password',ADMIN_EMAIL:'directory@example.test',ADMIN_PASSWORD:password,DATABASE_PATH:':memory:',PUBLIC_ORIGIN:origin,COOKIE_SECURE:'false',LOG_LEVEL:'silent'}),databasePath:':memory:'});t.after(()=>app.close());
 const login=await app.inject({method:'POST',url:'/api/auth/login',headers:{origin},payload:{email:'directory@example.test',password}});assert.equal(login.statusCode,200);
 const headers={cookie:cookieFromSetCookie(login.headers['set-cookie']),...csrfHeaders(login.json().csrfToken,origin)};const ws=db.get<{workspace_id:string}>('SELECT workspace_id FROM workspaces')!.workspace_id;const user=db.get<{user_id:string}>('SELECT user_id FROM users')!.user_id;const at=new Date().toISOString();
 db.run("INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,identity_state,reachability,maintenance_types_json,discovery_json,created_at,updated_at) VALUES('m',?,'k','f','host','linux','6','x64','active','online',?,?,?,?)",ws,JSON.stringify(['directory.changes']),JSON.stringify({workspaceGitStatus:[{cwd:'/repo',root:'/repo',dirty:true,checkedAt:at,fingerprint:'a'.repeat(64),fingerprintVersion:2}]}),at,at);
 db.run("INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,sync_content,created_at,last_reported_at) VALUES('p',?,'m','p','Project','/repo','hash',1,?,?)",ws,at,at);
 for(const id of ['visible','hidden','outside'])db.run("INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,session_cwd,created_at,updated_at) VALUES(?,?,'m','p',?,1,'completed','live',?,?,?)",id,ws,id,id==='outside'?'/repo/subdir':'/repo',at,at);
 db.run("INSERT INTO panel_resource_states(workspace_id,kind,resource_id,deleted_at,actor_user_id,updated_at) VALUES(?,'session','hidden',?,?,?)",ws,at,user,at);
 const sessions=await app.inject({url:'/api/change-reminders/sessions?id=m%3A%2Frepo',headers});assert.equal(sessions.statusCode,200,sessions.body);assert.deepEqual(sessions.json().sessions.map((s:{id:string})=>s.id),['visible']);
 const url='/api/change-reminders/preview',payload={id:'m:/repo',clientMutationId:'directory-route-test'};
 assert.equal((await app.inject({method:'POST',url,headers:{origin},payload})).statusCode,401);
 assert.equal((await app.inject({method:'POST',url,headers:{origin,cookie:headers.cookie},payload})).statusCode,403);
 assert.equal((await app.inject({method:'POST',url,headers,payload:{...payload,id:'foreign:/repo'}})).statusCode,409);
 const preview=await app.inject({method:'POST',url,headers,payload});assert.equal(preview.statusCode,202,preview.body);assert.equal(db.all('SELECT * FROM commands').length,0);
 assert.equal((await app.inject({method:'PUT',url:'/api/change-reminders/preference',headers,payload:{id:'m:/repo',enabled:false}})).statusCode,200);
 const settings=await app.inject({url:'/api/projects/p/change-reminders',headers});assert.deepEqual(settings.json().disabled,[{machineId:'m',path:'/repo'}]);
 assert.equal((await app.inject({url:'/api/projects/foreign/change-reminders',headers})).statusCode,404);
 assert.equal((await app.inject({method:'PUT',url:'/api/change-reminders/preference',headers,payload:{id:'m:/repo',enabled:true}})).statusCode,200);
});
