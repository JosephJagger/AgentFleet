import assert from "node:assert/strict";
import test from "node:test";
import { SessionAppServer } from "../src/session-app-server.js";
import { EventEmitter } from "node:events";
import { CodexAppServer, type AppServerCallbacks, type AppServerClient } from "../src/app-server.js";
import type { ApprovalRecord, ManagedThread, ProjectRecord } from "../src/types.js";
import { AgentError } from "../src/errors.js";

type FixtureClient = { callbacks: AppServerCallbacks; options?: { daemonThreadId?: string } | undefined; stopped: number; released: number; failRelease: boolean; resumes: number; turns: number; quotaReads: number; modelReads: number; answers: unknown[]; policyVerified?: boolean; resumeError?: Error; startError?: Error };
function fixture(configure?: (client: FixtureClient, index: number) => void) {
  const clients: FixtureClient[] = [];
  const approvals: ApprovalRecord[] = []; const events: unknown[] = []; const exits: string[] = [];
  const callbacks: AppServerCallbacks = {
    findManagedThread: id => ({ nativeThreadId: id } as ManagedThread), findProject: () => project,
    onEvent: async event => { events.push(event); }, onVolatile: event => { events.push(event); },
    onApproval: async approval => { approvals.push(approval); }, onApprovalResolved: async id => { events.push(id); },
    onExit: async () => { exits.push("global"); }, onThreadExit: async id => { exits.push(id); },
  };
  const server = new SessionAppServer(callbacks, (cb, epoch, options?: { daemonThreadId?: string }) => {
    const c: FixtureClient = { callbacks: cb, options, stopped: 0, released: 0, failRelease: false, resumes: 0, turns: 0, quotaReads: 0, modelReads: 0, answers: [] };
    configure?.(c, clients.length);
    clients.push(c);
    const resume = async (id: string) => { c.resumes++; if (c.resumeError) throw c.resumeError; return { nativeThreadId: id, policyVerified: c.policyVerified ?? true }; };
    return { appServerEpoch: epoch, start: async () => { if (c.startError) throw c.startError; }, stop: async () => { c.stopped++; },
      refreshCodexCatalog: async () => { c.modelReads++; },
      refreshQuota: async () => { c.quotaReads++; }, getQuotaSnapshot: () => ({observedAt:"2026-09-10T00:00:00Z",windows:[]}),
      releaseWriter: async () => { if (c.failRelease) throw new Error("still active"); c.released++; },
      resumeThread: resume,
      createThread: async () => ({ nativeThreadId: `created-${clients.length}` }),
      readThread: async (id: string) => ({ nativeThreadId: id }), listThreads: async () => [],
      startTurn: async () => { c.turns++; return { nativeTurnId: "turn", status: "inProgress" }; },
      deleteThread: async (thread: ManagedThread) => { await resume(thread.nativeThreadId); },
      manageCodex: async () => ({}), stopVoice: async () => undefined,
      respondApproval: async (a: ApprovalRecord) => { c.answers.push(a.nativeRequestId); },
    } as unknown as AppServerClient;
  });
  return { server, clients, approvals, events, exits };
}
const project = {} as ProjectRecord;

test("catalog reads never create writers; releasing A preserves B and rejects stale A callbacks", async () => {
  const f = fixture(); await f.server.start();
  await f.server.listThreads(); await f.server.readThread("a"); assert.equal(f.clients.length, 1);
  await f.server.resumeThread("a", project); await f.server.resumeThread("b", project);
  const a = f.clients[1]!; const b = f.clients[2]!;
  await f.server.unsubscribeThread("a");
  assert.equal(a.released, 1); assert.equal(b.released, 0); assert.equal(b.stopped, 0); assert.equal(f.clients[0]!.stopped, 0);
  await a.callbacks.onEvent({ type: "turn.completed", nativeThreadId: "a", payload: {} }, f.server.appServerEpoch);
  assert.equal(f.events.length, 0);
  await b.callbacks.onEvent({ type: "turn.completed", nativeThreadId: "b", payload: {} }, f.server.appServerEpoch);
  assert.equal(f.events.length, 1);
  await f.server.resumeThread("a", project); assert.equal(f.clients.length, 4);
  await a.callbacks.onExit(f.server.appServerEpoch, "late exit"); assert.deepEqual(f.exits, []);
  await f.server.stop();
});

test("failed release retains writer and does not report handoff success; retry succeeds", async () => {
  const f = fixture(); await f.server.resumeThread("a", project);
  const a = f.clients[1]!; a.failRelease = true;
  await assert.rejects(f.server.unsubscribeThread("a"), /still active/);
  await f.server.resumeThread("a", project); assert.equal(f.clients.length, 2);
  a.failRelease = false; await f.server.unsubscribeThread("a"); await f.server.unsubscribeThread("a");
  assert.equal(a.released, 1); await f.server.stop();
});

for (const exitDuringResume of [false, true]) test(`private writer exits after handoff timeout, during next resume: ${exitDuringResume}`, async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null, signalCode: null,
    stdin: { writableEnded: false, end() { this.writableEnded = true; } },
  });
  const id = "slow-writer";
  const thread = {nativeThreadId:id, projectId:"project"} as ManagedThread;
  let clients = 0, sends = 0;
  const callbacks = {findManagedThread: () => thread, onThreadExit: () => assert.fail("expected release reported as crash")} as unknown as AppServerCallbacks;
  const server = new SessionAppServer(callbacks, (cb, epoch) => {
    clients++;
    if (clients === 2) {
      const first = new CodexAppServer(cb, epoch);
      const internal = first as unknown as {initialized:boolean; child:typeof child; handleExit(detail:string):void};
      first.start = async () => {
        internal.initialized = true;
        internal.child = child;
        child.once("exit", () => internal.handleExit("fixture exit"));
      };
      Object.assign(first, {request:async (method:string) => {
        assert.equal(method, "thread/loaded/list");
        return {data:[]};
      }, resumeThread:async () => ({nativeThreadId:id, policyVerified:true}),
      startTurn:async () => assert.fail("prompt sent to closing writer")});
      return first;
    }
    return {appServerEpoch:epoch, start:async () => {}, stop:async () => {},
      resumeThread:async (requested:string) => { assert.equal(requested,id); return {nativeThreadId:id,policyVerified:true}; },
      startTurn:async () => { sends++; return {nativeTurnId:"next",status:"inProgress"}; },
    } as unknown as AppServerClient;
  });
  await server.resumeThread(id, project);
  const timeout = assert.rejects(server.unsubscribeThread(id), {code:"THREAD_RELEASE_PENDING"});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(child.stdin.writableEnded, true);
  t.mock.timers.tick(10_001);
  await timeout;
  assert.equal(server.needsThreadResume(id), true);
  const closingResume = exitDuringResume ? server.resumeThread(id, project) : undefined;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(clients, 2, "catalog and old writer only until exit");
  child.exitCode = 0;
  child.emit("exit", 0, null);
  assert.equal(server.needsThreadResume(id), true);
  await (closingResume ?? server.resumeThread(id, project));
  assert.equal(clients, 3);
  assert.equal(server.needsThreadResume(id), false);
  await server.startTurn(thread, project, "next message");
  assert.equal(sends, 1);
  await server.stop();
});

test("concurrent resume for one session is serialized and uses one writer", async () => {
  const f = fixture(); await Promise.all([f.server.resumeThread("a", project), f.server.resumeThread("a", project)]);
  assert.equal(f.clients.length, 2); assert.equal(f.clients[1]!.resumes, 2); await f.server.stop();
});

test("only an explicit native writer refusal attaches to the same daemon thread without sending a task", async () => {
  const f = fixture((client, index) => { if (index === 1) client.resumeError = new AgentError("THREAD_WRITER_BUSY", "active writer"); });
  try {
    const restored = await f.server.resumeThread("native-a", project);
    assert.equal(restored.nativeThreadId, "native-a");
    assert.equal(f.clients.length, 3);
    assert.equal(f.clients[1]!.released, 1);
    assert.equal(f.clients[1]!.stopped, 0, "a verified release does not kill the old writer");
    assert.equal(f.clients[2]!.options?.daemonThreadId, "native-a");
    assert.equal(f.clients.reduce((sum, client) => sum + client.turns, 0), 0, "resuming never replays a prompt");
    await f.clients[1]!.callbacks.onExit(f.server.appServerEpoch, "late old exit");
    assert.deepEqual(f.exits, []);
    await f.server.startTurn({ nativeThreadId: "native-a" } as ManagedThread, project, "newly authorized prompt");
    assert.equal(f.clients[1]!.turns, 0);
    assert.equal(f.clients[2]!.turns, 1);
  } finally { await f.server.stop(); }
});

test("concurrent resumes after a writer refusal reuse one daemon attachment", async () => {
  const f = fixture((client, index) => { if (index === 1) client.resumeError = new AgentError("THREAD_WRITER_BUSY", "active writer"); });
  try {
    await Promise.all([f.server.resumeThread("native-a", project), f.server.resumeThread("native-a", project)]);
    assert.equal(f.clients.length, 3);
    assert.equal(f.clients[1]!.resumes, 1);
    assert.equal(f.clients[2]!.resumes, 2);
    assert.equal(f.clients[2]!.options?.daemonThreadId, "native-a");
    assert.equal(f.clients.reduce((sum, client) => sum + client.turns, 0), 0);
  } finally { await f.server.stop(); }
});

test("resume failures other than native writer refusal never attempt daemon attachment", async () => {
  for (const error of [new AgentError("APP_SERVER_TIMEOUT", "unknown resume outcome"), new AgentError("THREAD_BUSY", "active task"), new Error("already has an active writer")]) {
    const f = fixture((client, index) => { if (index === 1) client.resumeError = error; });
    try {
      await assert.rejects(f.server.resumeThread("native-a", project), candidate => candidate === error);
      assert.equal(f.clients.length, 2);
      assert.equal(f.clients[1]!.released, 1);
      assert.equal(f.clients[1]!.turns, 0);
    } finally { await f.server.stop(); }
  }
});

test("an unconfirmed old writer release prevents daemon attachment and retains the writer", async () => {
  const f = fixture((client, index) => { if (index === 1) { client.resumeError = new AgentError("THREAD_WRITER_BUSY", "active writer"); client.failRelease = true; } });
  try {
    await assert.rejects(f.server.resumeThread("native-a", project));
    assert.equal(f.clients.length, 2);
    assert.equal(f.clients[1]!.stopped, 0);
    assert.equal(f.clients[1]!.released, 0);
    f.clients[1]!.failRelease = false;
    delete f.clients[1]!.resumeError;
    await f.server.resumeThread("native-a", project);
    assert.equal(f.clients.length, 2, "failed handoff keeps tracking the original writer");
  } finally { await f.server.stop(); }
});

test("daemon attachment startup and resume failures do not retry or send a prompt", async () => {
  for (const failure of ["startup", "policy", "busy"] as const) {
    const error = new AgentError(failure === "policy" ? "POLICY_NOT_PROVEN" : failure === "busy" ? "THREAD_WRITER_BUSY" : "APP_SERVER_UNAVAILABLE", failure);
    const f = fixture((client, index) => {
      if (index === 1) client.resumeError = new AgentError("THREAD_WRITER_BUSY", "active writer");
      if (index === 2) { if (failure === "startup") client.startError = error; else client.resumeError = error; }
    });
    try {
      await assert.rejects(f.server.resumeThread("native-a", project), candidate => candidate === error);
      assert.equal(f.clients.length, 3, "fallback is bounded to one new connection");
      assert.equal(f.clients[2]!.options?.daemonThreadId, "native-a");
      assert.equal(failure === "startup" ? f.clients[2]!.stopped : f.clients[2]!.released, 1);
      assert.equal(f.clients.reduce((sum, client) => sum + client.turns, 0), 0);
    } finally { await f.server.stop(); }
  }
});

test("voice, management and deletion do not activate the ordinary resume fallback", async () => {
  const thread = { nativeThreadId: "native-a", projectId: "project" } as ManagedThread;
  for (const operation of ["voice", "management", "deletion"] as const) {
    const f = fixture((client, index) => { if (index === 1) client.resumeError = new AgentError("THREAD_WRITER_BUSY", "active writer"); });
    try {
      const request = operation === "voice" ? f.server.startVoice(thread, "sdp")
        : operation === "management" ? f.server.manageCodex(thread, { operation: "goal.read" }, "mutation")
          : f.server.deleteThread(thread, project, {} as import("../src/native-deletion.js").DeletionPreview);
      await assert.rejects(request, { code: "THREAD_WRITER_BUSY" });
      assert.equal(f.clients.length, 2);
      assert.equal(f.clients[1]!.options?.daemonThreadId, undefined);
      assert.equal(f.clients[1]!.turns, 0);
    } finally { await f.server.stop(); }
  }
});

test("identical native approval IDs in different writers are scoped and replies route to original process", async () => {
  const f = fixture(); await f.server.resumeThread("a", project); await f.server.resumeThread("b", project);
  for (const [index, id] of [[1, "a"], [2, "b"]] as const) {
    await f.clients[index]!.callbacks.onApproval({ approvalId: id, nativeThreadId: id, nativeRequestId: 1, actionHash: id } as ApprovalRecord);
  }
  assert.notEqual(f.approvals[0]!.nativeRequestId, f.approvals[1]!.nativeRequestId);
  await f.server.respondApproval(f.approvals[1]!, "accept");
  assert.deepEqual(f.clients[1]!.answers, []); assert.deepEqual(f.clients[2]!.answers, [1]);
  await f.server.unsubscribeThread("a");
  await assert.rejects(f.server.respondApproval(f.approvals[0]!, "accept"), /released writer/);
  await f.server.stop();
});

test("one writer crash only reports that thread and leaves the other writer usable", async () => {
  const f = fixture(); await f.server.resumeThread("a", project); await f.server.resumeThread("b", project);
  await f.clients[1]!.callbacks.onExit(f.server.appServerEpoch, "fixture crash");
  assert.deepEqual(f.exits, ["a"]); assert.equal(f.clients[2]!.stopped, 0);
  await f.server.startTurn({ nativeThreadId: "b" } as ManagedThread, project, "fixture");
  await f.server.stop();
});

test("quota telemetry reaches the catalog through the runtime facade without creating session writers",async()=>{
 const f=fixture();await f.server.start();await f.server.refreshQuota();
 assert.equal(f.clients.length,1);assert.equal(f.clients[0]!.quotaReads,1);assert.equal(f.clients[0]!.resumes,0);
 assert.deepEqual(f.server.getQuotaSnapshot(),{observedAt:"2026-09-10T00:00:00Z",windows:[]});
 await f.server.resumeThread("a",project);await f.server.refreshQuota();assert.equal(f.clients[0]!.quotaReads,2);assert.equal(f.clients[1]!.quotaReads,0);
 await f.clients[1]!.callbacks.onEvent({type:"thread.usage",nativeThreadId:"a",payload:{}},f.server.appServerEpoch);assert.equal(f.events.length,1);
 await f.server.unsubscribeThread("a");await f.clients[1]!.callbacks.onEvent({type:"thread.usage",nativeThreadId:"a",payload:{}},f.server.appServerEpoch);assert.equal(f.events.length,1);await f.server.stop();
});

test("quota events coalesce across writers, idle time does not poll, and released writers cannot refresh",async t=>{
 t.mock.timers.enable({apis:["setTimeout","Date"]});
 const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));
 const f=fixture();await f.server.start();await settle();assert.equal(f.clients[0]!.quotaReads,1);
 t.mock.timers.tick(120_000);await settle();assert.equal(f.clients[0]!.quotaReads,1,"idle does not query quota");
 await f.server.resumeThread("a",project);await f.server.resumeThread("b",project);
 for(let i=0;i<20;i++){f.clients[1]!.callbacks.onQuotaChanged?.();f.clients[2]!.callbacks.onQuotaChanged?.();}
 t.mock.timers.tick(250);await settle();assert.equal(f.clients[0]!.quotaReads,2);
 f.clients[1]!.callbacks.onQuotaChanged?.();t.mock.timers.tick(4_999);await settle();assert.equal(f.clients[0]!.quotaReads,2);
 t.mock.timers.tick(1);await settle();assert.equal(f.clients[0]!.quotaReads,3,"last event is retained during cooldown");
 await f.server.unsubscribeThread("a");f.clients[1]!.callbacks.onQuotaChanged?.();t.mock.timers.tick(120_000);await settle();assert.equal(f.clients[0]!.quotaReads,3);
 await f.server.refreshQuota();assert.equal(f.clients[0]!.quotaReads,4,"explicit refresh remains available");
 f.clients[2]!.callbacks.onQuotaChanged?.();await f.server.stop();t.mock.timers.tick(120_000);await settle();assert.equal(f.clients[0]!.quotaReads,4);
});

test("model refresh reaches only the catalog reader and preserves active session writers", async () => {
  const f=fixture();await f.server.start();await f.server.resumeThread("active",project);
  await f.server.refreshCodexCatalog();
  assert.equal(f.clients[0]!.modelReads,1);assert.equal(f.clients.length,2);
  assert.equal(f.clients[1]!.stopped,0);assert.equal(f.clients[1]!.released,0);
  await f.server.stop();
});

test("voice restores a released writer with realtime enabled and rejects unverified permissions",async()=>{
  let verified=true;let starts=0;const flags:unknown[][]=[];let observed:unknown;
  const callbacks={findProject:()=>project,findManagedThread:()=>undefined,onEvent:async()=>undefined,onVolatile:()=>undefined,onExit:async()=>undefined,onVoiceWriter:async(_id:string,_pid:number,settings:unknown)=>{observed=settings;}} as unknown as AppServerCallbacks;
  const server=new SessionAppServer(callbacks,(_cb,epoch)=>({appServerEpoch:epoch,start:async()=>undefined,stop:async()=>undefined,releaseWriter:async()=>undefined,getProcessId:()=>process.pid,
    resumeThread:async(...args:unknown[])=>{flags.push(args);return {nativeThreadId:"voice",policyVerified:verified,observedSettings:{model:"native-model",effort:"high",observedAt:"2026-10-01T00:00:00Z"}};},
    startVoice:async()=>{starts++;},stopVoice:async()=>undefined,
  } as unknown as AppServerClient));
  const thread={nativeThreadId:"voice",projectId:"project",realtimeSessionId:"voice_fixture",policyVerified:false} as ManagedThread;
  await server.startVoice(thread,"sdp");
  assert.equal(starts,1);assert.deepEqual(flags[0]?.slice(4),[true,true]);
  assert.deepEqual(observed,{model:"native-model",effort:"high",observedAt:"2026-10-01T00:00:00Z"});
  await server.stopVoice("voice");await server.unsubscribeThread("voice");
  verified=false;await assert.rejects(server.startVoice(thread,"sdp"),{code:"VOICE_POLICY_UNVERIFIED"});
  assert.equal(starts,1);await server.stop();
});

test("typed work shares the live voice writer and rejects a concurrently started native task", async () => {
  let clients = 0, resumes = 0, turns = 0, stops = 0;
  const thread = { nativeThreadId: "voice", projectId: "project", realtimeSessionId: "voice_fixture", policyVerified: true } as ManagedThread;
  const callbacks = { findProject: () => project, findManagedThread: () => thread, onEvent: async () => undefined, onVolatile: () => undefined, onExit: async () => undefined } as unknown as AppServerCallbacks;
  const server = new SessionAppServer(callbacks, (_cb, epoch) => {
    clients++;
    return { appServerEpoch: epoch, start: async () => undefined, stop: async () => { stops++; }, getProcessId: () => process.pid,
      resumeThread: async () => { resumes++; return { nativeThreadId: "voice", policyVerified: true }; },
      startVoice: async () => undefined, stopVoice: async () => undefined,
      startTurn: async () => { turns++; return { nativeTurnId: "typed", status: "inProgress" }; },
    } as unknown as AppServerClient;
  });
  await server.startVoice(thread, "sdp");
  const initialClients = clients;
  await server.startTurn(thread, project, "look at the attached image", undefined, undefined, ["data:image/png;base64,fixture"]);
  assert.equal(turns, 1); assert.equal(clients, initialClients); assert.equal(resumes, 1); assert.equal(stops, 0);
  thread.activeTurnId = "native-race";
  await assert.rejects(server.startTurn(thread, project, "another"), { code: "THREAD_BUSY" });
  assert.equal(turns, 1);
  await server.stop();
});

test("repair releases idle writers but retains an unproven writer and preserves its failure", async () => {
  const f = fixture(); await f.server.resumeThread("a", project); await f.server.resumeThread("b", project);
  f.clients[2]!.failRelease = true;
  await assert.rejects(f.server.releaseIdleWriters(), /still active/);
  assert.equal(f.clients[1]!.released, 1);
  assert.equal(f.clients[2]!.released, 0);
  assert.equal(f.clients[2]!.stopped, 0);
  f.clients[2]!.failRelease = false;
  await f.server.releaseIdleWriters();
  assert.equal(f.clients[2]!.released, 1);
  assert.equal(f.clients[0]!.stopped, 0);
  await f.server.stop();
});


test("a failed shared policy check releases its idle subscription without sending work", async () => {
  const f = fixture((client, index) => {
    if (index === 1) client.resumeError = new AgentError("THREAD_WRITER_BUSY", "active writer");
    if (index === 2) client.policyVerified = false;
  });
  try {
    assert.equal((await f.server.resumeThread("native-a", project)).policyVerified, false);
    assert.equal(f.clients[2]!.released, 1);
    assert.equal(f.clients.reduce((sum, client) => sum + client.turns, 0), 0);
    await assert.rejects(f.server.startTurn({ nativeThreadId: "native-a" } as ManagedThread, project, "no grant"), { code: "THREAD_READ_ONLY" });
  } finally { await f.server.stop(); }
});
