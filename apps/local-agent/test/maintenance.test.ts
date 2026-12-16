import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentMaintenance } from "../src/maintenance.js";
import type { AgentRuntime } from "../src/runtime.js";
import { StateStore } from "../src/store.js";
import { shouldRestartWorker, workerStopExitCode, writeUpdateTransaction, workerHealthDiagnostics, writeWorkerHealth, type UpdateTransaction } from "../src/supervisor.js";
import { AGENT_VERSION } from "../src/constants.js";

test("expired maintenance never touches Codex and duplicate operations replay the result", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "agentfleet-maintenance-"));
  const store = new StateStore(directory);
  await store.initialize();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  let scans = 0;
  const reports: Record<string, unknown>[] = [];
  const runtime = { refreshCatalog: async () => { scans += 1; return { state: "ready" }; } } as unknown as AgentRuntime;
  const maintenance = new AgentMaintenance({ store, runtime, signal: new AbortController().signal, report: (result) => reports.push(result) });
  await assert.rejects(maintenance.handle({ operationId: "op-expired", operationType: "catalog.refresh", expiresAt: "2000-01-01T00:00:00Z" }), /expired/);
  assert.equal(scans, 0);
  const offer = { operationId: "op-refresh", operationType: "catalog.refresh", expiresAt: new Date(Date.now() + 60_000).toISOString() };
  await maintenance.handle(offer);
  await maintenance.handle(offer);
  assert.equal(scans, 1);
  assert.equal(reports.at(-1)?.state, "succeeded");
});

test("connection diagnostics refreshes the host inventory before reporting it", async t => {
  const directory = await mkdtemp(join(tmpdir(), "agentfleet-maintenance-"));
  const store = new StateStore(directory); await store.initialize();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const support = { codexProfile: { hostCodexVersion: "0.145.0" } };
  const runtime = { support, refreshDiagnostics: async () => { support.codexProfile.hostCodexVersion = "0.153.4"; }, getDiscoveryStatus: () => ({ state: "ready" }) } as unknown as AgentRuntime;
  const reports: Record<string, unknown>[] = [];
  const maintenance = new AgentMaintenance({ store, runtime, signal: new AbortController().signal, report: result => reports.push(result) });
  await maintenance.handle({ operationId: "refresh-host-version", operationType: "diagnostics.collect" });
  assert.equal(reports.at(-1)?.state, "succeeded");
  assert.equal(support.codexProfile.hostCodexVersion, "0.153.4");
});

test("one-click connection repair safely supersedes an expired maintenance drain and never repeats",async t=>{
  const directory=await mkdtemp(join(tmpdir(),"agentfleet-connection-repair-"));const store=new StateStore(directory);await store.initialize();
  t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
  await store.recordMaintenance({operationId:"expired-update",operationType:"agent.update",state:"running",createdAt:"2026-01-01T00:00:00Z",updatedAt:"2026-01-01T00:00:00Z",expiresAt:"2026-01-01T01:00:00Z"});
  await store.setMaintenanceDrain("expired-update");
  const target={appServerEpoch:"current",commands:[],supersededMaintenanceOperationIds:["expired-update"],sessions:[{logicalSessionId:"session",nativeThreadId:"thread",nativeTurnId:"turn"}]};let calls=0;const reports:Record<string,unknown>[]=[];
  const runtime={repairConnection:async(actual:Record<string,unknown>)=>{calls++;assert.deepEqual(actual,target);return {repaired:true,reconnected:true,recoveredCount:1};}} as unknown as AgentRuntime;
  const maintenance=new AgentMaintenance({store,runtime,signal:new AbortController().signal,report:result=>reports.push(result)});
  const offer={operationId:"repair-connection",operationType:"connection.repair",recoveryTarget:target,expiresAt:new Date(Date.now()+60_000).toISOString()};
  await maintenance.handle(offer);await maintenance.handle(offer);await maintenance.replay();
  assert.equal(calls,1);assert.equal(reports.at(-1)?.state,"succeeded");assert.equal(store.snapshot().maintenanceDrain,undefined);
});

test("a graceful health-timeout exit restarts after rollback rather than stopping the service", () => {
  assert.equal(shouldRestartWorker(0, true), true);
  assert.equal(shouldRestartWorker(0, false), false);
  assert.equal(shouldRestartWorker(75, false), true);
  assert.equal(shouldRestartWorker(null, false), true);
  assert.equal(workerStopExitCode(false), 0);
  assert.equal(workerStopExitCode(true), 75, "already-running old supervisors must also restart a failed supervised child");
});

test("update replay waits for the supervisor, never reports current while verification is pending", async t => {
  const directory = await mkdtemp(join(tmpdir(), "agentfleet-maintenance-health-"));
  const store = new StateStore(directory); await store.initialize();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const reports: Record<string, unknown>[] = [];
  const maintenance = new AgentMaintenance({ store, runtime: {} as AgentRuntime, signal: new AbortController().signal, report: result => reports.push(result) });
  const transaction: UpdateTransaction = { updateId: "health-test", phase: "verifying", previousVersion: "0.21.1", targetVersion: AGENT_VERSION,
    backupDir: join(directory, "updates", "backup"), launcher: "/not-used", previousTarget: "/not-used", profilePresent: false, codexPresent: false, startedAt: "2026-09-06T00:00:01Z" };
  await store.recordMaintenance({ operationId: "update-health", operationType: "agent.update", state: "running", createdAt: "2026-09-06T00:00:00Z", updatedAt: "2026-09-06T00:00:00Z" });
  await writeUpdateTransaction(directory, transaction);
  await maintenance.replay();
  await maintenance.handle({ operationId: "update-health", operationType: "agent.update" });
  assert.equal(reports.at(-1)?.state, "running");
  assert.equal((reports.at(-1)?.result as { phase: string }).phase, "verifying");
  assert.ok((reports.at(-1)?.result as { health: unknown }).health);
  assert.equal(store.snapshot().maintenanceOperations["update-health"]?.state, "running");
  await writeUpdateTransaction(directory, { ...transaction, phase: "rolled_back", error: "health timed out" });
  await maintenance.replay();
  assert.equal(reports.at(-1)?.state, "failed");
  assert.equal((reports.at(-1)?.error as { code: string }).code, "UPDATE_ROLLED_BACK");
});


test("update health diagnostics distinguish missing and written acknowledgements without exposing tokens", async t => {
  const directory = await mkdtemp(join(tmpdir(), "agentfleet-health-diag-"));
  const token = randomUUID();
  const previousToken = process.env.AGENTFLEET_SUPERVISOR_TOKEN;
  const previousSupervised = process.env.AGENTFLEET_SUPERVISED;
  t.after(async () => {
    if (previousToken === undefined) delete process.env.AGENTFLEET_SUPERVISOR_TOKEN; else process.env.AGENTFLEET_SUPERVISOR_TOKEN = previousToken;
    if (previousSupervised === undefined) delete process.env.AGENTFLEET_SUPERVISED; else process.env.AGENTFLEET_SUPERVISED = previousSupervised;
    await rm(directory, { recursive: true, force: true });
  });
  process.env.AGENTFLEET_SUPERVISED = "1";
  process.env.AGENTFLEET_SUPERVISOR_TOKEN = token;
  assert.equal((await workerHealthDiagnostics(directory)).acknowledgement, "missing");
  await writeWorkerHealth(directory, "0.153.4");
  const status = await workerHealthDiagnostics(directory);
  assert.equal(status.acknowledgement, "written");
  assert.equal(status.version, AGENT_VERSION);
  assert.equal(status.runtimeVersion, "0.153.4");
  assert.ok(!JSON.stringify(status).includes(token));
  process.env.AGENTFLEET_SUPERVISOR_TOKEN = "../../unrelated-file";
  assert.equal((await workerHealthDiagnostics(directory)).acknowledgement, "missing_token");
});

test("manual session recovery is scoped and duplicate delivery never re-executes it", async t => {
 const directory=await mkdtemp(join(tmpdir(),"manual-recovery-"));const store=new StateStore(directory);await store.initialize();t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
 const target={logicalSessionId:"session",nativeThreadId:"native",executionSegmentId:"segment",contentEpoch:1,appServerEpoch:"epoch"};let calls=0;
 const runtime={recoverFrozenSession:async(actual:Record<string,unknown>)=>{assert.deepEqual(actual,target);calls++;return {recovered:true,status:"interrupted"};}} as unknown as AgentRuntime;
 const maintenance=new AgentMaintenance({store,runtime,signal:new AbortController().signal,report:()=>{}});
 await maintenance.replay();assert.equal(calls,0,"Startup without an explicit operation never recovers");
 const offer={operationId:"manual-click",operationType:"session.reconcile",recoveryTarget:target,expiresAt:new Date(Date.now()+60000).toISOString()};
 await maintenance.handle(offer);await maintenance.handle(offer);await maintenance.replay();assert.equal(calls,1);
 assert.deepEqual(store.snapshot().maintenanceOperations["manual-click"]?.recoveryTarget,target);
});

test("journal recovery only reads persisted evidence and never invokes or replays commands", async t => {
  const directory=await mkdtemp(join(tmpdir(),"agentfleet-journal-probe-"));
  const store=new StateStore(directory);await store.initialize();
  t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
  const command={commandId:"cmd-proof",attemptId:"attempt-proof",type:"thread.rename"} as import("../src/types.js").FleetCommand;
  await store.claimCommand(command,"immutable-proof");
  await store.transitionCommand(command.attemptId,"claimed","invoking");
  await store.transitionCommand(command.attemptId,"invoking","responded",{response:{nativeThreadId:"original-thread",title:"new title",secret:"must-not-leak"}});
  await store.transitionCommand(command.attemptId,"responded","applied");
  const before=store.snapshot();
  const reports:Record<string,unknown>[]=[];
  const maintenance=new AgentMaintenance({store,runtime:new Proxy({} as AgentRuntime,{get(){throw Error("recovery must never call runtime");}}),signal:new AbortController().signal,report:result=>reports.push(result)});
  const offer={operationId:"probe-journal",operationType:"commands.reconcile",commands:["cmd-proof","cmd-missing"]};
  await maintenance.handle(offer);
  const result=reports.at(-1)?.result as {readOnly:boolean;commands:Array<Record<string,unknown>>};
  assert.equal(reports.at(-1)?.state,"succeeded");assert.equal(result.readOnly,true);
  assert.equal(result.commands[0]?.state,"applied");assert.equal(result.commands[0]?.attemptId,"attempt-proof");
  assert.equal(result.commands[1]?.state,"missing");assert.ok(!JSON.stringify(result).includes("must-not-leak"));
  await maintenance.handle(offer);
  assert.deepEqual(store.snapshot().commandJournal,before.commandJournal);
  assert.deepEqual(store.snapshot().inbox,before.inbox);
  assert.deepEqual(store.snapshot().outbox,before.outbox);
});

test("reconciling a proven Claude preflight failure clears only that fence and returns failure without executing",async t=>{
 const directory=await mkdtemp(join(tmpdir(),"claude-preflight-reconcile-"));
 const store=new StateStore(directory);await store.initialize();
 t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
 const command={commandId:"cmd-preflight",attemptId:"attempt-preflight",projectId:"p",type:"turn.start"} as import("../src/types.js").FleetCommand;
 await store.update(s=>{s.projects.push({id:"p",root:directory,alias:"fixture",provider:"claude"} as import("../src/types.js").ProjectRecord);});
 await store.claimCommand(command,"exact-hash");
 await store.reserveProjectCommand({projectId:"p",commandId:command.commandId,attemptId:command.attemptId,envelopeHash:"exact-hash",appServerEpoch:"epoch"});
 await store.transitionCommand(command.attemptId,"claimed","invoking");
 await store.setManagedThread({nativeThreadId:"claude_original",projectId:"p",sessionCwd:directory,appServerEpoch:"epoch",policyVersion:"remote-restricted-v1",policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString()});
 const error={code:"CLAUDE_SESSION_MISSING",message:"original metadata check failed"};
 await store.markCommandUnknown(command.attemptId,error);
 const reports:Record<string,unknown>[]=[];
 const maintenance=new AgentMaintenance({store,runtime:new Proxy({} as AgentRuntime,{get(){throw Error("must not execute or resume");}}),signal:new AbortController().signal,report:result=>reports.push(result)});
 const offer={operationId:"check-claude-receipt",operationType:"commands.reconcile",commands:[command.commandId]};
 await maintenance.handle(offer);await maintenance.handle(offer);
 assert.equal(reports.at(-1)?.state,"succeeded");
 const receipt=(reports.at(-1)?.result as {commands:Record<string,unknown>[]}).commands[0]!;
 assert.equal(receipt.state,"applied");assert.deepEqual(receipt.error,error);assert.deepEqual(receipt.response,{});
 assert.equal(store.snapshot().projectReservations.p,undefined);assert.ok(store.snapshot().managedThreads.claude_original);
});

test("image cleanup crash replay never invokes deletion again, successful proof replays", async t => {
  const directory = await mkdtemp(join(tmpdir(), "image-maintenance-"));
  const store = new StateStore(directory); await store.initialize();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  let calls=0; const reports: Record<string,unknown>[]=[];
  const maintenance=new AgentMaintenance({store,runtime:{manageSessionImages:async()=>{calls++;return {cleaned:true};}} as unknown as AgentRuntime,signal:new AbortController().signal,report:r=>reports.push(r)});
  const timestamp=new Date().toISOString();
  await store.recordMaintenance({operationId:"interrupted",operationType:"images.clean",state:"running",createdAt:timestamp,updatedAt:timestamp,recoveryTarget:{logicalSessionId:"one"}});
  assert.equal(store.canSafelyRestart(),false,"a running cleanup blocks automatic updates");
  await maintenance.handle({operationId:"interrupted",operationType:"images.clean"});
  assert.equal(store.canSafelyRestart(),true,"an unconfirmed receipt does not keep host maintenance permanently blocked");
  assert.equal(calls,0);assert.equal(store.snapshot().maintenanceOperations.interrupted?.error?.code,"IMAGE_CLEANUP_UNCONFIRMED");
  const offer={operationId:"new-clean",operationType:"images.clean",recoveryTarget:{logicalSessionId:"two"}};
  await maintenance.handle(offer);await maintenance.handle(offer);
  assert.equal(calls,1);assert.equal(reports.at(-1)?.state,"succeeded");
  await store.recordMaintenance({operationId:"expired-preview",operationType:"images.preview",state:"running",createdAt:timestamp,updatedAt:timestamp,expiresAt:"2000-01-01T00:00:00Z"});
  assert.equal(store.canSafelyRestart(),false);
  await maintenance.replay();
  assert.equal(store.canSafelyRestart(),true,"expired preview cannot permanently block host updates");
  assert.equal(calls,1);
});

test("host native operations execute without a session, deduplicate and never replay interrupted writes", async t => {
  const directory = await mkdtemp(join(tmpdir(), "agentfleet-host-native-"));
  const store = new StateStore(directory); await store.initialize();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  let calls = 0;
  const runtime = { manageHostCodex: async (request: unknown) => { calls++; assert.deepEqual(request, { operation: "account.read", arguments: {} }); return { codexResult: { operation: "account.read", status: "loggedIn", rows: [] } }; } } as unknown as AgentRuntime;
  const reports: Record<string, unknown>[] = [];
  const maintenance = new AgentMaintenance({ store, runtime, signal: new AbortController().signal, report: r => reports.push(r) });
  const offer = { operationId: "host-native", operationType: "codex.host", recoveryTarget: { operation: "account.read", arguments: {} }, expiresAt: new Date(Date.now()+60000).toISOString() };
  await maintenance.handle(offer); await maintenance.handle(offer);
  assert.equal(calls,1); assert.equal(reports.at(-1)?.state,"succeeded");
  await store.recordMaintenance({ operationId: "interrupted-login", operationType: "codex.host", state: "running", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), recoveryTarget: { operation:"account.login",arguments:{confirmed:true} } });
  await store.setMaintenanceDrain("interrupted-login");
  await maintenance.replay();
  assert.equal(store.snapshot().maintenanceDrain,undefined);
  assert.equal(calls,1); assert.equal(store.snapshot().maintenanceOperations["interrupted-login"]?.state,"failed");
});

test("interrupted version cleanup is never replayed and clears its drain",async t=>{
 const directory=await mkdtemp(join(tmpdir(),'agentfleet-version-replay-'));const store=new StateStore(directory);await store.initialize();
 t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
 await store.recordMaintenance({operationId:'version-clean',operationType:'versions.clean',state:'running',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
 await store.setMaintenanceDrain('version-clean');
 const reports:Record<string,unknown>[]=[];const maintenance=new AgentMaintenance({store,runtime:{} as AgentRuntime,signal:new AbortController().signal,report:r=>reports.push(r)});
 await maintenance.replay();
 assert.equal(store.snapshot().maintenanceDrain,undefined);assert.equal(reports.at(-1)?.state,'failed');assert.equal((reports.at(-1)?.error as {code:string}).code,'VERSION_CLEANUP_UNCONFIRMED');
});

test('provider policy mutations use exact request once; interrupted operations never replay or restart voice',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'provider-maintenance-'));const store=new StateStore(directory);await store.initialize();t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
 let calls=0;const target={action:'configure',provider:'claude',mode:'auto',expectedRevision:0};
 const runtime={manageProviderRuntime:async(value:unknown)=>{assert.deepEqual(value,target);calls++;return {checkedAt:new Date().toISOString(),providers:{}};}} as unknown as AgentRuntime;
 const maintenance=new AgentMaintenance({store,runtime,signal:new AbortController().signal,report:()=>{}});
 const offer={operationId:'provider-change',operationType:'provider.runtime',recoveryTarget:target};await maintenance.handle(offer);await maintenance.handle(offer);assert.equal(calls,1);
 await store.recordMaintenance({operationId:'interrupted-provider',operationType:'provider.runtime',state:'running',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),recoveryTarget:target});
 await maintenance.replay();assert.equal(calls,1);assert.equal(store.snapshot().maintenanceOperations['interrupted-provider']?.state,'failed');
});


for (const operationType of ["worktree.create", "worktree.merge", "worktree.remove"] as const) {
  test(`${operationType} blocks updates and never repeats interrupted writes after restart`, async t => {
    const directory = await mkdtemp(join(tmpdir(), "af-worktree-recovery-"));
    const store = new StateStore(directory); await store.initialize();
    t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
    let calls = 0;
    const runtime = { manageWorktree: async () => { calls++; return {}; } } as unknown as AgentRuntime;
    const operation = { operationId: "worktree-interrupted", operationType, state: "running" as const, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    await store.recordMaintenance(operation);
    assert.equal(store.canSafelyRestart(), false);
    assert.equal(await store.tryBeginUpdate("update"), false);
    store.close(); await store.initialize();
    const maintenance = new AgentMaintenance({ store, runtime, signal: new AbortController().signal, report: () => {} });
    await maintenance.replay();
    await maintenance.handle({ operationId: operation.operationId, operationType });
    assert.equal(calls, 0);
    assert.equal(store.snapshot().maintenanceOperations[operation.operationId]?.error?.code, "WORKTREE_OUTCOME_UNCONFIRMED");
    assert.equal(store.canSafelyRestart(), true);
  });
}

test("worktree admission loses cleanly to an update drain and releases active tracking", async t => {
  const directory = await mkdtemp(join(tmpdir(), "af-worktree-admission-"));
  const store = new StateStore(directory); await store.initialize();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  assert.equal(await store.tryBeginUpdate("update"), true);
  let calls = 0;
  const runtime = { manageWorktree: async () => { calls++; return {}; } } as unknown as AgentRuntime;
  const maintenance = new AgentMaintenance({ store, runtime, signal: new AbortController().signal, report: () => {} });
  await maintenance.handle({ operationId: "blocked-worktree", operationType: "worktree.create" });
  assert.equal(calls, 0);
  assert.equal(store.snapshot().maintenanceOperations["blocked-worktree"]?.error?.code, "MAINTENANCE_BUSY");
  assert.equal(store.snapshot().maintenanceDrain?.operationId, "update");
});

test("worktree mutations and command admission serialize by directory across providers, leaving other directories usable", async t => {
  const directory = await mkdtemp(join(tmpdir(), "af-worktree-lock-"));
  const store = new StateStore(directory); await store.initialize();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  await store.update(state => {
    const metadata = { sourceRoot: "/repo", gitCommonDir: "/repo/.git", branch: "af/lane", base: "main" };
    for (const [id, root, provider] of [["main", "/repo", "codex"], ["lane", "/lane", "codex"], ["claude-lane", "/lane", "claude"], ["other", "/other", "grok"]]) {
      state.projects.push({ id, root, alias: id, provider, ...(root === "/lane" ? { worktree: metadata } : {}) } as import("../src/types.js").ProjectRecord);
    }
  });
  const operation = { operationId: "merge-lane", operationType: "worktree.merge" as const, state: "running" as const, createdAt: "now", updatedAt: "now", recoveryTarget: { projectExternalId: "lane" } };
  const reservation = async (projectId: string) => {
    const command = { commandId: `cmd-${projectId}`, attemptId: `attempt-${projectId}`, type: "turn.start", projectId } as import("../src/types.js").FleetCommand;
    await store.claimCommand(command, projectId);
    return { projectId, commandId: command.commandId, attemptId: command.attemptId, envelopeHash: projectId, appServerEpoch: "epoch" };
  };
  const claude = await reservation("claude-lane"), main = await reservation("main"), other = await reservation("other");
  await store.reserveProjectCommand(claude);
  await assert.rejects(store.recordMaintenance(operation), { code: "WORKTREE_BUSY" });
  await store.releaseProjectCommand(claude);
  await store.recordMaintenance(operation);
  await assert.rejects(store.reserveProjectCommand(claude), { code: "WORKTREE_BUSY" });
  await assert.rejects(store.reserveProjectCommand(main), { code: "WORKTREE_BUSY" });
  await store.reserveProjectCommand(other);
  await assert.rejects(store.recordMaintenance({ ...operation, operationId: "second-mutation" }), { code: "WORKTREE_BUSY" });
  await store.recordMaintenance({ ...operation, state: "succeeded" });
  await store.reserveProjectCommand(claude);
  await store.reserveProjectCommand(main);
});

test('directory previews do not drain running agents and expired results are not replayed',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'directory-maintenance-'));const store=new StateStore(directory);await store.initialize();t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
 let reads=0;const reports:Record<string,unknown>[]=[];const target={projectExternalId:'p',cwd:'/repo'};
 const runtime={previewDirectoryChanges:async(actual:unknown)=>{reads++;assert.deepEqual(actual,target);assert.equal(store.snapshot().maintenanceDrain,undefined);return {files:[{path:'file',diff:'content'}],limited:false};}} as unknown as AgentRuntime;
 const maintenance=new AgentMaintenance({store,runtime,signal:new AbortController().signal,report:r=>reports.push(r)});
 const offer={operationId:'directory-preview',operationType:'directory.changes',recoveryTarget:target,expiresAt:new Date(Date.now()+300000).toISOString()};
 await maintenance.handle(offer);await maintenance.handle(offer);assert.equal(reads,1);assert.equal(reports.at(-1)?.state,'succeeded');
 const operation=store.snapshot().maintenanceOperations['directory-preview']!;await store.recordMaintenance({...operation,expiresAt:'2000-01-01T00:00:00Z'});reports.length=0;await maintenance.replay();assert.equal(reports.length,0);assert.equal(store.snapshot().maintenanceOperations['directory-preview']!.result,undefined);
});

test("model-only maintenance does not scan sessions, quota, or restart the host", async t => {
 const directory=await mkdtemp(join(tmpdir(),"agentfleet-model-only-"));const store=new StateStore(directory);await store.initialize();
 t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
 let reads=0;const reports:Record<string,unknown>[]=[];
 const runtime={refreshModels:async()=>{reads++;return {state:"ready",modelCount:2};},refreshCatalog:async()=>{throw new Error("must not scan history");}} as unknown as AgentRuntime;
 const maintenance=new AgentMaintenance({store,runtime,signal:new AbortController().signal,report:result=>reports.push(result)});
 const offer={operationId:"models-only",operationType:"catalog.refresh",recoveryTarget:{modelsOnly:true},expiresAt:new Date(Date.now()+60_000).toISOString()};
 await maintenance.handle(offer);await maintenance.handle(offer);
 assert.equal(reads,1);assert.equal(reports.at(-1)?.state,"succeeded");assert.equal(store.snapshot().maintenanceDrain,undefined);
});

test('native Antigravity upgrade persists phases and duplicate delivery never reruns it',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'agentfleet-native-update-'));const store=new StateStore(directory);await store.initialize();
 t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
 let runs=0;const reports:Record<string,unknown>[]=[];
 const runtime={manageProviderRuntime:async(_q:unknown,_id:string,ctx:{signal:AbortSignal;progress:(r:Record<string,unknown>)=>Promise<void>})=>{runs++;assert.ok(ctx.signal);await ctx.progress({provider:'antigravity',action:'update-native',phase:'waiting_idle'});return {provider:'antigravity',action:'update-native',phase:'succeeded',version:'1.5.10'};}} as unknown as AgentRuntime;
 const m=new AgentMaintenance({store,runtime,signal:new AbortController().signal,report:r=>reports.push(r)});
 const offer={operationId:'op-agy-upgrade',operationType:'provider.runtime',expiresAt:new Date(Date.now()+60000).toISOString(),recoveryTarget:{action:'update-native',provider:'antigravity',expectedVersion:'1.5.9'}};
 await m.handle(offer);await m.handle(offer);assert.equal(runs,1);assert.equal(reports.at(-1)?.state,'succeeded');
 assert.ok(reports.some(r=>(r.result as Record<string,unknown>)?.phase==='waiting_idle'));
});
