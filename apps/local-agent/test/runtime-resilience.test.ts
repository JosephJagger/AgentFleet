import { createHash } from "node:crypto";
import {execFile as workspaceExecFile} from "node:child_process";
import {promisify as workspacePromisify} from "node:util";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  AppServerCallbacks,
  AppServerClient,
  DiscoveredThreadSummary,
  ThreadHistorySnapshot,
  ThreadResumeResult,
  ThreadStartResult,
  TurnStartResult,
} from "../src/app-server.js";
import { AgentError } from "../src/errors.js";
import type { CodexSettings, CodexCatalog } from "../src/codex-settings.js";
import type { TurnExtras } from "../src/attachments.js";
import type { MachineIdentity } from "../src/identity.js";
import { discoverProjectFromCwd, resolveProject } from "../src/projects.js";
import {
  AgentRuntime,
  appServerRestartDelay,
  commandEnvelopeHash,
  type AppServerFactory,
} from "../src/runtime.js";
import { StateStore } from "../src/store.js";
import type {
  ApprovalRecord,
  FleetCommand,
  ManagedThread,
  PairingCredential,
  ProjectRecord,
  SupportReport,
} from "../src/types.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

class FakeAppServer implements AppServerClient {
  readonly appServerEpoch: string;
  readonly callbacks: AppServerCallbacks;
  startError: Error | undefined;
  createThreadHook: ((project: ProjectRecord) => void | Promise<void>) | undefined;
  listThreadsHook: (() => Promise<DiscoveredThreadSummary[]>) | undefined;
  startTurnHook: ((thread: ManagedThread, project: ProjectRecord) => Promise<TurnStartResult>) | undefined;
  startCount = 0;
  stopCount = 0;
  createThreadCount = 0;
  createdName: string | undefined;
  createdProfile: import("../src/permissions.js").PermissionProfile | undefined;
  startTurnCount = 0;
  interruptTurnCount = 0;
  steerTurnCount = 0;
  listCount = 0;
  readCount = 0;
  readIds: string[] = [];
  resumeCount = 0;
  unsubscribeCount = 0;
  histories = new Map<string, ThreadHistorySnapshot>();
  receivedSettings: CodexSettings | undefined;
  receivedExtras: TurnExtras | undefined;
  catalog: CodexCatalog = { models: [{ model: "host-model", displayName: "Host", efforts: ["low", "high"], defaultEffort: "low" }], modes: ["default"], fetchedAt: new Date().toISOString() };
  inputCalls: unknown[] = [];
  nativeCalls: string[] = [];
  voiceStarts = 0;
  voiceStops = 0;
  async startVoice(thread: ManagedThread, _sdp: string) { await this.callbacks.onVoiceWriter?.(thread.nativeThreadId,process.pid); this.voiceStarts++; this.callbacks.onVolatile({type:"voice.event",nativeThreadId:thread.nativeThreadId,nativeTurnId:thread.realtimeSessionId!,payload:{event:"sdp",sdp:"v=0\r\n"}},this.appServerEpoch); }
  async stopVoice(_threadId: string) { this.voiceStops++; }
  async stopBackgroundTerminals(thread: ManagedThread): Promise<void> { this.nativeCalls.push(`stop:${thread.nativeThreadId}`); }
  async respondInput(_request: ApprovalRecord, answers: Record<string, { answers: string[] }>): Promise<void> { this.inputCalls.push(answers); }
  forkFailure: Error | undefined;
  forks: { source: string; target: string | undefined }[] = [];
  async threadAction(thread: ManagedThread, _project: ProjectRecord, action: "rename" | "archive" | "unarchive" | "fork", name?: string, _title?: string, _range?: unknown, targetProject?: ProjectRecord): Promise<Record<string, unknown>> {
    this.nativeCalls.push(action);
    if (action === "fork") {
      if (this.forkFailure) throw this.forkFailure;
      this.forks.push({ source: thread.nativeThreadId, target: targetProject?.root });
      return { forkedNativeThreadId: `fork-of-${thread.nativeThreadId}`, sourceNativeThreadId: thread.nativeThreadId, writerReleased: true };
    }
    return action === "rename" ? { title: name } : { archived: action === "archive" };
  }
  async startNativeTurn(_thread: ManagedThread, action: "compact" | "review"): Promise<TurnStartResult> { this.nativeCalls.push(action); return { nativeTurnId: `native-${action}`, status: "inProgress" }; }
  getCodexCatalog(): CodexCatalog { return this.catalog; }

  constructor(appServerEpoch: string, callbacks: AppServerCallbacks, startError?: Error) {
    this.appServerEpoch = appServerEpoch;
    this.callbacks = callbacks;
    this.startError = startError;
  }

  async start(): Promise<void> {
    this.startCount += 1;
    if (this.startError) throw this.startError;
  }

  async stop(): Promise<void> {
    this.stopCount += 1;
  }

  async createThread(project: ProjectRecord, profile?: import("../src/permissions.js").PermissionProfile, name?: string): Promise<ThreadStartResult> {
    this.createdProfile = profile; this.createdName = name;
    this.createThreadCount += 1;
    await this.createThreadHook?.(project);
    return {
      nativeThreadId: `thread-${this.appServerEpoch}-${this.createThreadCount}`,
      policyVerified: true,
      rawSummary: { cwd: project.root },
    };
  }

  async listThreads(): Promise<DiscoveredThreadSummary[]> {
    this.listCount += 1;
    if (this.listThreadsHook) return this.listThreadsHook();
    return [];
  }

  async readThread(threadId: string): Promise<ThreadHistorySnapshot> {
    this.readCount += 1;
    this.readIds.push(threadId);
    return this.histories.get(threadId) ?? {
      nativeThreadId: threadId,
      cwd: "/unknown",
      historyMode: "legacy",
      executionState: "idle",
      updatedAt: null,
      items: [],
    };
  }

  async resumeThread(threadId: string, project: ProjectRecord): Promise<ThreadResumeResult> {
    this.resumeCount += 1;
    const history = this.histories.get(threadId) ?? {
      nativeThreadId: threadId,
      cwd: project.root,
      historyMode: "legacy" as const,
      executionState: "idle" as const,
      updatedAt: null,
      items: [],
    };
    return {
      nativeThreadId: threadId,
      policyVerified: true,
      rawSummary: { cwd: project.root },
      history,
    };
  }

  async unsubscribeThread(_threadId: string): Promise<void> {
    this.unsubscribeCount += 1;
  }

  async startTurn(thread: ManagedThread, project: ProjectRecord, _prompt?: string, _messageId?: string, settings?: CodexSettings, _images?: string[], extras?: TurnExtras): Promise<TurnStartResult> {
    this.receivedSettings = settings;
    this.receivedExtras = extras;
    this.startTurnCount += 1;
    if (this.startTurnHook) return this.startTurnHook(thread, project);
    return { nativeTurnId: `turn-${this.appServerEpoch}-${this.startTurnCount}`, status: "inProgress" };
  }

  async interruptTurn(_threadId: string, _turnId: string): Promise<Record<string, unknown>> {
    this.interruptTurnCount += 1;
    return {};
  }

  async steerTurn(thread: ManagedThread, turnId: string): Promise<TurnStartResult> {
    this.steerTurnCount += 1;
    assert.equal(thread.activeTurnId, turnId);
    return { nativeTurnId: turnId, status: "inProgress" };
  }

  async respondApproval(_approval: ApprovalRecord, _decision: "accept" | "decline" | "cancel"): Promise<void> {}

  async exit(detail = "test exit"): Promise<void> {
    await this.callbacks.onExit(this.appServerEpoch, detail);
  }
}

const identity: MachineIdentity = {
  metadata: {
    algorithm: "Ed25519",
    publicKey: "test-public-key",
    fingerprint: "SHA256:test",
    verificationPhrase: "test-phrase",
    credentialProtectionLevel: "software_protected",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  sign: () => "test-signature",
};

const pairing: PairingCredential = {
  controlPlaneUrl: "https://fleet.invalid",
  machineId: "machine-1",
  agentToken: "test-token",
  pairedAt: "2026-01-01T00:00:00.000Z",
  machineName: "test-machine",
};

const support: SupportReport = {
  supported: true,
  writable: true,
  readOnlyReasons: [],
  platform: "linux",
  architecture: "x64",
  osId: "ubuntu",
  osVersion: "24.04",
  uid: 1000,
  nodeVersion: "v24.14.0",
  codexVersion: "0.153.2",
  codexSchemaHash: "test-schema",
  expectedCodexSchemaHash: "test-schema",
};

interface RuntimeFixture {
  directory: string;
  store: StateStore;
  projects: ProjectRecord[];
}

async function fixture(projectCount = 1): Promise<RuntimeFixture> {
  const directory = await mkdtemp(join(tmpdir(), "agentfleet-runtime-test-"));
  const store = new StateStore(join(directory, "state"));
  await store.initialize();
  const projects: ProjectRecord[] = [];
  for (let index = 1; index <= projectCount; index += 1) {
    const root = join(directory, `project-${index}`);
    await mkdir(root);
    const project = await resolveProject(root, `project-${index}`);
    await store.addProject(project);
    projects.push(project);
  }
  return { directory, store, projects };
}

function command(
  project: ProjectRecord,
  attemptId: string,
  commandId: string,
  logicalSessionId: string,
  appServerEpoch: string,
): FleetCommand {
  const executionSegmentId = `segment-${logicalSessionId}`;
  return {
    attemptId,
    commandId,
    type: "turn.start",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    projectId: project.id,
    logicalSessionId,
    executionSegmentId,
    contentEpoch: 1,
    payload: { prompt: `hello from ${logicalSessionId}` },
    precondition: {
      executionSegmentId,
      expectedActiveTurnId: null,
      projectLeaseVersion: project.identityVersion,
    },
    transportGeneration: 1,
    appServerEpoch,
  };
}

function claimCommand(
  project: ProjectRecord,
  nativeThreadId: string,
  logicalSessionId: string,
  appServerEpoch: string,
): FleetCommand {
  return {
    attemptId: `attempt-claim-${nativeThreadId}`,
    commandId: `command-claim-${nativeThreadId}`,
    type: "thread.claim",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    projectId: project.id,
    logicalSessionId,
    executionSegmentId: `segment-${logicalSessionId}`,
    contentEpoch: 1,
    payload: {},
    precondition: {
      nativeThreadId,
      expectedActiveTurnId: null,
      projectLeaseVersion: project.identityVersion,
    },
    transportGeneration: 1,
    appServerEpoch,
  };
}

function releaseCommand(
  project: ProjectRecord,
  nativeThreadId: string,
  logicalSessionId: string,
  appServerEpoch: string,
): FleetCommand {
  return {
    attemptId: `attempt-release-${nativeThreadId}`,
    commandId: `command-release-${nativeThreadId}`,
    type: "thread.release",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    projectId: project.id,
    logicalSessionId,
    executionSegmentId: `segment-${logicalSessionId}`,
    contentEpoch: 1,
    payload: {},
    precondition: {
      nativeThreadId,
      threadControlVersion: 2,
      expectedActiveTurnId: null,
      projectLeaseVersion: project.identityVersion,
    },
    transportGeneration: 1,
    appServerEpoch,
  };
}

function captureCallbacks(runtime: AgentRuntime): { acks: Record<string, unknown>[]; registryChanges: { count: number } } {
  const acks: Record<string, unknown>[] = [];
  const registryChanges = { count: 0 };
  runtime.setCallbacks({
    onOutboxChanged: () => undefined,
    onVolatile: () => undefined,
    onCommandAck: (ack) => acks.push(ack),
    onRegistryChanged: () => {
      registryChanges.count += 1;
    },
  });
  return { acks, registryChanges };
}

function ackStates(acks: Record<string, unknown>[], attemptId: string): unknown[] {
  return acks
    .filter((ack) => ack.dispatchAttemptId === attemptId)
    .map((ack) => ack.state);
}

test("structured answers are one-shot, session-bound and invalidated on native resolution", async (t) => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: (cb) => (server = new FakeAppServer("epoch-input", cb)) });
  runtime.setTransportGeneration(1); captureCallbacks(runtime); await runtime.initialize(); t.after(() => runtime.shutdown());
  await store.setManagedThread({ nativeThreadId: "thread-input", projectId: project.id, logicalSessionId: "session-input", executionSegmentId: "segment-session-input", appServerEpoch: server.appServerEpoch, policyVerified: true, policyVersion: "remote-restricted-v1", contentEpoch: 1, createdAt: new Date().toISOString() });
  const request: ApprovalRecord = { approvalId: "input-1", nativeRequestId: 10, method: "item/tool/requestUserInput", actionHash: "input-hash", appServerEpoch: server.appServerEpoch, projectId: project.id, nativeThreadId: "thread-input", expiresAt: new Date(Date.now() + 60_000).toISOString(), state: "pending", params: { kind: "user_input", questions: [{ id: "q", header: "选择", question: "怎么继续？", options: [] }] }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await server.callbacks.onApproval(request);
  const reply = { ...command(project, "input-attempt", "input-command", "session-input", server.appServerEpoch), type: "input.respond" as const, payload: { answers: { q: { answers: ["继续开发"] } } }, precondition: { approvalId: request.approvalId, approvalVersion: 1, actionHash: request.actionHash, appServerEpoch: request.appServerEpoch } };
  await runtime.handleCommand({ ...reply, logicalSessionId: "other", commandId: "cross-session", attemptId: "cross-session" }, 1);
  assert.equal(server.inputCalls.length, 0);
  await runtime.handleCommand({ ...reply, type: "approval.decide_once", payload: { decision: "approve" }, commandId: "wrong-kind", attemptId: "wrong-kind" }, 1);
  assert.equal(server.inputCalls.length, 0);
  await runtime.handleCommand(reply, 1); await runtime.handleCommand({ ...reply, attemptId: "input-retry" }, 1);
  assert.equal(server.inputCalls.length, 1);
  assert.equal(store.snapshot().approvals[request.approvalId]?.state, "decided");
  const second = { ...request, approvalId: "input-2", nativeRequestId: 11 };
  await server.callbacks.onApproval(second); await server.callbacks.onApprovalResolved(11, server.appServerEpoch, "expired");
  assert.equal(store.snapshot().outbox.find(e => e.type === "approval.resolved" && e.payload.approvalId === second.approvalId)?.payload.resolution, "expired");
  assert.equal(store.snapshot().approvals[second.approvalId]?.state, "invalidated");
  await runtime.handleCommand({ ...reply, attemptId: "input-stale", commandId: "input-stale", precondition: { ...reply.precondition, approvalId: second.approvalId } }, 1);
  assert.equal(server.inputCalls.length, 1);
});

test("native lifecycle actions persist metadata, replay once and block turns while archived", async (t) => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: (cb) => (server = new FakeAppServer("epoch-native", cb)) });
  runtime.setTransportGeneration(1); captureCallbacks(runtime); await runtime.initialize(); t.after(() => runtime.shutdown());
  await store.setManagedThread({ nativeThreadId: "thread-native", projectId: project.id, logicalSessionId: "session-native", executionSegmentId: "segment-session-native", appServerEpoch: server.appServerEpoch, policyVerified: true, policyVersion: "remote-restricted-v1", contentEpoch: 1, createdAt: new Date().toISOString(), sessionCwd: project.root });
  const base = { ...command(project, "native-rename", "native-rename", "session-native", server.appServerEpoch), type: "thread.rename" as const, payload: { name: "新的标题" }, precondition: { nativeThreadId: "thread-native", expectedActiveTurnId: null, projectLeaseVersion: project.identityVersion } };
  await runtime.handleCommand(base, 1); await runtime.handleCommand({ ...base, attemptId: "native-retry" }, 1);
  assert.deepEqual(server.nativeCalls, ["rename"]); assert.equal(store.snapshot().managedThreads["thread-native"]?.title, "新的标题");
  await runtime.handleCommand({ ...base, type: "thread.archive", payload: {}, commandId: "archive", attemptId: "archive" }, 1);
  assert.equal(store.snapshot().managedThreads["thread-native"]?.archived, true);
  await runtime.handleCommand(command(project, "blocked-start", "blocked-start", "session-native", server.appServerEpoch), 1);
  assert.equal(server.startTurnCount, 0);
  await runtime.handleCommand({ ...base, type: "thread.unarchive", payload: {}, commandId: "restore", attemptId: "restore" }, 1);
  assert.equal(store.snapshot().managedThreads["thread-native"]?.archived, false);
  const compact = { ...command(project, "compact", "compact", "session-native", server.appServerEpoch), type: "turn.compact" as const, payload: {} };
  await runtime.handleCommand(compact, 1); await runtime.handleCommand({ ...compact, attemptId: "compact-retry" }, 1);
  assert.deepEqual(server.nativeCalls, ["rename", "archive", "unarchive", "compact"]);
  assert.equal(store.snapshot().managedThreads["thread-native"]?.activeTurnId, "native-compact");
  assert.equal(server.startTurnCount, 0, "native compaction must never be sent as a prompt");
  const stop = { ...command(project, "stop-terminals", "stop-terminals", "session-native", server.appServerEpoch), type: "thread.terminals.stop" as const, payload: {}, precondition: { nativeThreadId: "thread-native", executionSegmentId: "segment-session-native", expectedActiveTurnId: "native-compact", projectLeaseVersion: project.identityVersion } };
  await runtime.handleCommand({ ...stop, commandId: "wrong-stop", attemptId: "wrong-stop", precondition: { ...stop.precondition, nativeThreadId: "other-thread" } }, 1);
  assert.equal(server.nativeCalls.some(c=>c.startsWith("stop:")), false);
  await runtime.handleCommand(stop, 1); await runtime.handleCommand({ ...stop, attemptId: "stop-terminals-retry" }, 1);
  assert.equal(server.nativeCalls.filter(c=>c === "stop:thread-native").length, 1);
  assert.equal(store.snapshot().managedThreads["thread-native"]?.activeTurnId, "native-compact", "stopping terminals is not canceling a turn");
});

test("immutable command hash ignores delivery binding but detects semantic mutation", () => {
  const project = {
    id: "project-1",
    alias: "project",
    root: "/tmp/project",
    device: "1",
    inode: "2",
    identityVersion: 1,
    addedAt: "2026-01-01T00:00:00.000Z",
  } satisfies ProjectRecord;
  const first = command(project, "attempt-1", "command-1", "session-1", "epoch-1");
  const retried = { ...first, attemptId: "attempt-2", transportGeneration: 99, appServerEpoch: "epoch-2" };
  assert.equal(commandEnvelopeHash(retried), commandEnvelopeHash(first));
  assert.notEqual(commandEnvelopeHash({ ...retried, payload: { prompt: "changed" } }), commandEnvelopeHash(first));
  assert.notEqual(
    commandEnvelopeHash({ ...retried, clientMutationId: "mutation-b" }),
    commandEnvelopeHash({ ...first, clientMutationId: "mutation-a" }),
  );
  assert.equal(
    commandEnvelopeHash({ ...retried, state: "dispatching", payloadState: "present" }),
    commandEnvelopeHash({ ...first, state: "accepted", payloadState: "present" }),
  );
});

test("readiness allows an empty catalog and never validates an unreadable update", async t => {
  for (const writable of [true, false]) {
    const { store } = await fixture(0);
    const runtime = new AgentRuntime({ store, identity, pairing, support: { ...support, writable, readable: writable },
      appServerFactory: callbacks => new FakeAppServer("epoch-preflight", callbacks) });
    t.after(() => runtime.shutdown());
    assert.equal(runtime.readyForHealthCheck(), false);
    await runtime.initialize();
    assert.equal(runtime.readyForHealthCheck(), writable);
    assert.equal(runtime.getDiscoveryStatus().readiness, writable ? "ready" : "action_required");
    assert.equal(runtime.heartbeatPayload().readOnly, !writable);
  }
});

test("read-only sandbox restrictions retain service health for online diagnosis", async t => {
  const { store } = await fixture(0);
  const runtime = new AgentRuntime({ store, identity, pairing, support: { ...support, writable: false, readable: true },
    appServerFactory: callbacks => new FakeAppServer("epoch-read-only-health", callbacks) });
  t.after(() => runtime.shutdown());
  await runtime.initialize();
  assert.equal(runtime.readyForHealthCheck(), true);
  assert.equal(runtime.isWritable(), false);
  assert.equal(runtime.heartbeatPayload().readOnly, true);
});

test("host validates model settings before creating a thread and journals accepted settings", async (t) => {
  const { directory, store, projects } = await fixture();
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: (callbacks) => (server = new FakeAppServer("epoch-settings", callbacks)) });
  runtime.setTransportGeneration(1); captureCallbacks(runtime);
  await runtime.initialize(); t.after(() => runtime.shutdown());
  const invalid = command(projects[0]!, "attempt-invalid-model", "command-invalid-model", "session-settings", "epoch-settings");
  invalid.payload.settings = { model: "model-from-another-host" };
  await runtime.handleCommand(invalid, 1);
  assert.equal(server.createThreadCount, 0); assert.equal(server.startTurnCount, 0);
  const valid = command(projects[0]!, "attempt-valid-model", "command-valid-model", "session-settings", "epoch-settings");
  valid.payload.settings = { model: "host-model", effort: "high", mode: "default" };
  valid.payload.permissionProfile = "network"; valid.payload.permissionSource = "machine"; valid.payload.sessionTitle = "Stable cloud name";
  await runtime.handleCommand(valid, 1);
  assert.deepEqual(server.receivedSettings, valid.payload.settings);
  assert.equal(server.createdName, "Stable cloud name"); assert.equal(server.createdProfile, "network");
  assert.deepEqual(server.nativeCalls, [], "first-turn naming must not use the release-and-resume lifecycle action");
  assert.equal(Object.values(store.snapshot().managedThreads)[0]?.acceptedPermissions?.profile, "network");
  assert.equal(Object.values(store.snapshot().managedThreads)[0]?.title, "Stable cloud name");
  assert.equal(Object.values(store.snapshot().managedThreads)[0]?.acceptedSettings?.model, "host-model");
  assert.equal(store.snapshot().commandJournal[valid.commandId]?.state, "applied");
  const reopened = new StateStore(join(directory, "state")); await reopened.initialize();
  assert.equal(Object.values(reopened.snapshot().managedThreads)[0]?.acceptedSettings?.effort, "high");
});

test("host explicitly resets a previous plan before the next panel turn and persists the receipt", async (t) => {
  const { directory, store, projects } = await fixture();
  const project = projects[0]!;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => (server = new FakeAppServer("epoch-plan-reset", callbacks)) });
  runtime.setTransportGeneration(1); captureCallbacks(runtime);
  await runtime.initialize(); t.after(() => runtime.shutdown());
  await store.setManagedThread({ nativeThreadId: "thread-plan-reset", projectId: project.id, logicalSessionId: "session-plan-reset", executionSegmentId: "segment-session-plan-reset", appServerEpoch: server.appServerEpoch, policyVerified: true, policyVersion: "remote-restricted-v1", contentEpoch: 1, createdAt: new Date().toISOString(), sessionCwd: project.root,
    acceptedSettings: { model: "host-model", effort: "high", mode: "plan", acceptedAt: new Date().toISOString(), nativeTurnId: "prior-plan-turn" } });
  await runtime.handleCommand(command(project, "attempt-plan-reset", "command-plan-reset", "session-plan-reset", server.appServerEpoch), 1);
  assert.deepEqual(server.receivedSettings, { model: "host-model", effort: "high", mode: "default" });
  assert.equal(store.snapshot().managedThreads["thread-plan-reset"]?.acceptedSettings?.mode, "default");
  const reopened = new StateStore(join(directory, "state")); await reopened.initialize();
  assert.equal(reopened.snapshot().managedThreads["thread-plan-reset"]?.acceptedSettings?.mode, "default");
});

test("whole-plugin selection becomes one small routing skill instead of every bundled skill", async (t) => {
  const { store, projects } = await fixture();
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => (server = new FakeAppServer("epoch-plugin", callbacks)) });
  runtime.setTransportGeneration(1); captureCallbacks(runtime);
  await runtime.initialize(); t.after(() => runtime.shutdown());
  server.catalog = {
    models: [{ model: "host-model", displayName: "Host", efforts: ["low"], defaultEffort: "low" }], modes: ["default"], fetchedAt: new Date().toISOString(),
    plugins: [{ pluginId: "shopify@openai-curated-remote", pluginName: "Shopify" }],
    pluginSkills: [
      { pluginId: "shopify@openai-curated-remote", pluginName: "Shopify", name: "Admin GraphQL", description: "admin", path: "/skills/admin/SKILL.md" },
      { pluginId: "shopify@openai-curated-remote", pluginName: "Shopify", name: "Liquid", description: "themes", path: "/skills/liquid/SKILL.md" },
    ],
  };
  const selected = command(projects[0]!, "attempt-plugin", "command-plugin", "session-plugin", "epoch-plugin");
  selected.payload.plugins = [{ pluginId: "shopify@openai-curated-remote", pluginName: "Shopify" }];
  await runtime.handleCommand(selected, 1);
  assert.equal(server.receivedExtras?.pluginSkills?.length, 1);
  assert.equal(server.receivedExtras?.pluginSkills?.[0]?.name, "Shopify");
  const router = await readFile(server.receivedExtras!.pluginSkills![0]!.path, "utf8");
  assert.match(router, /explicitly selected.*Shopify/);
  assert.match(router, /Admin GraphQL/);
  assert.match(router, /do not load every bundled skill/);
});

test("terminal command replays a legal new-attempt lifecycle after process reopen without invoking", async () => {
  const { directory, store, projects } = await fixture();
  const project = projects[0] as ProjectRecord;
  let firstServer!: FakeAppServer;
  const firstRuntime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      firstServer = new FakeAppServer("epoch-1", callbacks);
      return firstServer;
    },
  });
  firstRuntime.setTransportGeneration(1);
  captureCallbacks(firstRuntime);
  await firstRuntime.initialize();
  const original = command(project, "attempt-1", "command-1", "session-1", "epoch-1");
  await firstRuntime.handleCommand(original, 1);
  assert.equal(firstServer.createThreadCount, 1);
  assert.equal(firstServer.startTurnCount, 1);
  assert.equal(
    store.snapshot().outbox.find((event) => event.type === "turn.started")?.appServerEpoch,
    "epoch-1",
  );
  assert.equal(store.snapshot().commandJournal[original.commandId]?.state, "applied");
  await firstRuntime.shutdown();

  const reopened = new StateStore(join(directory, "state"));
  await reopened.initialize();
  let secondServer!: FakeAppServer;
  const secondRuntime = new AgentRuntime({
    store: reopened,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      secondServer = new FakeAppServer("epoch-2", callbacks);
      return secondServer;
    },
  });
  secondRuntime.setTransportGeneration(1);
  const { acks } = captureCallbacks(secondRuntime);
  await secondRuntime.initialize();
  const retry = { ...original, attemptId: "attempt-2", appServerEpoch: "epoch-2" };
  await secondRuntime.handleCommand(retry, 1);
  assert.deepEqual(ackStates(acks, retry.attemptId), ["claimed", "invoking", "responded", "applied"]);
  assert.equal(secondServer.createThreadCount, 0);
  assert.equal(secondServer.startTurnCount, 0);

  const mutated = { ...retry, attemptId: "attempt-3", payload: { prompt: "changed" } };
  await secondRuntime.handleCommand(mutated, 1);
  assert.deepEqual(ackStates(acks, mutated.attemptId), ["invalidated"]);
  assert.equal(secondServer.startTurnCount, 0);
  await secondRuntime.shutdown();
});

test("same-project reservation rejects a racing Session immediately without an RPC side effect", async () => {
  const { store, projects } = await fixture();
  const project = projects[0] as ProjectRecord;
  const turn = deferred<TurnStartResult>();
  const entered = deferred<void>();
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      server = new FakeAppServer("epoch-1", callbacks);
      server.createThreadHook = async (target) => {
        const reservation = store.snapshot().projectReservations[target.id];
        assert.equal(reservation?.state, "starting");
        assert.equal(reservation?.appServerEpoch, server.appServerEpoch);
      };
      server.startTurnHook = async () => {
        entered.resolve();
        return turn.promise;
      };
      return server;
    },
  });
  runtime.setTransportGeneration(1);
  const { acks } = captureCallbacks(runtime);
  await runtime.initialize();
  const first = command(project, "attempt-1", "command-1", "session-1", "epoch-1");
  const second = command(project, "attempt-2", "command-2", "session-2", "epoch-1");
  const firstRun = runtime.handleCommand(first, 1);
  await entered.promise;
  await runtime.handleCommand(second, 1);
  assert.equal(server.createThreadCount, 1);
  assert.equal(server.startTurnCount, 1);
  assert.deepEqual(ackStates(acks, second.attemptId), ["claimed", "invalidated"]);
  assert.equal(
    (acks.find((ack) => ack.dispatchAttemptId === second.attemptId && ack.state === "invalidated")?.detail as { code?: unknown } | undefined)?.code,
    "PROJECT_BUSY",
  );
  turn.resolve({ nativeTurnId: "turn-1", status: "inProgress" });
  await firstRun;
  assert.equal(server.createThreadCount, 1, "the losing Session must not create an orphan thread");
  assert.equal(server.startTurnCount, 1);

  const afterActive = command(project, "attempt-3", "command-3", "session-3", "epoch-1");
  await runtime.handleCommand(afterActive, 1);
  assert.deepEqual(ackStates(acks, afterActive.attemptId), ["claimed", "invalidated"]);
  assert.equal(server.createThreadCount, 1, "active-turn rejection must happen before thread/start");
  assert.equal(server.startTurnCount, 1);
  assert.equal(store.snapshot().projectReservations[project.id], undefined);
  await runtime.shutdown();
});

test("turn dispatch does not clone the entire host state once per idle session", async t => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer("epoch-scale", callbacks);
    return server;
  }});
  t.after(async () => { await runtime.shutdown(); store.close(); });
  runtime.setTransportGeneration(1);
  await runtime.initialize();
  await store.update(state => {
    for (let index = 0; index < 250; index++) {
      const nativeThreadId = `idle-${index}`;
      state.managedThreads[nativeThreadId] = {
        nativeThreadId, projectId: project.id, logicalSessionId: `idle-session-${index}`,
        appServerEpoch: server.appServerEpoch, policyVersion: "remote-restricted-v1", policyVerified: true,
        contentEpoch: 1, createdAt: new Date().toISOString(),
      };
    }
  });
  const snapshot = t.mock.method(store, "snapshot");
  await runtime.handleCommand(command(project, "scale-attempt", "scale-command", "new-session", server.appServerEpoch), 1);
  assert.equal(server.startTurnCount, 1);
  assert.ok(snapshot.mock.callCount() < 80, `state clones must not scale with session count: ${snapshot.mock.callCount()}`);
});

test("detected external Codex activity blocks a remote turn before any App Server write", async (t) => {
  for (const executionState of ["running", "unknown"] as const) {
    await t.test(executionState, async () => {
      const { store, projects } = await fixture();
      const project = projects[0] as ProjectRecord;
      let server!: FakeAppServer;
      const runtime = new AgentRuntime({
        store,
        identity,
        pairing,
        support,
        appServerFactory: (callbacks) => {
          server = new FakeAppServer("epoch-1", callbacks);
          return server;
        },
      });
      runtime.setTransportGeneration(1);
      captureCallbacks(runtime);
      await runtime.initialize();
      await store.reconcileDiscoveredThreads(project.id, [{
        externalId: `external-${executionState}`,
        executionSegmentExternalId: `external-segment-${executionState}`,
        nativeThreadId: `native-external-${executionState}`,
        projectId: project.id,
        title: "Existing Codex work",
        archived: false,
        availability: "available",
        executionState,
        historyCompleteness: "unknown",
      }], server.appServerEpoch);

      const attempted = command(
        project,
        `attempt-external-${executionState}`,
        `command-external-${executionState}`,
        `session-external-${executionState}`,
        "epoch-1",
      );
      await runtime.handleCommand(attempted, 1);

      assert.equal(server.createThreadCount, 0);
      assert.equal(server.startTurnCount, 0);
      assert.equal(store.snapshot().commandJournal[attempted.commandId]?.state, "rejected");
      assert.deepEqual(store.snapshot().projectReservations, {});
      const rejection = store.snapshot().outbox.find(
        (event) =>
          event.type === "command.result" &&
          event.payload.commandId === attempted.commandId &&
          event.payload.state === "rejected",
      );
      assert.equal((rejection?.payload.detail as { code?: string } | undefined)?.code, "PROJECT_EXTERNAL_ACTIVITY");
      await runtime.shutdown();
    });
  }
});

for (const historyMode of ["legacy", "paginated"] as const) test(`an idle ${historyMode} host thread can be claimed, imported, and released for shared use`, async () => {
  const { store, projects } = await fixture();
  const project = projects[0] as ProjectRecord;
  const nativeThreadId = "thread-host-shared";
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      server = new FakeAppServer("epoch-shared", callbacks);
      server.listThreadsHook = async () => [{
        nativeThreadId,
        cwd: project.root,
        title: "Host conversation",
        executionState: "idle",
        historyMode,
      }];
      server.histories.set(nativeThreadId, {
        nativeThreadId,
        cwd: project.root,
        historyMode,
        executionState: "idle",
        updatedAt: 1_777_777_777,
        items: [
          { nativeTurnId: "turn-host-1", nativeItemId: "item-user-1", item: { type: "userMessage", id: "item-user-1", content: [{ type: "text", text: "from host" }] } },
          { nativeTurnId: "turn-host-1", nativeItemId: "item-agent-1", item: { type: "agentMessage", id: "item-agent-1", text: "host reply" } },
        ],
      });
      return server;
    },
  });
  runtime.setTransportGeneration(1);
  const { acks } = captureCallbacks(runtime);
  await runtime.initialize();
  assert.equal(store.snapshot().discoveredThreads[nativeThreadId]?.projectId, project.id);

  const claim = claimCommand(project, nativeThreadId, "session-shared", server.appServerEpoch);
  await runtime.handleCommand(claim, 1);

  assert.equal(store.snapshot().commandJournal[claim.commandId]?.error, undefined);
  assert.deepEqual(ackStates(acks, claim.attemptId), ["claimed", "invoking", "responded", "applied"]);
  assert.equal(server.resumeCount, 1);
  assert.equal(server.unsubscribeCount, 1);
  const managed = store.snapshot().managedThreads[nativeThreadId];
  assert.equal(managed?.origin, "host_claimed");
  assert.equal(managed?.historyMode, historyMode);
  assert.equal(managed?.historyCursor, "item-agent-1");
  assert.equal(managed?.subscribed, false);
  assert.equal(store.snapshot().discoveredThreads[nativeThreadId], undefined);
  assert.equal(
    store.snapshot().outbox.filter((event) => event.type === "item.completed" && event.payload.synchronizedFromHost === true).length,
    2,
  );

  const release = releaseCommand(project, nativeThreadId, "session-shared", server.appServerEpoch);
  const unsubscribe = server.unsubscribeThread.bind(server);
  server.unsubscribeThread = async () => { throw new AgentError("THREAD_RELEASE_PENDING", "fixture writer still active"); };
  const blockedRelease = { ...release, commandId: "blocked-release", attemptId: "blocked-release" };
  await runtime.handleCommand(blockedRelease, 1);
  assert.equal(store.snapshot().commandJournal[blockedRelease.commandId]?.error?.code, "THREAD_RELEASE_PENDING");
  assert.ok(store.snapshot().managedThreads[nativeThreadId]);
  assert.equal(store.snapshot().outbox.some(event => event.type === "thread.released" && event.nativeThreadId === nativeThreadId), false);
  server.unsubscribeThread = unsubscribe;
  await runtime.handleCommand(release, 1);
  assert.equal(store.snapshot().commandJournal[release.commandId]?.error, undefined);
  assert.deepEqual(ackStates(acks, release.attemptId), ["claimed", "invoking", "responded", "applied"]);
  assert.equal(store.snapshot().managedThreads[nativeThreadId], undefined);
  assert.equal(
    store.snapshot().outbox.some((event) => event.type === "thread.released" && event.nativeThreadId === nativeThreadId),
    true,
  );
  assert.equal(server.unsubscribeCount, 2);
  const firstBinding = store.snapshot().nativeThreadBindings[nativeThreadId]!;
  assert.equal(firstBinding.managementRevision, 3);
  assert.equal(firstBinding.logicalSessionId, "session-shared");
  assert.equal(store.snapshot().discoveredThreads[nativeThreadId]?.externalId, "session-shared");
  assert.equal(store.snapshot().discoveredThreads[nativeThreadId]?.historyMode, historyMode);
  for (let index = 0; index < 10; index += 1) {
    await (runtime as unknown as { reconcileExistingThreads(): Promise<void> }).reconcileExistingThreads();
    assert.equal(store.snapshot().discoveredThreads[nativeThreadId]?.externalId, "session-shared");
    await runtime.handleCommand({ ...claim, commandId: `repeat-claim-${index}`, attemptId: `repeat-claim-${index}` }, 1);
    await runtime.handleCommand({ ...release, commandId: `repeat-release-${index}`, attemptId: `repeat-release-${index}` }, 1);
    assert.equal(store.snapshot().nativeThreadBindings[nativeThreadId]?.managementRevision, 5 + index * 2);
    assert.equal(store.snapshot().nativeThreadBindings[nativeThreadId]?.logicalSessionId, firstBinding.logicalSessionId);
  }
  const reopened = new StateStore(store.dataDir);
  await reopened.initialize();
  assert.equal(reopened.snapshot().nativeThreadBindings[nativeThreadId]?.managementRevision, 23);
  assert.equal(reopened.snapshot().managedThreads[nativeThreadId], undefined);
  reopened.close();
  await runtime.shutdown();
});

test("large claim imports release the writer first, yield to IO, and atomically checkpoint batches", async t => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  const nativeThreadId = "large-host-thread";
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer("epoch-large", callbacks);
    server.listThreadsHook = async () => [{ nativeThreadId, cwd: project.root, title: "Large", executionState: "idle", historyMode: "paginated" }];
    server.histories.set(nativeThreadId, { nativeThreadId, cwd: project.root, executionState: "idle", historyMode: "paginated", updatedAt: 1,
      items: Array.from({ length: 257 }, (_, index) => ({ nativeTurnId: "turn", nativeItemId: `item-${index}`,
        item: { type: "agentMessage", id: `item-${index}`, text: "history" } })) });
    return server;
  } });
  t.after(async () => { await runtime.shutdown(); store.close(); });
  runtime.setTransportGeneration(1);
  await runtime.initialize();
  const append = store.appendHistoryBatch.bind(store);
  let batches = 0;
  let ioRan = false;
  store.appendHistoryBatch = async (...args) => {
    assert.equal(server.unsubscribeCount, 1, "writer must be released before importing history");
    if (batches++ === 0) setImmediate(() => { ioRan = true; });
    else assert.equal(ioRan, true, "socket and timer callbacks must run between batches");
    const imported = await append(...args);
    assert.equal(store.snapshot().managedThreads[nativeThreadId]?.historyCursor, args[2]);
    return imported;
  };
  const claim = claimCommand(project, nativeThreadId, "large-session", server.appServerEpoch);
  await runtime.handleCommand(claim, 1);
  assert.equal(store.snapshot().commandJournal[claim.commandId]?.state, "applied");
  assert.equal(batches, 9);
  assert.equal(store.snapshot().outbox.filter(e => e.payload.synchronizedFromHost).length, 257);
  const thread = store.snapshot().managedThreads[nativeThreadId]!;
  const before = store.snapshot().outbox.length;
  await assert.rejects(append(nativeThreadId, [{ machineId: pairing.machineId, producerEpoch: runtime.producerEpoch,
    nativeThreadId, executionSegmentId: thread.executionSegmentId!, contentEpoch: 99, type: "item.completed", payload: {} }], "bad-cursor"));
  assert.equal(store.snapshot().outbox.length, before);
  assert.equal(store.snapshot().managedThreads[nativeThreadId]?.historyCursor, "item-256");
});

for (const snapshotIds of [true, false]) test(`${snapshotIds ? "ACP replay" : "stable native"} history distinguishes routine ID remapping from a missing cursor`, async t => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  const nativeThreadId = "history-identity-test";
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer("epoch-history-identity", callbacks);
    return server;
  }});
  t.after(async () => { await runtime.shutdown(); store.close(); });
  await runtime.initialize();
  await store.setManagedThread({nativeThreadId, projectId:project.id, logicalSessionId:"history-session",
    executionSegmentId:"history-segment", appServerEpoch:server.appServerEpoch, policyVersion:"remote-restricted-v1",
    policyVerified:true, contentEpoch:1, createdAt:new Date().toISOString()});
  const snapshot: ThreadHistorySnapshot = {nativeThreadId, cwd:project.root, historyMode:"legacy", executionState:"idle",
    updatedAt:null, ...(snapshotIds ? {itemIdStability:"snapshot" as const} : {}),
    items:[{nativeTurnId:"history", nativeItemId:"history:0", item:{id:"history:0", type:"agentMessage", text:"Existing reply"}}]};
  const sync = () => (runtime as unknown as {syncManagedHistory(thread:ManagedThread, snapshot:ThreadHistorySnapshot, importExisting:boolean):Promise<number>})
    .syncManagedHistory(store.managedThread(nativeThreadId)!, snapshot, true);
  assert.equal(await sync(), 1, "first claim still imports available history");
  for (let round = 1; round <= 3; round++) {
    const liveId = `live-turn-${round}:reply`;
    await server.callbacks.onEvent({type:"item.completed", nativeThreadId, nativeTurnId:`live-turn-${round}`, nativeItemId:liveId,
      payload:{item:{id:liveId, type:"agentMessage", text:`Reply ${round}`}}}, server.appServerEpoch);
    assert.equal(store.managedThread(nativeThreadId)?.historyCursor, liveId);
    snapshot.items.push({nativeTurnId:"history", nativeItemId:`history:${round}`, item:{id:`history:${round}`, type:"agentMessage", text:`Reply ${round}`}});
    assert.equal(await sync(), 0, "restoration never imports the already delivered turn again");
    assert.equal(store.managedThread(nativeThreadId)?.historyCursor, `history:${round}`);
  }
  const warnings = store.snapshot().outbox.filter(e => e.type === "agent.warning" && e.payload.code === "HISTORY_CURSOR_REBASED");
  assert.equal(warnings.length, snapshotIds ? 0 : 3, "stable native IDs must retain the real missing-cursor warning");
  snapshot.items.push({nativeTurnId:"history", nativeItemId:"history:4", item:{id:"history:4", type:"agentMessage", text:"New native reply"}});
  assert.equal(await sync(), 1, "a matching checkpoint still imports new native history");
  assert.equal(await sync(), 0, "repeated sync remains idempotent");
  assert.equal(store.snapshot().outbox.filter(e => e.type === "item.completed").length, 5);
});

test("Codex legacy replay matches remapped replies across turns and imports only subsequent history", async t => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  const nativeThreadId = "codex-legacy-reply";
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({store, identity, pairing, support, appServerFactory: callbacks =>
    server = new FakeAppServer("epoch-replay", callbacks)});
  t.after(async () => { await runtime.shutdown(); store.close(); });
  await runtime.initialize();
  await store.setManagedThread({nativeThreadId, projectId:project.id, logicalSessionId:"history-session",
    executionSegmentId:"history-segment", appServerEpoch:server.appServerEpoch, policyVersion:"remote-restricted-v1",
    policyVerified:true, contentEpoch:1, createdAt:new Date().toISOString()});
  const snapshot: ThreadHistorySnapshot = {nativeThreadId, cwd:project.root, historyMode:"legacy",
    executionState:"idle", updatedAt:null, items:[]};
  const sync = () => (runtime as unknown as {syncManagedHistory(thread:ManagedThread, snapshot:ThreadHistorySnapshot, importExisting:boolean):Promise<number>})
    .syncManagedHistory(store.managedThread(nativeThreadId)!, snapshot, true);
  function replay(turnId: string, text: string) {
    const id = `item-${snapshot.items.length + 1}`;
    snapshot.items.push({nativeTurnId:turnId, nativeItemId:id, item:{id, type:"agentMessage", text}});
  }
  async function live(turnId: string) {
    const id = `msg_${turnId}`;
    await server.callbacks.onEvent({type:"item.completed", nativeThreadId, nativeTurnId:turnId, nativeItemId:id,
      payload:{item:{id, type:"agentMessage", text:"Same answer"}}}, server.appServerEpoch);
  }
  function warnings() {
    return store.snapshot().outbox.filter(e => e.payload.code === "HISTORY_CURSOR_REBASED").length;
  }
  for (const turn of ["first", "second"]) {
    await live(turn);
    replay(turn, "Same answer");
    replay(turn, "Host-only follow-up");
    assert.equal(await sync(), 1);
    assert.equal(await sync(), 0);
    assert.equal(warnings(), 0);
  }
  assert.equal(store.snapshot().outbox.filter(e => e.payload.synchronizedFromHost).length, 2);
  await live("third");
  replay("third", "Different answer");
  assert.equal(await sync(), 0);
  assert.equal(warnings(), 1, "same text in an earlier turn cannot mask a missing reply");
  await live("fourth");
  replay("fourth", "Same answer");
  replay("fourth", "Same answer");
  assert.equal(await sync(), 0);
  assert.equal(warnings(), 2, "ambiguous replies cannot establish the boundary");
});

test("validated read-only discovery stays available without enabling writes", async () => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  const runtime = new AgentRuntime({ store, identity, pairing,
    support: { ...support, writable: false, supported: false, readable: true, readOnlyReasons: ["write sandbox not validated"] },
    appServerFactory: (callbacks) => {
      const server = new FakeAppServer("epoch-readonly", callbacks);
      server.listThreadsHook = async () => [{ nativeThreadId: "readable-thread", cwd: project.root, title: "existing", executionState: "idle" }];
      return server;
    },
  });
  await runtime.initialize();
  assert.ok(store.snapshot().discoveredThreads["readable-thread"]);
  assert.equal(runtime.isWritable(), false);
  assert.deepEqual((runtime.helloPayload().capabilities as { commandTypes: string[] }).commandTypes, []);
  await runtime.shutdown();
});

test("background discovery preserves a completed catalog but never conceals initial scans, failures or new epochs", async t => {
  const { store, projects } = await fixture();
  const threads: DiscoveredThreadSummary[] = [{ nativeThreadId: "background-thread", cwd: projects[0]!.root, title: "existing", executionState: "idle" }];
  let pending = deferred<DiscoveredThreadSummary[]>();
  let server!: FakeAppServer;
  let epoch = 0;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer(`epoch-background-${++epoch}`, callbacks);
    server.listThreadsHook = () => pending.promise;
    return server;
  } });
  t.after(() => runtime.shutdown());
  const { registryChanges } = captureCallbacks(runtime);
  const initial = runtime.initialize();
  await waitFor(() => !!server && server.listCount === 1, "initial discovery did not start");
  assert.equal(runtime.getDiscoveryStatus().state, "scanning");
  assert.equal(runtime.getDiscoveryStatus().backgroundSync, false);
  pending.resolve(threads); await initial;
  const completed = runtime.getDiscoveryStatus();
  assert.equal(completed.state, "ready");
  assert.equal(completed.scannedPages, 1);
  pending = deferred();
  const refreshing = runtime.refreshCatalog();
  await waitFor(() => server.listCount === 2, "background discovery did not start");
  const inFlight = runtime.getDiscoveryStatus();
  assert.equal(runtime.readyForHealthCheck(), true, "A same-epoch background scan must not suppress a proven worker health acknowledgement");
  assert.equal(inFlight.state, "ready");
  assert.equal(inFlight.backgroundSync, true);
  assert.equal(inFlight.readiness, "ready");
  for (const key of ["scannedPages", "scannedCount", "discoveredSessions", "lastSuccessfulAt", "scanId"]) assert.equal(inFlight[key], completed[key]);
  pending.resolve(threads); await refreshing;
  assert.equal(runtime.getDiscoveryStatus().backgroundSync, false);
  server.listThreadsHook = async () => { throw new Error("scan unavailable"); };
  const beforeFailure = registryChanges.count;
  await assert.rejects(runtime.refreshCatalog(), { code: "CATALOG_REFRESH_FAILED" });
  assert.equal(runtime.getDiscoveryStatus().state, "error");
  assert.equal(runtime.getDiscoveryStatus().readiness, "action_required");
  assert.equal(runtime.readyForHealthCheck(), false, "A failed scan cannot validate an update");
  assert.ok(registryChanges.count > beforeFailure);
  pending = deferred(); server.listThreadsHook = () => pending.promise;
  const beforeRetry = server.listCount;
  const retry = runtime.refreshCatalog();
  await waitFor(() => server.listCount > beforeRetry, "retry discovery did not start");
  assert.equal(runtime.getDiscoveryStatus().state, "scanning");
  assert.equal(runtime.getDiscoveryStatus().backgroundSync, false);
  pending.resolve(threads); await retry;
  pending = deferred();
  const reconnecting = runtime.reconnectRuntime();
  await waitFor(() => epoch === 2 && server.listCount === 1, "new epoch discovery did not start");
  assert.equal(runtime.readyForHealthCheck(), false, "A new runtime must complete its own initial scan");
  assert.equal(runtime.getDiscoveryStatus().state, "scanning");
  assert.equal(runtime.getDiscoveryStatus().backgroundSync, false);
  assert.equal(runtime.readyForHealthCheck(), false);
  pending.resolve(threads); await reconnecting;
  assert.equal(runtime.getDiscoveryStatus().state, "ready");
});

test("CLI file changes discover sessions and import shared history into the same binding; runtime events use index-only listing", async t => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  const home = await mkdtemp(join(tmpdir(), "agentfleet-event-home-"));
  const day = join(home, "sessions/2026/09/06"); await mkdir(day, { recursive: true });
  const nativeThreadId = "event-shared-thread";
  await store.setManagedThread({ nativeThreadId, projectId: project.id,
    logicalSessionId: "same-cloud-session", executionSegmentId: "same-segment",
    appServerEpoch: "event-epoch", policyVersion: "remote-restricted-v1", policyVerified: false,
    contentEpoch: 1, createdAt: new Date().toISOString(), historySyncInitialized: true, historyItemCount: 0, subscribed: false });
  let server!: FakeAppServer; let indexOnly = false;
  let threads: DiscoveredThreadSummary[] = [];
  const runtime = new AgentRuntime({ store, identity, pairing, support: { ...support, codexProfile: { id: "default", osAccount: "fixture", codexHome: home, hostCodexPath: null, hostCodexVersion: null, runtimePath: "/fixture/codex", runtimeVersion: "0.154.0", source: "managed" } }, catalogHome: home,
    catalogSyncTiming: { debounceMs: 10, maxWaitMs: 30, minIntervalMs: 30 },
    appServerFactory: callbacks => {
      server = new FakeAppServer("event-epoch", callbacks);
      return Object.assign(server, { listThreadPage: async (_cursor: string | null, options?: { useStateDbOnly: boolean }) => {
        server.listCount++; indexOnly = options?.useStateDbOnly ?? false; return { threads, nextCursor: null };
      } });
    } });
  t.after(() => runtime.shutdown()); captureCallbacks(runtime); await runtime.initialize();
  assert.equal(runtime.getDiscoveryStatus().syncMode, "events");
  threads = [{ nativeThreadId: "new-cli-thread", cwd: project.root, title: "CLI-created", executionState: "idle", historyMode: "legacy" }];
  server.histories.set(nativeThreadId, { nativeThreadId, cwd: project.root, rolloutPath: join(day, "rollout-fixture.jsonl"), historyMode: "legacy", executionState: "idle", updatedAt: 1,
    items: [{ nativeTurnId: "host-turn", nativeItemId: "host-item", item: { id: "host-item", type: "agentMessage", text: "fixture reply" } }] });
  const usageCounts = { input_tokens: 8, output_tokens: 2, cached_input_tokens: 3, reasoning_output_tokens: 1, total_tokens: 10 };
  await writeFile(join(day, "rollout-fixture.jsonl"), JSON.stringify({ type: "session_meta", payload: { id: nativeThreadId } }) + "\n" +
    JSON.stringify({ type: "event_msg", timestamp: "2026-01-01T00:00:00Z", payload: { type: "token_count", info: { total_token_usage: usageCounts, last_token_usage: usageCounts } } }) + "\n");
  await waitFor(() => !!store.snapshot().discoveredThreads["new-cli-thread"] && store.snapshot().managedThreads[nativeThreadId]?.historyCursor === "host-item", "file change did not import catalog and history");
  assert.equal(indexOnly, false);
  const imported = store.snapshot().outbox.filter(event => event.nativeItemId === "host-item");
  assert.equal(imported.length, 1);
  assert.equal(imported[0]?.logicalSessionId, "same-cloud-session");
  assert.equal(store.snapshot().managedThreads[nativeThreadId]?.nativeThreadId, nativeThreadId);
  const before = server.listCount;
  server.callbacks.onCatalogChanged?.("stale-epoch"); await new Promise(resolve => setTimeout(resolve, 60)); assert.equal(server.listCount, before);
  server.callbacks.onCatalogChanged?.(server.appServerEpoch);
  await waitFor(() => server.listCount > before, "App Server notification did not refresh index");
  assert.equal(indexOnly, true);
  await waitFor(() => runtime.getDiscoveryStatus().backgroundSync === false, "sync incomplete");
  assert.equal(store.snapshot().outbox.filter(event => event.nativeItemId === "host-item").length, 1, "history not duplicated");
  assert.equal(server.resumeCount, 0, "watching must never take over or start a real session");
  const usageEvents = store.snapshot().outbox.filter(event => event.type === "thread.usage");
  assert.equal(usageEvents.length, 1, "host usage is imported once across repeated scans");
  assert.equal(usageEvents[0]?.logicalSessionId, "same-cloud-session");
  assert.equal(usageEvents[0]?.occurredAt, "2026-01-01T00:00:00.000Z");

});

test("501 sessions discover incrementally without removing prior pages", async () => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  const runtime = new AgentRuntime({ store, identity, pairing, support,
    appServerFactory: (callbacks) => {
      const server = new FakeAppServer("epoch-pages", callbacks);
      return Object.assign(server, { listThreadPage: async (cursor: string | null) => {
        const start = Number(cursor ?? 0);
        const stop = Math.min(start + 100, 501);
        return { threads: Array.from({ length: stop - start }, (_, index) => ({ nativeThreadId: `paged-${start + index}`, cwd: project.root, title: "existing", executionState: "idle" as const })), nextCursor: stop === 501 ? null : String(stop) };
      } });
    },
  });
  await runtime.initialize();
  assert.equal(Object.keys(store.snapshot().discoveredThreads).length, 500);
  assert.equal(store.snapshot().projectDiscovery[project.id]?.state, "unavailable");
  await waitFor(() => Object.keys(store.snapshot().discoveredThreads).length === 501, "continuation did not discover session 501");
  assert.equal(store.snapshot().projectDiscovery[project.id]?.state, "healthy");
  assert.equal(store.snapshot().discoveredThreads["paged-0"]?.availability, "available");
  await runtime.shutdown();
});

test("shared history polling rotates beyond the first 25 managed sessions", async () => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  for (let index = 0; index < 30; index += 1) {
    await store.setManagedThread({ nativeThreadId: `history-${index}`, projectId: project.id,
      logicalSessionId: `history-session-${index}`, executionSegmentId: `history-segment-${index}`,
      appServerEpoch: "epoch-history", policyVersion: "remote-restricted-v1", policyVerified: false,
      contentEpoch: 1, createdAt: new Date().toISOString(), historySyncInitialized: true, subscribed: false,
    });
  }
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support,
    appServerFactory: (callbacks) => (server = new FakeAppServer("epoch-history", callbacks)),
  });
  await runtime.initialize();
  await (runtime as unknown as { reconcileExistingThreads(): Promise<void> }).reconcileExistingThreads();
  assert.equal(new Set(server.readIds).size, 30);
  await runtime.shutdown();
});

test("thread discovery is a current-epoch fail-closed Project write fence", async (t) => {
  await t.test("a successful empty scan permits a remote turn", async () => {
    const { store, projects } = await fixture();
    const project = projects[0] as ProjectRecord;
    let server!: FakeAppServer;
    const runtime = new AgentRuntime({
      store,
      identity,
      pairing,
      support,
      appServerFactory: (callbacks) => {
        server = new FakeAppServer("epoch-current", callbacks);
        return server;
      },
    });
    runtime.setTransportGeneration(1);
    captureCallbacks(runtime);
    await runtime.initialize();

    assert.equal(store.snapshot().projectDiscovery[project.id]?.state, "healthy");
    assert.equal(store.snapshot().projectDiscovery[project.id]?.appServerEpoch, server.appServerEpoch);
    const allowed = command(project, "attempt-discovery-ok", "command-discovery-ok", "session-discovery-ok", server.appServerEpoch);
    await runtime.handleCommand(allowed, 1);
    assert.equal(server.createThreadCount, 1);
    assert.equal(server.startTurnCount, 1);
    assert.equal(store.snapshot().commandJournal[allowed.commandId]?.state, "applied");
    await runtime.shutdown();
  });

  await t.test("a failed scan cannot reuse a healthy snapshot from an older epoch", async () => {
    const { store, projects } = await fixture();
    const project = projects[0] as ProjectRecord;
    await store.reconcileDiscoveredThreads(project.id, [], "epoch-old");
    const oldSuccess = store.snapshot().projectDiscovery[project.id]?.lastSuccessfulAt;
    let server!: FakeAppServer;
    const runtime = new AgentRuntime({
      store,
      identity,
      pairing,
      support,
      appServerFactory: (callbacks) => {
        server = new FakeAppServer("epoch-current", callbacks);
        server.listThreadsHook = async () => {
          throw new AgentError("APP_SERVER_RPC_ERROR", "thread/list failed");
        };
        return server;
      },
    });
    runtime.setTransportGeneration(1);
    const { acks } = captureCallbacks(runtime);
    await runtime.initialize();

    const discovery = store.snapshot().projectDiscovery[project.id];
    assert.equal(discovery?.state, "unavailable");
    assert.equal(discovery?.appServerEpoch, server.appServerEpoch);
    assert.equal(discovery?.lastSuccessfulAt, oldSuccess);
    const rejected = command(
      project,
      "attempt-discovery-failed",
      "command-discovery-failed",
      "session-discovery-failed",
      server.appServerEpoch,
    );
    await runtime.handleCommand(rejected, 1);

    assert.equal(server.createThreadCount, 0);
    assert.equal(server.startTurnCount, 0);
    assert.deepEqual(store.snapshot().projectReservations, {});
    assert.equal(store.snapshot().commandJournal[rejected.commandId]?.state, "rejected");
    assert.deepEqual(ackStates(acks, rejected.attemptId), ["claimed", "invalidated"]);
    assert.equal(
      (acks.find((ack) => ack.dispatchAttemptId === rejected.attemptId && ack.state === "invalidated")?.detail as { code?: unknown } | undefined)?.code,
      "PROJECT_DISCOVERY_UNAVAILABLE",
    );
    await runtime.shutdown();
  });
});

test("global Codex discovery registers projects outside the installer cwd and groups their sessions", async () => {
  const { directory, store, projects } = await fixture();
  const repository = join(directory, "other-workspace", "alpha");
  const nested = join(repository, "packages", "api");
  const scratch = join(directory, "scratch");
  await mkdir(join(repository, ".git"), { recursive: true });
  await mkdir(nested, { recursive: true });
  await mkdir(scratch, { recursive: true });
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      server = new FakeAppServer("epoch-global", callbacks);
      server.listThreadsHook = async () => [
        { nativeThreadId: "thread-alpha-root", cwd: repository, title: "Alpha root", executionState: "idle" },
        { nativeThreadId: "thread-alpha-nested", cwd: nested, title: "Alpha API", executionState: "running" },
        { nativeThreadId: "thread-scratch", cwd: scratch, title: "Scratch", executionState: "idle" },
      ];
      return server;
    },
  });
  captureCallbacks(runtime);
  await runtime.initialize();

  const state = store.snapshot();
  const alpha = state.projects.find((project) => project.root === repository);
  const expectedScratch = await discoverProjectFromCwd(scratch, state.projects);
  const scratchProject = state.projects.find((project) => project.root === expectedScratch.root);
  assert.ok(alpha);
  assert.ok(scratchProject);
  assert.equal(state.projects.length, projects.length + 2, "installer cwd is a seed, not a discovery boundary");
  assert.equal(state.discoveredThreads["thread-alpha-root"]?.projectId, alpha.id);
  assert.equal(state.discoveredThreads["thread-alpha-nested"]?.projectId, alpha.id);
  assert.equal(state.discoveredThreads["thread-scratch"]?.projectId, scratchProject.id);
  const hello = runtime.helloPayload() as { projects: Array<{ externalId: string }>; sessions: Array<{ projectExternalId: string }> };
  assert.ok(hello.projects.some((project) => project.externalId === alpha.id));
  assert.equal(hello.sessions.filter((session) => session.projectExternalId === alpha.id).length, 2);
  assert.equal(server.listCount, 1, "discovery must use one global thread/list scan");
  await runtime.shutdown();
});

test("different projects are not globally serialized", async () => {
  const { store, projects } = await fixture(2);
  const firstProject = projects[0] as ProjectRecord;
  const secondProject = projects[1] as ProjectRecord;
  const bothEntered = deferred<void>();
  const turns = new Map<string, Deferred<TurnStartResult>>();
  let entries = 0;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      server = new FakeAppServer("epoch-1", callbacks);
      server.startTurnHook = async (_thread, project) => {
        const pending = deferred<TurnStartResult>();
        turns.set(project.id, pending);
        entries += 1;
        if (entries === 2) bothEntered.resolve();
        return pending.promise;
      };
      return server;
    },
  });
  runtime.setTransportGeneration(1);
  captureCallbacks(runtime);
  await runtime.initialize();
  const firstRun = runtime.handleCommand(command(firstProject, "attempt-1", "command-1", "session-1", "epoch-1"), 1);
  const secondRun = runtime.handleCommand(command(secondProject, "attempt-2", "command-2", "session-2", "epoch-1"), 1);
  await Promise.race([
    bothEntered.promise,
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("commands were globally serialized")), 1_000)),
  ]);
  turns.get(firstProject.id)?.resolve({ nativeTurnId: "turn-1", status: "inProgress" });
  turns.get(secondProject.id)?.resolve({ nativeTurnId: "turn-2", status: "inProgress" });
  await Promise.all([firstRun, secondRun]);
  assert.equal(server.startTurnCount, 2);
  await runtime.shutdown();
});

test("a completion notification preceding turn/start response cannot resurrect an active turn", async () => {
  const { store, projects } = await fixture();
  const project = projects[0] as ProjectRecord;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      server = new FakeAppServer("epoch-1", callbacks);
      server.startTurnHook = async (thread) => {
        await server.callbacks.onEvent(
          {
            type: "turn.completed",
            nativeThreadId: thread.nativeThreadId,
            nativeTurnId: "turn-early",
            payload: { turn: { id: "turn-early", status: "completed" } },
          },
          server.appServerEpoch,
        );
        return { nativeTurnId: "turn-early", status: "inProgress" };
      };
      return server;
    },
  });
  runtime.setTransportGeneration(1);
  captureCallbacks(runtime);
  await runtime.initialize();
  await runtime.handleCommand(command(project, "attempt-1", "command-1", "session-1", "epoch-1"), 1);
  const thread = Object.values(store.snapshot().managedThreads)[0];
  assert.equal(thread?.activeTurnId, undefined);
  assert.equal(thread?.lastTurnId, "turn-early");
  assert.equal(thread?.lastTurnStatus, "completed");
  assert.equal(
    store.snapshot().outbox.some((event) => event.type === "turn.started" && event.nativeTurnId === "turn-early"),
    false,
  );
  const appliedProof = store.snapshot().outbox.find(
    (event) => event.type === "command.result" && event.payload.commandId === "command-1" && event.payload.state === "applied",
  );
  assert.ok(appliedProof);
  assert.equal(appliedProof.appServerEpoch, "epoch-1");
  assert.equal(appliedProof.payload.commandType, "turn.start");
  assert.deepEqual(appliedProof.payload.detail, {
    nativeThreadId: thread?.nativeThreadId,
    nativeTurnId: "turn-early",
    status: "completed",
  });
  await runtime.shutdown();
});

test("a fresh App Server epoch safely resumes an idle thread but cannot cancel an old turn", async () => {
  const { store, projects } = await fixture();
  const project = projects[0] as ProjectRecord;
  const oldThread: ManagedThread = {
    nativeThreadId: "thread-old",
    projectId: project.id,
    logicalSessionId: "session-old",
    executionSegmentId: "segment-session-old",
    appServerEpoch: "epoch-old",
    policyVersion: "remote-restricted-v1",
    policyVerified: true,
    contentEpoch: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  await store.setManagedThread(oldThread);
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      server = new FakeAppServer("epoch-new", callbacks);
      return server;
    },
  });
  runtime.setTransportGeneration(1);
  const { acks } = captureCallbacks(runtime);
  await runtime.initialize();

  const subsequent = command(project, "attempt-1", "command-1", "session-old", "epoch-new");
  await runtime.handleCommand(subsequent, 1);
  assert.deepEqual(ackStates(acks, subsequent.attemptId), ["claimed", "invoking", "responded", "applied"]);
  assert.equal(server.createThreadCount, 0);
  assert.equal(server.resumeCount, 1);
  assert.equal(server.startTurnCount, 1);

  await store.updateManagedThread(oldThread.nativeThreadId, (thread) => {
    thread.appServerEpoch = "epoch-old";
    thread.activeTurnId = "turn-old";
    thread.lastTurnId = "turn-old";
    thread.lastTurnStatus = "inProgress";
  });
  const cancel: FleetCommand = {
    ...command(project, "attempt-2", "command-2", "session-old", "epoch-new"),
    type: "turn.cancel",
    payload: {},
    precondition: { nativeTurnId: "turn-old", turnControlVersion: 1 },
  };
  await runtime.handleCommand(cancel, 1);
  assert.deepEqual(ackStates(acks, cancel.attemptId), ["claimed", "invalidated"]);
  assert.equal(
    (acks.find((ack) => ack.dispatchAttemptId === cancel.attemptId && ack.state === "invalidated")?.detail as { code?: unknown } | undefined)?.code,
    "THREAD_READ_ONLY",
  );
  assert.equal(server.interruptTurnCount, 0);
  await runtime.shutdown();
});

test("Steer targets only the exact active turn and emits an auditable result", async () => {
  const { store, projects } = await fixture();
  const project = projects[0] as ProjectRecord;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => (server = new FakeAppServer("epoch-steer", callbacks)),
  });
  runtime.setTransportGeneration(1);
  const { acks } = captureCallbacks(runtime);
  await runtime.initialize();
  await runtime.handleCommand(command(project, "attempt-start", "command-start", "session-steer", "epoch-steer"), 1);
  const thread = Object.values(store.snapshot().managedThreads)[0];
  assert.ok(thread?.activeTurnId);
  const steer: FleetCommand = {
    ...command(project, "attempt-steer", "command-steer", "session-steer", "epoch-steer"),
    type: "turn.steer",
    payload: { prompt: "incorporate this constraint" },
    precondition: { nativeTurnId: thread.activeTurnId, turnControlVersion: 1 },
  };
  await runtime.handleCommand(steer, 1);
  assert.equal(server.steerTurnCount, 1);
  assert.deepEqual(ackStates(acks, steer.attemptId), ["claimed", "invoking", "responded", "applied"]);
  assert.ok(store.snapshot().outbox.some((event) => event.type === "turn.steered" && event.nativeTurnId === thread.activeTurnId));
  await runtime.shutdown();
});

for (const code of ["PROVIDER_NATIVE_BUSY", "PROVIDER_OWNERSHIP_UNKNOWN", "PROVIDER_RELEASE_PENDING"]) {
  for (const phase of ["create", "prompt"] as const) {
    test(`ACP ${code} before ${phase} releases the reservation without replaying the request`, async (t) => {
      const { store, projects } = await fixture();
      const project = projects[0] as ProjectRecord;
      let server!: FakeAppServer;
      const runtime = new AgentRuntime({
        store, identity, pairing, support,
        appServerFactory: callbacks => (server = new FakeAppServer("epoch-preflight", callbacks)),
      });
      t.after(async () => { await runtime.shutdown(); store.close(); });
      runtime.setTransportGeneration(1);
      const { acks } = captureCallbacks(runtime);
      await runtime.initialize();
      const fail = async (): Promise<never> => { throw new AgentError(code, "Native ownership preflight refused"); };
      if (phase === "create") server.createThreadHook = fail;
      else server.startTurnHook = fail;
      const first = command(project, "attempt-refused", "command-refused", "session-refused", "epoch-preflight");
      await runtime.handleCommand(first, 1);
      assert.equal(store.snapshot().commandJournal[first.commandId]?.state, "applied");
      assert.equal(store.snapshot().commandJournal[first.commandId]?.error?.code, code);
      assert.equal(store.snapshot().projectReservations[project.id], undefined);
      assert.equal(store.snapshot().outbox.some(e => e.type === "turn.started"), false);
      assert.deepEqual(ackStates(acks, first.attemptId), ["claimed", "invoking", "responded", "applied"]);
      const counts = [server.createThreadCount, server.startTurnCount];
      server.createThreadHook = undefined;
      server.startTurnHook = undefined;
      const retry = { ...first, attemptId: "attempt-replay" };
      await runtime.handleCommand(retry, 1);
      assert.deepEqual([server.createThreadCount, server.startTurnCount], counts);
      assert.deepEqual(acks.find(a => a.dispatchAttemptId === retry.attemptId && a.state === "applied")?.detail,
        { ok: false, error: { code, message: "Native ownership preflight refused" } });
      // A separately authorized request in the same directory can now proceed.
      const next = command(project, "attempt-next", "command-next", "session-next", "epoch-preflight");
      await runtime.handleCommand(next, 1);
      assert.equal(store.snapshot().commandJournal[next.commandId]?.state, "applied");
      assert.equal(store.snapshot().commandJournal[next.commandId]?.error, undefined);
      assert.equal(server.startTurnCount, counts[1]! + 1);
    });
  }
}

for(const commandType of ["turn.start","turn.queue"] as const) for(const code of ["CLAUDE_SESSION_MISSING","THREAD_CWD_MISMATCH","APP_SERVER_TIMEOUT"]) test(`resume metadata failure ${code} cannot freeze or resend ${commandType}`,async t=>{
 const {store,projects}=await fixture(),project=projects[0]!;
 let server!:FakeAppServer;
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:callbacks=>{
  server=new FakeAppServer("epoch-resume",callbacks);
  server.listThreadsHook=async()=>[{nativeThreadId:"original",cwd:project.root,title:"Original",executionState:"idle",historyMode:"legacy"}];
  server.histories.set("original",{nativeThreadId:"original",cwd:project.root,historyMode:"legacy",executionState:"idle",updatedAt:null,items:[]});
  return server;
 }});
 t.after(async()=>{await runtime.shutdown();store.close();});runtime.setTransportGeneration(1);
 const {acks}=captureCallbacks(runtime);await runtime.initialize();
 // Claim the existing original first, so turn.start takes the resume path.
 await runtime.handleCommand(claimCommand(project,"original","session-original","epoch-resume"),1);
 const thread=store.snapshot().managedThreads.original!;assert.ok(thread);
 await store.update(state=>{state.managedThreads.original!.subscribed=false;});
 const resume=server.resumeThread.bind(server);let failures=0;
 server.resumeThread=async()=>{failures++;throw new AgentError(code,code==="APP_SERVER_TIMEOUT"?"thread/resume did not respond in time":"Native metadata preflight refused");};
 const expectedError = code === "APP_SERVER_TIMEOUT"
   ? { code: "TURN_RESUME_TIMEOUT", message: "恢复 Codex 会话超时，本次任务未启动。请重试发送。" }
   : { code, message: "Native metadata preflight refused" };
 const first=command(project,"attempt-refused","command-refused","session-original","epoch-resume");
 first.type=commandType;
 if(commandType==="turn.queue")first.precondition.queueVersion=1;
 await runtime.handleCommand(first,1);
 assert.equal(store.snapshot().commandJournal[first.commandId]?.state,"applied");
 assert.deepEqual(store.snapshot().commandJournal[first.commandId]?.error,expectedError);
 assert.equal(store.snapshot().projectReservations[project.id],undefined);
 assert.equal(server.startTurnCount,0);
 await runtime.handleCommand({...first,attemptId:"attempt-replay"},1);
 assert.equal(failures,1);assert.equal(server.startTurnCount,0);
 assert.deepEqual(acks.find(a=>a.dispatchAttemptId==="attempt-replay"&&a.state==="applied")?.detail,{ok:false,error:expectedError});
 server.resumeThread=resume;
 await runtime.handleCommand(command(project,"attempt-next","command-next","session-original","epoch-resume"),1);
 assert.equal(server.startTurnCount,1);
});

test("uncertain invocation remains fenced across retry and App Server restart", async () => {
  const { store, projects } = await fixture();
  const project = projects[0] as ProjectRecord;
  const servers: FakeAppServer[] = [];
  const factory: AppServerFactory = (callbacks) => {
    const server = new FakeAppServer(`epoch-${servers.length + 1}`, callbacks);
    if (servers.length === 0) {
      server.startTurnHook = async () => {
        throw new AgentError("APP_SERVER_TIMEOUT", "turn/start outcome is uncertain");
      };
    }
    servers.push(server);
    return server;
  };
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: factory,
    restartSleep: async () => undefined,
  });
  runtime.setTransportGeneration(1);
  const { acks } = captureCallbacks(runtime);
  await runtime.initialize();
  const first = command(project, "attempt-1", "command-1", "session-1", "epoch-1");
  await runtime.handleCommand(first, 1);
  assert.equal(store.snapshot().commandJournal[first.commandId]?.state, "unknown");
  assert.equal(store.snapshot().projectReservations[project.id]?.state, "unknown");
  assert.equal(servers[0]?.startTurnCount, 1);

  const retry = { ...first, attemptId: "attempt-2" };
  await runtime.handleCommand(retry, 1);
  assert.deepEqual(ackStates(acks, retry.attemptId), ["claimed", "unknown"]);
  assert.equal(servers[0]?.startTurnCount, 1);

  const unrelated = command(project, "attempt-3", "command-2", "session-2", "epoch-1");
  await runtime.handleCommand(unrelated, 1);
  assert.deepEqual(ackStates(acks, unrelated.attemptId), ["claimed", "invalidated"]);
  assert.equal(servers[0]?.createThreadCount, 1);

  await servers[0]?.exit();
  await waitFor(() => runtime.getAppServerEpoch() === "epoch-2", "App Server did not restart");
  assert.equal(store.snapshot().projectReservations[project.id]?.state, "unknown");
  const afterRestart = command(project, "attempt-4", "command-3", "session-3", "epoch-2");
  await runtime.handleCommand(afterRestart, 1);
  assert.deepEqual(ackStates(acks, afterRestart.attemptId), ["claimed", "invalidated"]);
  assert.equal(servers[1]?.createThreadCount, 0);
  await runtime.shutdown();
});

test("failed initialization reports a catalog error until a successful reconnect", async t => {
  const { store } = await fixture();
  let fail = true;
  const runtime = new AgentRuntime({ store, identity, pairing, support,
    appServerFactory: callbacks => new FakeAppServer(fail ? "failed-epoch" : "recovered-epoch", callbacks,
      fail ? new AgentError("APP_SERVER_UNAVAILABLE", "initialize: exited (1, no-signal)") : undefined),
    restartDelay: () => 60_000,
  });
  t.after(() => runtime.shutdown());
  captureCallbacks(runtime);
  await runtime.initialize();
  const failed = runtime.getDiscoveryStatus();
  assert.equal(failed.state, "error");
  assert.equal(failed.readiness, "action_required");
  assert.match(String(failed.error), /Codex/);
  assert.equal(failed.backgroundSync, false);
  fail = false;
  await runtime.reconnectRuntime();
  assert.equal(runtime.getDiscoveryStatus().state, "ready");
  assert.equal(runtime.getDiscoveryStatus().error, undefined);
});

test("App Server restart supervisor is single-flight with capped exponential delays and discovery", async () => {
  const { store } = await fixture();
  const servers: FakeAppServer[] = [];
  const delays: number[] = [];
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      const index = servers.length + 1;
      const server = new FakeAppServer(
        `epoch-${index}`,
        callbacks,
        index === 2 ? new AgentError("APP_SERVER_UNAVAILABLE", "restart failed") : undefined,
      );
      servers.push(server);
      return server;
    },
    restartSleep: async (milliseconds) => {
      delays.push(milliseconds);
    },
  });
  const { registryChanges } = captureCallbacks(runtime);
  await runtime.initialize();
  await Promise.all([servers[0]?.exit() ?? Promise.resolve(), servers[0]?.exit("duplicate exit") ?? Promise.resolve()]);
  await waitFor(() => runtime.getAppServerEpoch() === "epoch-3", "restart supervisor did not recover");
  assert.equal(servers.length, 3, "duplicate exits must not create duplicate restart loops");
  assert.deepEqual(delays, [500, 1_000]);
  assert.equal(servers[2]?.listCount, 1, "fresh epoch must run discovery/reconciliation");
  assert.ok(registryChanges.count >= 2, "exit and successful restart must both refresh registry hello");
  await servers[0]?.exit("stale exit");
  assert.equal(servers.length, 3);
  assert.equal(appServerRestartDelay(1), 500);
  assert.equal(appServerRestartDelay(100), 30_000);
  await runtime.shutdown();
});

test("restart supervision survives exits during reconciliation and during its success callback", async () => {
  const { store } = await fixture();
  const servers: FakeAppServer[] = [];
  const delays: number[] = [];
  let exitDuringSuccessCallback = false;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      const index = servers.length + 1;
      const server = new FakeAppServer(`epoch-${index}`, callbacks);
      if (index === 2) {
        server.listThreadsHook = async () => {
          await server.exit("exit during reconciliation");
          return [];
        };
      }
      servers.push(server);
      return server;
    },
    restartSleep: async (milliseconds) => {
      delays.push(milliseconds);
    },
  });
  runtime.setCallbacks({
    onOutboxChanged: () => undefined,
    onVolatile: () => undefined,
    onCommandAck: () => undefined,
    onRegistryChanged: () => {
      if (runtime.getAppServerEpoch() === "epoch-3" && !exitDuringSuccessCallback) {
        exitDuringSuccessCallback = true;
        void servers[2]?.exit("exit during supervisor success callback");
      }
    },
  });
  await runtime.initialize();
  await servers[0]?.exit();
  await waitFor(() => runtime.getAppServerEpoch() === "epoch-4", "restart supervision was lost during recovery");
  assert.equal(servers.length, 4);
  assert.deepEqual(delays, [500, 1_000, 500]);
  assert.equal(servers[1]?.listCount, 1);
  assert.equal(servers[3]?.listCount, 1);
  await runtime.shutdown();
});

test("shutdown aborts a pending App Server restart", async () => {
  const { store } = await fixture();
  const servers: FakeAppServer[] = [];
  const sleeping = deferred<void>();
  let restartSignal: AbortSignal | undefined;
  const runtime = new AgentRuntime({
    store,
    identity,
    pairing,
    support,
    appServerFactory: (callbacks) => {
      const server = new FakeAppServer(`epoch-${servers.length + 1}`, callbacks);
      servers.push(server);
      return server;
    },
    restartSleep: async (_milliseconds, signal) => {
      restartSignal = signal;
      sleeping.resolve();
      await new Promise<void>((_resolve, reject) => {
        const abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
    },
  });
  captureCallbacks(runtime);
  await runtime.initialize();
  await servers[0]?.exit();
  await sleeping.promise;
  await runtime.shutdown();
  assert.equal(restartSignal?.aborted, true);
  assert.equal(servers.length, 1, "shutdown must not create a replacement App Server");
});

test("sending immediately after a rename resumes the same thread after writer release", async t => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: cb => (server = new FakeAppServer("epoch-rename-release", cb)) });
  runtime.setTransportGeneration(1); captureCallbacks(runtime); await runtime.initialize(); t.after(() => runtime.shutdown());
  const nativeThreadId = "original-thread";
  await store.setManagedThread({ nativeThreadId, projectId: project.id, logicalSessionId: "session-rename", executionSegmentId: "segment-session-rename", appServerEpoch: server.appServerEpoch, policyVerified: true, subscribed: true, policyVersion: "remote-restricted-v1", contentEpoch: 1, createdAt: new Date().toISOString(), sessionCwd: project.root });
  server.histories.set(nativeThreadId, { nativeThreadId, cwd: project.root, historyMode: "legacy", executionState: "idle", updatedAt: 1, items: [] });
  const base = command(project, "rename-before-send", "rename-before-send", "session-rename", server.appServerEpoch);
  await runtime.handleCommand({ ...base, type: "thread.rename", payload: { name: "New name" }, precondition: { nativeThreadId, expectedActiveTurnId: null, projectLeaseVersion: project.identityVersion } }, 1);
  await runtime.handleCommand(command(project, "send-after-rename", "send-after-rename", "session-rename", server.appServerEpoch), 1);
  assert.equal(server.resumeCount, 1, "The disposed writer cannot be reused");
  assert.equal(server.createThreadCount, 0);
  assert.equal(server.startTurnCount, 1);
  assert.equal(store.snapshot().managedThreads[nativeThreadId]?.logicalSessionId, "session-rename");
});

test("next Codex send resumes after a timed-out handoff even with a persisted subscription", async t => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  const id = "handoff-timeout-thread";
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer("handoff-epoch", callbacks);
    return Object.assign(server, {needsThreadResume:(target:string) => target === id});
  }});
  t.after(async () => { await runtime.shutdown(); store.close(); });
  runtime.setTransportGeneration(1);
  await runtime.initialize();
  const send = command(project, "next-attempt", "next-command", "handoff-session", server.appServerEpoch);
  await store.setManagedThread({nativeThreadId:id, projectId:project.id, logicalSessionId:send.logicalSessionId,
    executionSegmentId:send.executionSegmentId, appServerEpoch:server.appServerEpoch, subscribed:true, policyVerified:true,
    policyVersion:"remote-restricted-v1", contentEpoch:1, createdAt:new Date().toISOString(), sessionCwd:project.root});
  server.histories.set(id, {nativeThreadId:id, cwd:project.root, historyMode:"legacy", executionState:"idle", updatedAt:1, items:[]});
  await runtime.handleCommand(send, 1);
  await runtime.handleCommand(send, 1);
  assert.equal(store.snapshot().commandJournal[send.commandId]?.state, "applied");
  assert.equal(server.createThreadCount, 0);
  assert.equal(server.resumeCount, 1);
  assert.equal(server.startTurnCount, 1);
});

test("resumed Codex sends before paged history is read and idle sync resumes the saved cursor", async t => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  const id = "paged-codex-resume";
  const timeout = new AgentError("APP_SERVER_TIMEOUT", "thread/items/list did not respond in time");
  const reads: (string | null)[] = [];
  let server!: FakeAppServer;
  let historyAvailable = false;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer("paged-resume-epoch", callbacks);
    server.histories.set(id, { nativeThreadId: id, cwd: project.root, executionState: "idle", historyMode: "paginated", updatedAt: 1, items: [], paged: true });
    return Object.assign(server, { readHistoryPage: async (_id: string, cursor: string | null) => {
      reads.push(cursor);
      assert.equal(store.snapshot().managedThreads[id]?.subscribed, false);
      if (!historyAvailable) throw timeout;
      return { items: [{ nativeTurnId: "old-turn", nativeItemId: "old-item", item: { id: "old-item", type: "agentMessage", text: "Previous reply" } }], nextCursor: null };
    } });
  } });
  t.after(async () => { await runtime.shutdown(); store.close(); });
  runtime.setTransportGeneration(1);
  await runtime.initialize();
  const send = command(project, "send-attempt", "send-command", "paged-resume-session", server.appServerEpoch);
  await store.setManagedThread({
    nativeThreadId: id, projectId: project.id, logicalSessionId: send.logicalSessionId, executionSegmentId: send.executionSegmentId,
    contentEpoch: 1, appServerEpoch: server.appServerEpoch, policyVersion: "remote-restricted-v1", policyVerified: false,
    subscribed: false, sessionCwd: project.root, createdAt: new Date().toISOString(), historyMode: "paginated",
    historySyncInitialized: true, historyPage: { cursor: "saved-cursor", complete: false },
  });

  await runtime.handleCommand(send, 1);
  assert.equal(server.resumeCount, 1);
  assert.equal(server.startTurnCount, 1);
  assert.equal(store.snapshot().commandJournal[send.commandId]?.state, "applied");
  assert.equal(store.snapshot().commandJournal[send.commandId]?.error, undefined);
  assert.deepEqual(reads, []);
  const active = store.snapshot().managedThreads[id]?.activeTurnId;
  assert.ok(active);

  await server.callbacks.onEvent({ type: "turn.completed", nativeThreadId: id, nativeTurnId: active, payload: { turn: { status: "completed" } } }, server.appServerEpoch);
  await runtime.refreshCatalog(false);
  assert.deepEqual(reads, ["saved-cursor"]);
  assert.deepEqual(store.snapshot().managedThreads[id]?.historyPage, { cursor: "saved-cursor", complete: false });
  historyAvailable = true;
  await runtime.refreshCatalog(false);
  assert.deepEqual(reads, ["saved-cursor", "saved-cursor"]);
  assert.equal(store.snapshot().managedThreads[id]?.historyPage?.complete, true);
  assert.ok(store.snapshot().outbox.some(event => event.nativeItemId === "old-item" && event.payload.synchronizedFromHost === true));
  assert.equal(server.startTurnCount, 1);
});

for (const mode of ["interrupted", "completed", "failed", "inProgress", "missing", "wrong-cwd", "changed-turn", "cleared-on-reconnect", "advanced-after-reconnect"] as const) test(`restart recovery requires exact persisted terminal evidence: ${mode}`, async t => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  const old: ManagedThread = { nativeThreadId:"reboot-native", logicalSessionId:"reboot-session", executionSegmentId:"reboot-segment", projectId:project.id, sessionCwd:project.root, appServerEpoch:"old-runtime", policyVersion:"remote-restricted-v1", policyVerified:true, contentEpoch:1, createdAt:"2026-09-08T00:00:00Z", activeTurnId:"old-turn", lastTurnId:"old-turn", lastTurnStatus:"inProgress" };
  await store.setManagedThread(old);
  let reads = 0;
  const runtime = new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>Object.assign(new FakeAppServer("new-runtime",cb), {
    readTurnOutcome:async(id:string,turnId:string)=>{
      reads++; assert.equal(id,old.nativeThreadId); assert.equal(turnId,old.activeTurnId);
      if(mode==="changed-turn") await store.updateManagedThread(id,t=>{t.activeTurnId="new-turn";});
      return mode==="missing"?null:{cwd:mode==="wrong-cwd"?"/wrong":project.root,status:["changed-turn","cleared-on-reconnect","advanced-after-reconnect"].includes(mode)?"completed":mode};
    }
  })});
  captureCallbacks(runtime); await runtime.initialize(); t.after(()=>runtime.shutdown());
  if(mode==="cleared-on-reconnect") await store.updateManagedThread(old.nativeThreadId,t=>{delete t.activeTurnId;t.appServerEpoch="new-runtime";});
  if(mode==="advanced-after-reconnect") await store.updateManagedThread(old.nativeThreadId,t=>{delete t.activeTurnId;t.appServerEpoch="new-runtime";t.lastTurnId="newer-turn";t.lastTurnStatus="completed";});
  assert.equal(reads,0,"Startup must preserve the freeze without user action");
  await runtime.refreshCatalog(); assert.equal(reads,0,"Catalog refresh must not unfreeze");
  await runtime.recoverFrozenSession({appServerEpoch:"new-runtime",nativeThreadId:old.nativeThreadId,nativeTurnId:old.activeTurnId,previousAppServerEpoch:old.appServerEpoch,logicalSessionId:old.logicalSessionId,executionSegmentId:old.executionSegmentId,contentEpoch:old.contentEpoch});
  assert.equal(reads,1);
  const recovered=["interrupted","completed","failed","cleared-on-reconnect","advanced-after-reconnect"].includes(mode);
  const thread=store.snapshot().managedThreads[old.nativeThreadId]!;
  assert.equal(thread.activeTurnId,recovered?undefined:mode==="changed-turn"?"new-turn":"old-turn");
  const events=store.snapshot().outbox.filter(e=>e.payload.recoveredFromHost===true);
  assert.equal(events.length,recovered?1:0);
  if(recovered){assert.equal(thread.lastTurnStatus,["cleared-on-reconnect","advanced-after-reconnect"].includes(mode)?"completed":mode);assert.equal(thread.policyVerified,false);assert.equal(events[0]?.nativeTurnId,"old-turn");}
  if(mode==="advanced-after-reconnect") assert.equal(thread.lastTurnId,"newer-turn");
  assert.equal(Object.keys(store.snapshot().commandJournal).length,0,"Recovery never creates or replays a command");
});

test("paged history bounds each pass, checkpoints across reopen and deduplicates live or repeated tail items", async t => {
  const {store,projects}=await fixture();const project=projects[0]!;const id="paged-host";
  const reads:(string|null)[]=[];let server!:FakeAppServer;
  const items=Array.from({length:620},(_,i)=>({nativeTurnId:"original-turn",nativeItemId:`page-item-${i}`,item:{id:`page-item-${i}`,type:"agentMessage",text:`history ${i}`}}));
  const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:callbacks=>{
    server=new FakeAppServer("epoch-pages",callbacks);
    server.listThreadsHook=async()=>[{nativeThreadId:id,cwd:project.root,title:"Paged",executionState:"idle",historyMode:"paginated"}];
    server.histories.set(id,{nativeThreadId:id,cwd:project.root,executionState:"idle",historyMode:"paginated",updatedAt:1,items:[],paged:true});
    return Object.assign(server,{readHistoryPage:async (_id:string,cursor:string|null)=>{
      reads.push(cursor);const offset=Number(cursor??0);return {items:items.slice(offset,offset+100),nextCursor:offset+100<items.length?String(offset+100):null};
    }});
  }});
  t.after(async()=>{await runtime.shutdown();store.close();});runtime.setTransportGeneration(1);await runtime.initialize();
  const claim=claimCommand(project,id,"paged-session",server.appServerEpoch);await runtime.handleCommand(claim,1);
  assert.equal(store.snapshot().commandJournal[claim.commandId]?.state,"applied");
  assert.equal(reads.length,5);assert.equal(store.snapshot().managedThreads[id]?.historyPage?.cursor,"500");
  const reopen=new StateStore(store.dataDir);await reopen.initialize();
  assert.equal(reopen.snapshot().managedThreads[id]?.historyPage?.cursor,"500");reopen.close();
  const thread=store.snapshot().managedThreads[id]!;
  await store.appendEvent({machineId:pairing.machineId,producerEpoch:runtime.producerEpoch,nativeThreadId:id,nativeTurnId:"original-turn",nativeItemId:"page-item-619",executionSegmentId:thread.executionSegmentId!,logicalSessionId:thread.logicalSessionId!,contentEpoch:1,type:"item.completed",payload:{item:items[619]!.item}});
  await (runtime as unknown as {reconcileExistingThreads():Promise<void>}).reconcileExistingThreads();
  const completed=store.snapshot();assert.equal(completed.managedThreads[id]?.historyPage?.complete,true);
  assert.equal(completed.outbox.filter(e=>e.type==="item.completed").length,620);
  await (runtime as unknown as {reconcileExistingThreads():Promise<void>}).reconcileExistingThreads();
  assert.equal(store.snapshot().outbox.filter(e=>e.type==="item.completed").length,620,"tail rereads cannot duplicate durable items");
  assert.equal(reads.at(-1),"600","incremental read resumes at bounded tail page");
});

test("claim history timeout preserves binding and checkpoint without freezing or resending a task", async t => {
  const { store, projects } = await fixture(); const project = projects[0]!; const id = "slow-claim-history";
  let server!: FakeAppServer; let fail = true;
  const cursors: (string | null)[] = [];
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer("history-timeout", callbacks);
    server.listThreadsHook = async () => [{ nativeThreadId: id, cwd: project.root, title: "Original", executionState: "idle", historyMode: "paginated" }];
    server.histories.set(id, { nativeThreadId: id, cwd: project.root, executionState: "idle", historyMode: "paginated", updatedAt: 1, items: [], paged: true });
    return Object.assign(server, { readHistoryPage: async (_id: string, cursor: string | null) => {
      cursors.push(cursor);
      if (cursor === "next" && fail) throw new AgentError("APP_SERVER_TIMEOUT", "thread/items/list did not respond in time");
      const itemId = cursor === null ? "first-item" : "last-item";
      return { items: [{ nativeTurnId: "original-turn", nativeItemId: itemId, item: { id: itemId, type: "agentMessage", text: "original history" } }], nextCursor: cursor === null ? "next" : null };
    } });
  } });
  t.after(async () => { await runtime.shutdown(); store.close(); });
  runtime.setTransportGeneration(1); await runtime.initialize();
  const request = claimCommand(project, id, "slow-history-session", server.appServerEpoch);
  await runtime.handleCommand(request, 1);
  const state = store.snapshot();
  assert.equal(state.commandJournal[request.commandId]?.state, "applied");
  assert.equal(state.commandJournal[request.commandId]?.error, undefined);
  assert.equal((state.commandJournal[request.commandId]?.response as Record<string, unknown>)?.historySyncPending, true);
  assert.equal(state.managedThreads[id]?.logicalSessionId, request.logicalSessionId);
  assert.equal(state.managedThreads[id]?.historyPage?.cursor, "next");
  assert.equal(state.managedThreads[id]?.subscribed, false);
  assert.equal(store.canSafelyRestart(), true);
  assert.equal(server.unsubscribeCount, 1);
  assert.equal(state.outbox.filter(e => e.payload.code === "HISTORY_SYNC_PENDING").length, 1);
  fail = false;
  await runtime.refreshCatalog(false);
  assert.equal(cursors.at(-1), "next");
  assert.equal(store.snapshot().managedThreads[id]?.historyPage?.complete, true);
  assert.equal(store.snapshot().outbox.filter(e => e.type === "item.completed").length, 2);
  await runtime.handleCommand({ ...request, attemptId: "retry-history-claim" }, 1);
  assert.equal(server.resumeCount, 1);
  assert.equal(server.startTurnCount, 0);
});

for (const releaseFails of [false, true]) test(`repair legacy history timeout requires writer release: ${releaseFails}`, async t => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  const servers: FakeAppServer[] = []; let releases = 0;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => {
    const server = new FakeAppServer(`repair-${servers.length}`, callbacks); servers.push(server);
    return Object.assign(server, { releaseIdleWriters: async () => { releases++; if (releaseFails) throw new Error("exit unproven"); } });
  } });
  t.after(async () => { await runtime.shutdown(); store.close(); });
  runtime.setTransportGeneration(1); await runtime.initialize();
  const request = claimCommand(project, "old-history", "old-session", servers[0]!.appServerEpoch);
  await store.claimCommand(request, "original-hash");
  await store.reserveProjectCommand({ projectId: project.id, commandId: request.commandId, attemptId: request.attemptId, envelopeHash: "original-hash", appServerEpoch: servers[0]!.appServerEpoch });
  await store.transitionCommand(request.attemptId, "claimed", "invoking");
  await store.markCommandUnknown(request.attemptId, { code: "APP_SERVER_TIMEOUT", message: "thread/items/list did not respond in time" });
  await store.setManagedThread({ nativeThreadId: "old-history", projectId: project.id, logicalSessionId: request.logicalSessionId, executionSegmentId: request.executionSegmentId, contentEpoch: 1, createdAt: new Date().toISOString(), appServerEpoch: servers[0]!.appServerEpoch, policyVersion: "remote-restricted-v1", policyVerified: true, subscribed: false });
  await store.setMaintenanceDrain("repair-operation");
  const target = { commands: [request.commandId], sessions: [] };
  store.setAuxiliaryActivity("relay", true);
  assert.equal((await runtime.repairConnection(target)).repaired, false);
  assert.equal(releases, 0, "active auxiliary work must prevent writer release");
  store.setAuxiliaryActivity("relay", false);
  if (releaseFails) {
    await assert.rejects(runtime.repairConnection(target), /exit unproven/);
    assert.equal(store.snapshot().commandJournal[request.commandId]?.state, "unknown");
    assert.ok(store.snapshot().projectReservations[project.id]);
    assert.equal(servers[0]!.stopCount, 0);
  } else {
    const result = await runtime.repairConnection(target);
    assert.equal(result.repaired, true); assert.equal(result.recoveredClaims, 1);
    const receipts = result.commandReceipts as { commands: { commandId: string; attemptId: string; error: { code: string } }[] };
    assert.equal(receipts.commands[0]?.commandId, request.commandId);
    assert.equal(receipts.commands[0]?.attemptId, request.attemptId);
    assert.equal(receipts.commands[0]?.error.code, "THREAD_CLAIM_ABORTED");
    assert.equal(store.snapshot().commandJournal[request.commandId]?.state, "applied");
    assert.equal(store.snapshot().projectReservations[project.id], undefined);
    assert.ok(store.snapshot().managedThreads["old-history"], "original session survives recovery");
  }
  assert.equal(releases, 1);
  assert.equal(servers.reduce((n, server) => n + server.startTurnCount, 0), 0);
  assert.equal(servers.reduce((n, server) => n + server.resumeCount, 0), 0);
});

for (const mode of ["skip-existing","legacy-anchor"] as const) test(`paged baseline never reimports skipped prefixes: ${mode}`,async t=>{
 const {store,projects}=await fixture();const project=projects[0]!;const id="baseline-pages";
 const items=Array.from({length:220},(_,i)=>({nativeTurnId:"turn",nativeItemId:`item-${i}`,item:{id:`item-${i}`,type:"agentMessage",text:`history ${i}`}}));
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:callbacks=>{
  const server=new FakeAppServer("baseline-epoch",callbacks);
  server.histories.set(id,{nativeThreadId:id,cwd:project.root,executionState:"idle",historyMode:"paginated",updatedAt:1,items:[],paged:true});
  return Object.assign(server,{readHistoryPage:async(_id:string,cursor:string|null)=>{
    const offset=Number(cursor??0);return {items:items.slice(offset,offset+100),nextCursor:offset+100<items.length?String(offset+100):null};
  }});
 }});
 t.after(async()=>{await runtime.shutdown();store.close();});await runtime.initialize();
 await store.setManagedThread({nativeThreadId:id,projectId:project.id,logicalSessionId:"baseline-session",executionSegmentId:"baseline-segment",appServerEpoch:"baseline-epoch",policyVersion:"remote-restricted-v1",policyVerified:false,contentEpoch:1,createdAt:new Date().toISOString(),historyMode:"paginated",...(mode==="legacy-anchor"?{historySyncInitialized:true,historyCursor:"item-215"}:{})});
 await runtime.refreshCatalog(false);await runtime.refreshCatalog(false);
 assert.equal(store.snapshot().managedThreads[id]?.historySyncInitialized,true);
 assert.equal(store.snapshot().outbox.filter(e=>e.type==="item.completed").length,mode==="legacy-anchor"?4:0);
 items.push({nativeTurnId:"turn",nativeItemId:"item-new",item:{id:"item-new",type:"agentMessage",text:"New host message"}});
 await runtime.refreshCatalog(false);await runtime.refreshCatalog(false);
 const events=store.snapshot().outbox.filter(e=>e.type==="item.completed");
 assert.equal(events.length,mode==="legacy-anchor"?5:1);assert.equal(events.filter(e=>e.nativeItemId==="item-new").length,1);
});

test("heartbeats relay cached quota without querying Codex; explicit host refresh queries once",async t=>{
 const {store}=await fixture(0);let reads=0;const snapshot={observedAt:"2026-09-10T00:00:00Z",windows:[]};
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:callbacks=>Object.assign(new FakeAppServer("quota-epoch",callbacks),{refreshQuota:async()=>{reads++;},getQuotaSnapshot:()=>snapshot})});
 t.after(()=>runtime.shutdown());await runtime.initialize();
 for(let i=0;i<20;i++)assert.equal(runtime.heartbeatPayload().quota,snapshot);
 assert.equal(reads,0);await runtime.refreshCatalog();assert.equal(reads,1);
});

test("running host usage is reported for the same managed session even when full history cannot be read", async t => {
 const {store,projects}=await fixture();const project=projects[0]!;const id="host-running";
 const home=await mkdtemp(join(tmpdir(),"agentfleet-host-usage-"));await mkdir(join(home,"sessions"));const path=join(home,"sessions","rollout.jsonl");
 const counts={input_tokens:80,output_tokens:20,cached_input_tokens:30,reasoning_output_tokens:10,total_tokens:100};
 await writeFile(path,JSON.stringify({type:"session_meta",payload:{id}})+"\n"+JSON.stringify({type:"event_msg",timestamp:new Date().toISOString(),payload:{type:"token_count",info:{total_token_usage:counts,last_token_usage:counts}}})+"\n");
 await store.setManagedThread({nativeThreadId:id,projectId:project.id,logicalSessionId:"existing-cloud-session",executionSegmentId:"existing-segment",appServerEpoch:"previous-epoch",policyVersion:"remote-restricted-v1",policyVerified:false,contentEpoch:1,createdAt:new Date().toISOString(),historySyncInitialized:true});
 let server!:FakeAppServer;
 const runtime=new AgentRuntime({store,identity,pairing,support:{...support,codexProfile:{id:"default",osAccount:"fixture",codexHome:home,hostCodexPath:null,hostCodexVersion:null,runtimePath:"/fixture/codex",runtimeVersion:"0.154.0",source:"managed"}},appServerFactory:callbacks=>{
  server=new FakeAppServer("current-epoch",callbacks);
  return Object.assign(server,{listThreadPage:async()=>({threads:[{nativeThreadId:id,cwd:project.root,title:"same session",executionState:"running" as const,rolloutPath:path}],nextCursor:null}),readThread:async()=>{throw Error("host owns full history");}});
 }});t.after(()=>runtime.shutdown());await runtime.initialize();
 const sessions=runtime.helloPayload().sessions as Array<{externalId:string;nativeUsage?:{usage:{total:{totalTokens:number}}}}>;
 assert.equal(sessions.find(s=>s.externalId==="existing-cloud-session")?.nativeUsage?.usage.total.totalTokens,100);
 assert.equal(server.resumeCount,0);assert.equal(store.snapshot().managedThreads[id]?.logicalSessionId,"existing-cloud-session");
});

test("manual scan refreshes and publishes models; pagination skips duplicate reads and failure is explicit", async t => {
  const { store }=await fixture();
  let reads=0, error:string|undefined;
  const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:callbacks=>{
    const server=new FakeAppServer("model-refresh",callbacks);
    return Object.assign(server,{refreshCodexCatalog:async()=>{reads++;},getCodexCatalog:()=>({models:[],modes:[],fetchedAt:new Date().toISOString(),...(error?{error}:{})})});
  }});
  t.after(()=>runtime.shutdown());
  const {registryChanges}=captureCallbacks(runtime);
  await runtime.initialize();
  const before=registryChanges.count;
  await runtime.refreshCatalog();assert.equal(reads,1);assert.ok(registryChanges.count>before);
  await runtime.refreshCatalog(false);assert.equal(reads,1);
  error="network unavailable";
  await assert.rejects(runtime.refreshCatalog(),{code:"MODEL_CATALOG_REFRESH_FAILED"});
  assert.equal(reads,2);
});


test("native voice fences competing execution, tracks autonomous turns, and stops audio without cancelling the backing task",async t=>{
  const {store,projects}=await fixture();const project=projects[0]!;
  let server!:FakeAppServer;
  const runtime=new AgentRuntime({store,identity,pairing,support:{...support,codexVersion:"0.159.2"},appServerFactory:cb=>(server=new FakeAppServer("voice-epoch",cb))});
  runtime.setTransportGeneration(1);await runtime.initialize();t.after(()=>runtime.shutdown());
  await store.setManagedThread({nativeThreadId:"voice-thread",projectId:project.id,logicalSessionId:"voice-session",executionSegmentId:"voice-segment",appServerEpoch:"previous-epoch",policyVersion:"remote-restricted-v1",policyVerified:false,subscribed:false,contentEpoch:1,createdAt:new Date().toISOString()});
  const signals:Record<string,unknown>[]=[];
  runtime.setCallbacks({onOutboxChanged:()=>undefined,onCommandAck:()=>undefined,onRegistryChanged:()=>undefined,onVolatile:event=>signals.push(event)});
  const value={action:"start",voiceId:"voice_fixture",logicalSessionId:"voice-session",executionSegmentId:"voice-segment",nativeThreadId:"voice-thread",contentEpoch:1,producerEpoch:runtime.producerEpoch,appServerEpoch:server.appServerEpoch,transportGeneration:1,sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"};
  await assert.rejects(runtime.handleVoice({...value,transportGeneration:2}),/Stale/);
  await runtime.handleVoice(value);
  assert.equal(server.voiceStarts,1);assert.equal(store.canSafelyRestart(),false);
  await store.updateManagedThread("voice-thread",t=>{t.historySyncInitialized=true;});
  await (runtime as unknown as {reconcileExistingThreads(indexOnly:boolean):Promise<void>}).reconcileExistingThreads(false);
  assert.equal(server.unsubscribeCount,0);
  assert.equal(store.snapshot().managedThreads['voice-thread']?.policyVerified,true);
  assert.equal(store.snapshot().managedThreads['voice-thread']?.realtimeSessionId,"voice_fixture");

  await server.callbacks.onVoiceWriter?.("voice-thread",process.pid,{model:"voice-model",effort:"high",observedAt:new Date().toISOString()});
  await assert.rejects(runtime.handleVoice({...value,voiceId:"voice_other"}),/busy/);
  await server.callbacks.onEvent({type:"turn.started",nativeThreadId:"voice-thread",nativeTurnId:"voice-turn",payload:{voiceSessionId:"voice_fixture"}},server.appServerEpoch);
  assert.equal(store.snapshot().managedThreads['voice-thread']?.activeTurnId,"voice-turn");
  assert.equal(store.snapshot().managedThreads['voice-thread']?.activeTurnSettings?.model,"voice-model");
  assert.equal(store.snapshot().managedThreads['voice-thread']?.activeTurnSettings?.source,"native_voice");
  assert.equal(store.snapshot().outbox.some(e=>e.type==="turn.started"&&e.nativeTurnId==="voice-turn"),true);
  await runtime.handleVoice({...value,action:"stop"});
  assert.equal(server.voiceStops,1);assert.equal(server.interruptTurnCount,0);
  assert.equal(store.snapshot().managedThreads['voice-thread']?.activeTurnId,"voice-turn");
  assert.equal(store.snapshot().managedThreads['voice-thread']?.activeTurnSettings?.model,"voice-model");
  assert.equal(store.snapshot().managedThreads['voice-thread']?.activeTurnSettings?.source,"native_voice");
  assert.equal(store.snapshot().managedThreads['voice-thread']?.realtimeSessionId,undefined);
  assert.equal(signals.some(e=>e.event==="stopped"&&Number.isInteger(e.throughHostSeq)),true);
  await server.callbacks.onEvent({type:"turn.completed",nativeThreadId:"voice-thread",nativeTurnId:"voice-turn",payload:{turn:{status:"completed"}}},server.appServerEpoch);
  assert.equal(store.snapshot().managedThreads['voice-thread']?.activeTurnId,undefined);
  assert.equal(server.unsubscribeCount,1);
});

test("backing task completion retains a live voice writer until the caller explicitly ends voice",async t=>{
  const {store,projects}=await fixture();const project=projects[0]!;let server!:FakeAppServer;
  const runtime=new AgentRuntime({store,identity,pairing,support:{...support,codexVersion:"0.159.2"},appServerFactory:cb=>(server=new FakeAppServer("voice-epoch",cb))});
  runtime.setTransportGeneration(1);await runtime.initialize();t.after(()=>runtime.shutdown());
  await store.setManagedThread({nativeThreadId:"voice-thread",projectId:project.id,logicalSessionId:"voice-session",executionSegmentId:"voice-segment",appServerEpoch:server.appServerEpoch,policyVersion:"remote-restricted-v1",policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),activeTurnId:"voice-turn",realtimeSessionId:"voice_fixture"});
  await server.callbacks.onEvent({type:"turn.completed",nativeThreadId:"voice-thread",nativeTurnId:"voice-turn",payload:{turn:{status:"completed"}}},server.appServerEpoch);
  assert.equal(server.unsubscribeCount,0);assert.equal(store.canSafelyRestart(),false);
  await runtime.closeAllVoice();assert.equal(server.voiceStops,1);
  assert.equal(store.snapshot().managedThreads['voice-thread']?.realtimeSessionId,undefined);
});

test("reconnecting after a process restart requires a dead recorded writer or a durable exit receipt",async t=>{
  const {store,projects}=await fixture();const project=projects[0]!;let server!:FakeAppServer;
  await store.beginProducerEpoch("old-producer");
  const runtime=new AgentRuntime({store,identity,pairing,support:{...support,codexVersion:"0.159.2"},appServerFactory:cb=>(server=new FakeAppServer("new-voice-epoch",cb))});
  runtime.setTransportGeneration(2);await runtime.initialize();t.after(()=>runtime.shutdown());
  await store.setManagedThread({nativeThreadId:"voice-thread",projectId:project.id,logicalSessionId:"voice-session",executionSegmentId:"voice-segment",appServerEpoch:server.appServerEpoch,policyVersion:"remote-restricted-v1",policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),realtimeSessionId:"voice_fixture",realtimeWriterEpoch:"old-voice-epoch",realtimeProducerEpoch:"old-producer",realtimeWriterPid:process.pid});
  const signals:Record<string,unknown>[]=[];
  runtime.setCallbacks({onOutboxChanged:()=>undefined,onCommandAck:()=>undefined,onRegistryChanged:()=>undefined,onVolatile:event=>signals.push(event)});
  const value={action:"stop",voiceId:"voice_fixture",logicalSessionId:"voice-session",executionSegmentId:"voice-segment",nativeThreadId:"voice-thread",contentEpoch:1,producerEpoch:runtime.producerEpoch,previousProducerEpoch:"old-producer",appServerEpoch:server.appServerEpoch,transportGeneration:2};
  await assert.rejects(runtime.handleVoice(value),/still present/);
  assert.equal(store.snapshot().managedThreads['voice-thread']?.realtimeSessionId,"voice_fixture");
  await store.updateManagedThread("voice-thread",candidate=>{candidate.realtimeWriterPid=2147483647;});
  await runtime.handleVoice(value);
  assert.equal(store.snapshot().managedThreads['voice-thread']?.realtimeSessionId,undefined);
  assert.equal(server.voiceStops,0);
  assert.equal(signals.at(-1)?.throughProducerEpoch,"old-producer");
  await runtime.handleVoice(value);
  assert.equal(signals.at(-1)?.previousWriterExitConfirmed,true);
});

test("typed start during voice reuses the verified session without resuming or disconnecting audio", async t => {
  const { store, projects } = await fixture(); const project = projects[0]!; let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: cb => (server = new FakeAppServer("voice-typed", cb)) });
  runtime.setTransportGeneration(1); await runtime.initialize(); t.after(() => runtime.shutdown());
  const base = command(project, "typed-attempt", "typed-command", "voice-session", server.appServerEpoch);
  await store.setManagedThread({ nativeThreadId: "voice-native", projectId: project.id, logicalSessionId: base.logicalSessionId,
    executionSegmentId: base.executionSegmentId, appServerEpoch: server.appServerEpoch, policyVersion: "remote-restricted-v1",
    policyVerified: true, subscribed: false, contentEpoch: 1, createdAt: new Date().toISOString(), realtimeSessionId: "voice_fixture" });
  await runtime.handleCommand({ ...base, commandId: "voice-policy-change", attemptId: "voice-policy-change", payload: { ...base.payload, permissionProfile: "full" } }, 1);
  assert.equal(server.startTurnCount, 0); assert.equal(server.unsubscribeCount, 0);
  await runtime.handleCommand(base, 1);
  assert.equal(server.startTurnCount, 1);
  assert.equal(server.resumeCount, 0); assert.equal(server.unsubscribeCount, 0); assert.equal(server.voiceStops, 0);
  assert.equal(store.snapshot().managedThreads['voice-native']?.realtimeSessionId, "voice_fixture");
  await runtime.handleCommand(command(project, "other-attempt", "other-command", "other-session", server.appServerEpoch), 1);
  assert.equal(server.startTurnCount, 1);
});

test("newly claimed native Plan is reset even without a previous panel settings receipt", async t => {
  const { store, projects } = await fixture();
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({store,identity,pairing,support,appServerFactory:callbacks=>(server=new FakeAppServer("epoch-native-mode",callbacks))});
  runtime.setTransportGeneration(1); captureCallbacks(runtime); await runtime.initialize(); t.after(()=>runtime.shutdown());
  await store.setManagedThread({nativeThreadId:"native-plan",projectId:projects[0]!.id,logicalSessionId:"claimed-plan",executionSegmentId:"segment-claimed-plan",appServerEpoch:server.appServerEpoch,policyVerified:true,policyVersion:"remote-restricted-v1",contentEpoch:1,createdAt:new Date().toISOString(),sessionCwd:projects[0]!.root,
    observedSettings:{model:"host-model",effort:"high",observedAt:new Date().toISOString()}});
  const next=command(projects[0]!,"attempt-native-mode","command-native-mode","claimed-plan",server.appServerEpoch);
  next.payload.resolvedMode="default";
  await runtime.handleCommand(next,1);
  assert.deepEqual(server.receivedSettings,{model:"host-model",effort:"high",mode:"default"});
  assert.equal(store.snapshot().managedThreads["native-plan"]?.acceptedSettings?.mode,"default");
});

for (const releaseFails of [false, true]) test(`claim resume timeout only clears uncertainty after writer release: ${releaseFails}`, async () => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer("claim-timeout", callbacks);
    server.listThreadsHook = async () => [{ nativeThreadId: "idle-host", cwd: project.root, title: "Original", executionState: "idle", historyMode: "legacy" }];
    server.resumeThread = async () => { throw new AgentError("APP_SERVER_TIMEOUT", "thread/resume did not respond in time"); };
    server.unsubscribeThread = async () => { server.unsubscribeCount++; if (releaseFails) throw new Error("exit unproven"); };
    return server;
  }});
  runtime.setTransportGeneration(1); captureCallbacks(runtime); await runtime.initialize();
  const request = claimCommand(project, "idle-host", "timeout-session", server.appServerEpoch);
  await runtime.handleCommand(request, 1);
  const state = store.snapshot();
  assert.equal(state.commandJournal[request.commandId]?.state, releaseFails ? "unknown" : "applied");
  assert.equal(state.commandJournal[request.commandId]?.error?.code, releaseFails ? "APP_SERVER_TIMEOUT" : "THREAD_CLAIM_ABORTED");
  assert.equal(store.canSafelyRestart(), !releaseFails);
  assert.equal(state.managedThreads["idle-host"], undefined);
  assert.equal(state.discoveredThreads["idle-host"]?.title, "Original");
  assert.equal(server.startTurnCount, 0);
  await runtime.shutdown();
});

test("workspace snapshot is captured before execution and delivered on completion without changing task identity",async t=>{
 const {store,projects}=await fixture();const project=projects[0]!;
 await workspacePromisify(workspaceExecFile)('git',['init',project.root]);
 await writeFile(join(project.root,'demo.txt'),'prior edits\n');
 let server!:FakeAppServer;
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>{server=new FakeAppServer('epoch-diff',cb);server.startTurnHook=async thread=>{
  await server.callbacks.onEvent({type:'turn.started',nativeThreadId:thread.nativeThreadId,nativeTurnId:'diff-turn',payload:{}},server.appServerEpoch);
  await writeFile(join(project.root,'demo.txt'),'prior edits\nnew change\n');
  await server.callbacks.onEvent({type:'turn.completed',nativeThreadId:thread.nativeThreadId,nativeTurnId:'diff-turn',payload:{turn:{status:'completed'}}},server.appServerEpoch);
  return {nativeTurnId:'diff-turn',status:'completed'};
 };return server;}});
 runtime.setTransportGeneration(1);captureCallbacks(runtime);await runtime.initialize();t.after(()=>runtime.shutdown());
 await runtime.handleCommand(command(project,'snapshot-attempt','snapshot-command','snapshot-session','epoch-diff'),1);
 const events=store.snapshot().outbox.filter(e=>e.nativeItemId==='workspace-diff-turn');
 assert.equal(events.length,1);assert.equal(events[0]!.logicalSessionId,'snapshot-session');
 assert.match(JSON.stringify(events[0]!.payload),/new change/);
 assert.equal(Object.values(store.snapshot().managedThreads)[0]?.activeTurnId,undefined);
 await runtime.setProjectContentPolicy(project.id,false,7);
 await runtime.handleCommand(command(project,'private-attempt','private-command','private-session','epoch-diff'),1);
 assert.equal(store.snapshot().outbox.filter(e=>e.nativeItemId==='workspace-diff-turn').length,1,'content-disabled task must not emit a snapshot');
});

test("worker can connect after catalog discovery while idle history is still pending", { timeout: 5_000 }, async () => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  const id = "startup-slow-history";
  await store.setManagedThread({ nativeThreadId: id, projectId: project.id, logicalSessionId: "session", executionSegmentId: "segment", contentEpoch: 1, appServerEpoch: "previous", policyVersion: "remote-restricted-v1", policyVerified: false, historySyncInitialized: true, createdAt: new Date().toISOString() });
  const history = deferred<ThreadHistorySnapshot>();
  let reading = false;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => {
    const server = new FakeAppServer("startup", callbacks);
    server.readThread = async () => { reading = true; return history.promise; };
    return server;
  } });
  try {
    await runtime.initialize({ backgroundHistory: true });
    assert.equal(reading, true);
    assert.equal(runtime.readyForHealthCheck(), true);
  } finally {
    history.resolve({ nativeThreadId: id, cwd: project.root, historyMode: "legacy", executionState: "idle", updatedAt: null, items: [] });
    await runtime.shutdown();
  }
});

test("new projects and lanes can execute their first task while unrelated history hydration is blocked", { timeout: 6_000 }, async t => {
  const { directory, store, projects } = await fixture(); const project = projects[0]!;
  const git = (...args: string[]) => workspacePromisify(workspaceExecFile)("git", ["-C", project.root, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  await git("init", "-q", "-b", "main"); await writeFile(join(project.root, "a.txt"), "a\n"); await git("add", "."); await git("commit", "-qm", "init");
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => (server = new FakeAppServer("epoch-fast-registration", callbacks)) });
  runtime.setTransportGeneration(1);
  const { registryChanges } = captureCallbacks(runtime);
  await runtime.initialize();
  await store.setManagedThread({ nativeThreadId: "slow-history", projectId: project.id, logicalSessionId: "history-session", executionSegmentId: "history-segment", contentEpoch: 1, appServerEpoch: server.appServerEpoch, policyVersion: "remote-restricted-v1", policyVerified: true, historySyncInitialized: true, createdAt: new Date().toISOString() });
  const history = deferred<ThreadHistorySnapshot>();
  let historyRequested = false;
  const readThread = server.readThread.bind(server);
  server.readThread = async id => { if (id === "slow-history") { historyRequested = true; return history.promise; } return readThread(id); };
  let hydrationDone = false;
  const hydration = runtime.refreshCatalog(false).then(() => { hydrationDone = true; });
  t.after(async () => { history.resolve({ nativeThreadId: "slow-history", cwd: project.root, historyMode: "legacy", executionState: "idle", updatedAt: null, items: [] }); await hydration; await runtime.shutdown(); });
  await waitFor(() => historyRequested, "the background history hydration was not started");
  let modelRefreshes = 0;
  (server as AppServerClient).refreshCodexCatalog = async () => { modelRefreshes++; throw new Error("unrelated model service unavailable"); };
  const before = registryChanges.count;
  const added = await runtime.addProject(join(directory, "new-project"), "new-project", true);
  assert.ok(registryChanges.count > before);
  assert.equal(store.externalProjectActivity(added.id, server.appServerEpoch), undefined);
  await runtime.handleCommand(command(added, "new-project-attempt", "new-project-command", "new-project-session", server.appServerEpoch), 1);
  assert.equal(store.snapshot().commandJournal["new-project-command"]?.state, "applied");
  assert.equal(server.startTurnCount, 1, "the first task must execute immediately after project creation");

  const created = await runtime.manageWorktree("worktree.create", { projectExternalId: project.id, provider: "codex", alias: "fast-lane", name: "fast-lane", setup: false });
  const joined = await runtime.manageWorktree("worktree.create", { projectExternalId: project.id, provider: "claude", alias: "fast-lane", adoptPath: created.canonicalRoot, setup: false });
  assert.equal(created.canonicalRoot, joined.canonicalRoot);
  assert.equal(store.externalProjectActivity(String(joined.projectExternalId), server.appServerEpoch), undefined);
  const lane = store.snapshot().projects.find(candidate => candidate.id === created.projectExternalId)!;
  await runtime.handleCommand(command(lane, "new-lane-attempt", "new-lane-command", "new-lane-session", server.appServerEpoch), 1);
  assert.equal(store.snapshot().commandJournal["new-lane-command"]?.state, "applied");
  assert.equal(server.startTurnCount, 2, "the first lane task must not wait for unrelated history");
  assert.equal(hydrationDone, false);
  assert.equal(modelRefreshes, 0, "registering a directory does not change the provider's model catalog");
});

test("shared project registration scans once and permits the first turn without a native session", async t => {
  const { directory, store } = await fixture();
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => {
    server = new FakeAppServer("epoch-shared-registration", callbacks);
    return Object.assign(server, { getAgentRuntimes: () => ({
      claude: { installed: true }, antigravity: { installed: true, state: "login_required" },
    }) });
  }});
  runtime.setTransportGeneration(1);
  await runtime.initialize();
  t.after(async () => { await runtime.shutdown(); store.close(); });
  const before = server.listCount;
  const { projects, discoveryReady } = await runtime.addProjectProviders(join(directory, "shared"), "shared", true, ["codex", "claude", "antigravity"]);
  assert.equal(discoveryReady, true);
  assert.deepEqual(projects.map(project => project.provider), ["codex", "claude", "antigravity"]);
  assert.equal(server.listCount - before, 1);
  assert.equal(server.createThreadCount, 0);
  const codex = projects[0]!;
  assert.equal(store.externalProjectActivity(codex.id, server.appServerEpoch), undefined);
  assert.equal(store.externalProjectActivity(projects[1]!.id, server.appServerEpoch), undefined);
  await runtime.handleCommand(command(codex, "shared-attempt", "shared-command", "shared-first-session", server.appServerEpoch), 1);
  assert.equal(store.snapshot().commandJournal["shared-command"]?.state, "applied");
  assert.equal(server.startTurnCount, 1);
});

test("registration waits for activity metadata and its first task refuses an external running thread", async t => {
  const { directory, store } = await fixture();
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => (server = new FakeAppServer("epoch-project-activity", callbacks)) });
  runtime.setTransportGeneration(1); captureCallbacks(runtime); await runtime.initialize();
  const metadata = deferred<DiscoveredThreadSummary[]>();
  t.after(async () => { metadata.resolve([]); await runtime.shutdown(); });
  server.listThreadsHook = () => metadata.promise;
  const root = join(directory, "external-project");
  let returned = false;
  const adding = runtime.addProject(root, "external-project", true).then(project => { returned = true; return project; });
  await waitFor(() => server.listCount > 1, "registration did not check native activity");
  assert.equal(returned, false);
  metadata.resolve([{ nativeThreadId: "external-running", cwd: root, title: "Host task", executionState: "running" }]);
  const added = await adding;
  await runtime.handleCommand(command(added, "external-attempt", "external-command", "external-session", server.appServerEpoch), 1);
  assert.equal(server.startTurnCount, 0);
  assert.equal(store.snapshot().commandJournal["external-command"]?.error?.code, "PROJECT_EXTERNAL_ACTIVITY");
});

test("registration cannot mark discovery healthy with metadata from a replaced runtime epoch", async t => {
  const { directory, store } = await fixture();
  let server!: FakeAppServer; let epoch = 0;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => (server = new FakeAppServer(`epoch-registration-${++epoch}`, callbacks)) });
  captureCallbacks(runtime); await runtime.initialize();
  const oldServer = server;
  const metadata = deferred<DiscoveredThreadSummary[]>();
  t.after(async () => { metadata.resolve([]); await runtime.shutdown(); });
  oldServer.listThreadsHook = () => metadata.promise;
  const adding = runtime.addProject(join(directory, "epoch-project"), "epoch-project", true);
  const failure = assert.rejects(adding, { code: "PROJECT_DISCOVERY_UNAVAILABLE" });
  await waitFor(() => oldServer.listCount > 1, "registration did not start its activity check");
  await runtime.reconnectRuntime();
  assert.notEqual(server.appServerEpoch, oldServer.appServerEpoch);
  metadata.resolve([]);
  await failure;
  const project = store.snapshot().projects.find(candidate => candidate.alias === "epoch-project")!;
  assert.notEqual(store.snapshot().projectDiscovery[project.id]?.appServerEpoch, oldServer.appServerEpoch);
});

test("worktree lanes register per agent, report their repository to the panel and refuse removal while busy", async (t) => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  const git = (...args: string[]) => workspacePromisify(workspaceExecFile)("git", ["-C", project.root, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  await git("init", "-q", "-b", "main"); await writeFile(join(project.root, "a.txt"), "a\n"); await git("add", "."); await git("commit", "-qm", "init");
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: (cb) => (server = new FakeAppServer("epoch-worktree", cb)) });
  runtime.setTransportGeneration(1); const { registryChanges } = captureCallbacks(runtime); await runtime.initialize(); t.after(() => runtime.shutdown());

  const created = await runtime.manageWorktree("worktree.create", { projectExternalId: project.id, provider: "claude", alias: "project-1-lane", name: "lane", setup: false });
  assert.equal(created.branch, "af/lane");
  const joined = await runtime.manageWorktree("worktree.create", { projectExternalId: project.id, provider: "codex", alias: "project-1-lane", adoptPath: created.canonicalRoot, setup: false });
  assert.equal(joined.canonicalRoot, created.canonicalRoot);
  assert.ok(registryChanges.count >= 2);
  const reported = (runtime.helloPayload().projects as Record<string, unknown>[]).filter(item => item.canonicalRoot === created.canonicalRoot);
  assert.deepEqual(reported.map(item => [item.provider, item.repoRoot, item.branch, item.worktreeBase, item.worktreeRemoved]).sort(),
    [["claude", project.root, "af/lane", "main", false], ["codex", project.root, "af/lane", "main", false]]);
  const overview = await runtime.readWorktrees({ action: "overview", projectExternalId: project.id }) as { lanes: { path: string; providers: string[] }[] };
  assert.deepEqual(overview.lanes.map(lane => [lane.path, lane.providers.sort()]), [[created.canonicalRoot, ["claude", "codex"]]]);
  await assert.rejects(runtime.manageWorktree("worktree.create", { projectExternalId: joined.projectExternalId, provider: "codex", alias: "x", name: "nested", setup: false }), /主仓库/);

  await store.setManagedThread({ nativeThreadId: "thread-lane", projectId: String(joined.projectExternalId), logicalSessionId: "session-lane", executionSegmentId: "segment-lane", appServerEpoch: server.appServerEpoch, policyVerified: true, activeTurnId: "turn-lane", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", policyVersion: 1, contentEpoch: 1 } as unknown as ManagedThread);
  await assert.rejects(runtime.manageWorktree("worktree.remove", { projectExternalId: created.projectExternalId, deleteBranch: true, force: false }), /仍有任务在运行/);
  const { activeTurnId: _finished, ...idle } = store.snapshot().managedThreads["thread-lane"]!;
  await store.setManagedThread(idle as ManagedThread);
  assert.deepEqual(await runtime.manageWorktree("worktree.remove", { projectExternalId: created.projectExternalId, deleteBranch: true, force: false }), { removed: true, branch: "af/lane", branchDeleted: true });
  assert.ok((runtime.helloPayload().projects as Record<string, unknown>[]).filter(item => item.canonicalRoot === created.canonicalRoot).every(item => item.worktreeRemoved === true));
  await assert.rejects(runtime.readWorktrees({ action: "diff", projectExternalId: joined.projectExternalId }), /不是可用的工作树/);
});

test("a worktree can carry a Codex conversation: the copy lives in the lane, the original is untouched, failures leave no lane", async (t) => {
  const { store, projects } = await fixture(); const project = projects[0]!;
  const git = (...args: string[]) => workspacePromisify(workspaceExecFile)("git", ["-C", project.root, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  await git("init", "-q", "-b", "main"); await writeFile(join(project.root, "a.txt"), "a\n"); await git("add", "."); await git("commit", "-qm", "init");
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: (cb) => (server = new FakeAppServer("epoch-fork", cb)) });
  runtime.setTransportGeneration(1); captureCallbacks(runtime); await runtime.initialize(); t.after(() => runtime.shutdown());
  assert.equal((runtime.helloPayload().capabilities as Record<string, unknown>).worktreeFork, true);
  server.listThreadsHook = async () => server.forks.map(fork => ({ nativeThreadId: `fork-of-${fork.source}`, cwd: fork.target!, title: "Copied conversation", executionState: "idle" as const }));
  const thread = (nativeThreadId: string, extra: Record<string, unknown> = {}) => ({ nativeThreadId, projectId: project.id, logicalSessionId: `session-${nativeThreadId}`, executionSegmentId: `segment-${nativeThreadId}`, appServerEpoch: server.appServerEpoch, policyVerified: true, subscribed: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", policyVersion: 1, contentEpoch: 1, ...extra }) as unknown as ManagedThread;
  await store.setManagedThread(thread("source-thread"));
  const request = (name: string, forkNativeThreadId: string, provider = "codex") => ({ projectExternalId: project.id, provider, alias: `project-1-${name}`, name, forkNativeThreadId, setup: false });

  const copied = await runtime.manageWorktree("worktree.create", request("copy", "source-thread"));
  assert.equal(copied.forkedNativeThreadId, "fork-of-source-thread");
  assert.deepEqual(server.forks, [{ source: "source-thread", target: copied.canonicalRoot }]);
  assert.equal(store.snapshot().discoveredThreads["fork-of-source-thread"]?.projectId, copied.projectExternalId, "the copied conversation is already discoverable in its lane");
  assert.equal(store.externalProjectActivity(String(copied.projectExternalId), server.appServerEpoch), undefined);
  const original = store.snapshot().managedThreads["source-thread"]!;
  assert.deepEqual([original.projectId, original.subscribed, original.policyVerified], [project.id, false, false], "the original stays in its project; it only re-verifies before its next turn");

  // A session that already lives in a lane can be copied into another lane of the same repository.
  await store.setManagedThread(thread("lane-thread", { projectId: String(copied.projectExternalId) }));
  assert.equal((await runtime.manageWorktree("worktree.create", request("second", "lane-thread"))).forkedNativeThreadId, "fork-of-lane-thread");

  await store.setManagedThread(thread("busy-thread", { activeTurnId: "turn-1" }));
  await assert.rejects(runtime.manageWorktree("worktree.create", request("busy", "busy-thread")), /正在执行/);
  await assert.rejects(runtime.manageWorktree("worktree.create", request("gone", "missing")), /不存在/);
  await assert.rejects(runtime.manageWorktree("worktree.create", request("claude", "source-thread", "claude")), /只有 Codex/);
  await assert.rejects(runtime.manageWorktree("worktree.create", { ...request("adopt", "source-thread"), name: undefined, adoptPath: String(copied.canonicalRoot) }), /只有 Codex/);

  server.forkFailure = new AgentError("THREAD_BUSY", "native refused");
  const before = (await git("worktree", "list")).stdout.split("\n").filter(Boolean).length;
  await assert.rejects(runtime.manageWorktree("worktree.create", request("broken", "source-thread")), /native refused/);
  assert.equal((await git("worktree", "list")).stdout.split("\n").filter(Boolean).length, before, "the lane made for a failed copy is removed again");
  assert.equal((await git("branch", "--list", "af/broken")).stdout.trim(), "");
  assert.ok(!(runtime.helloPayload().projects as Record<string, unknown>[]).some(item => String(item.alias).endsWith("-broken") && item.worktreeRemoved !== true));
});


test("heartbeats report background Git dirtiness without waiting for a model turn", async t => {
  const { store, projects } = await fixture();
  const project = projects[0]!;
  await workspacePromisify(workspaceExecFile)("git", ["-C", project.root, "init"]);
  await writeFile(join(project.root, "pending.txt"), "not committed");
  const runtime = new AgentRuntime({ store, identity, pairing, support, appServerFactory: callbacks => new FakeAppServer("git-status", callbacks) });
  t.after(async () => { await runtime.shutdown(); store.close(); });
  await runtime.initialize();
  const first = runtime.heartbeatPayload();
  assert.deepEqual((first.discovery as Record<string, unknown>).workspaceGitStatus, []);
  await waitFor(() => {
    const discovery = runtime.heartbeatPayload().discovery as { workspaceGitStatus: Array<{ cwd: string; dirty: boolean }> };
    return discovery.workspaceGitStatus.some(status => status.cwd === project.root && status.dirty);
  }, "Git status should arrive on a later heartbeat");
  assert.equal(Object.keys(store.snapshot().commandJournal).length, 0);
});

test("a completed Grok session fork requests a catalog scan without failing when the scan cannot start", async (t) => {
  const { store, projects } = await fixture();
  const grok = { ...(await resolveProject(projects[0]!.root, "grok-lane")), provider: "grok" as const };
  await store.addProject(grok);
  const calls: string[] = [];
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({
    store, identity, pairing, support,
    appServerFactory: (callbacks) => (server = Object.assign(new FakeAppServer("epoch-grok-fork", callbacks), {
      getAgentRuntimes: () => ({ grok: { installed: true, version: "grok 1.0.70", state: "ready", checkedAt: new Date().toISOString(), nativeManagement: true } }),
      manageGrok: async (_thread: ManagedThread, _project: ProjectRecord, request: { operation: string }) => {
        calls.push(request.operation);
        return { operation: request.operation, status: "ok", rows: [] };
      },
    })),
  });
  runtime.setTransportGeneration(1);
  const { acks } = captureCallbacks(runtime);
  await runtime.initialize();
  t.after(() => runtime.shutdown());
  await store.setManagedThread({ nativeThreadId: "thread-fork", projectId: grok.id, logicalSessionId: "session-fork", executionSegmentId: "segment-session-fork", appServerEpoch: server.appServerEpoch, policyVerified: true, policyVersion: "remote-restricted-v1", contentEpoch: 1, createdAt: new Date().toISOString() });
  const scans: string[] = [];
  const sync = (runtime as unknown as { catalogSync: { request: (change: string) => void } }).catalogSync;
  sync.request = (change) => { scans.push(change); };
  const manage = (attemptId: string, operation: string, confirmed = false) => runtime.handleCommand({
    ...command(grok, attemptId, attemptId, "session-fork", server.appServerEpoch),
    type: "grok.manage",
    payload: { operation, arguments: {}, ...(confirmed ? { confirmed: true } : {}) },
    precondition: { nativeThreadId: "thread-fork", expectedActiveTurnId: null, projectLeaseVersion: grok.identityVersion },
  }, 1);
  await manage("fork-read", "tasks.list");
  assert.deepEqual([...scans], []);
  await manage("fork-ok", "session.fork", true);
  assert.deepEqual([...scans], ["full"]);
  assert.deepEqual(calls, ["tasks.list", "session.fork"]);
  sync.request = () => { throw new Error("catalog unavailable"); };
  await manage("fork-scan-down", "session.fork", true);
  assert.deepEqual(ackStates(acks, "fork-scan-down"), ["claimed", "invoking", "responded", "applied"]);
  assert.deepEqual(calls, ["tasks.list", "session.fork", "session.fork"]);
});

for(const mode of ['idle','running','unknown','wrong-cwd','changed-turn','runtime-changed'] as const)test(`user retry clears an orphan only after native activity and identity checks: ${mode}`,async t=>{
 const {store,projects}=await fixture();const project=projects[0]!;
 const old:ManagedThread={nativeThreadId:'orphan-native',logicalSessionId:'orphan-session',executionSegmentId:'orphan-segment',projectId:project.id,sessionCwd:project.root,appServerEpoch:'old-runtime',policyVersion:'remote-restricted-v1',policyVerified:true,contentEpoch:1,createdAt:'2026-09-08T00:00:00Z',activeTurnId:'orphan-turn',lastTurnId:'orphan-turn',lastTurnStatus:'inProgress'};
 await store.setManagedThread(old);let server!:FakeAppServer;let reads=0;
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>{
  server=new FakeAppServer('new-runtime',cb);
  return Object.assign(server,{
   readTurnOutcome:async()=>{throw Error('Retry must not depend on missing terminal proof');},
   readThread:async()=>{reads++;if(mode==='changed-turn')await store.updateManagedThread(old.nativeThreadId,v=>{v.activeTurnId='new-turn';});return {nativeThreadId:old.nativeThreadId,cwd:mode==='wrong-cwd'?'/wrong':project.root,executionState:mode==='running'?'running':mode==='unknown'?'unknown':'idle',historyMode:'legacy',updatedAt:1,items:[]};},
  });
 }});captureCallbacks(runtime);await runtime.initialize();t.after(()=>runtime.shutdown());
 const target={mode:'dismiss',appServerEpoch:mode==='runtime-changed'?'another-runtime':'new-runtime',nativeThreadId:old.nativeThreadId,nativeTurnId:old.activeTurnId,previousAppServerEpoch:old.appServerEpoch,logicalSessionId:old.logicalSessionId,executionSegmentId:old.executionSegmentId,contentEpoch:old.contentEpoch};
 if(mode==='runtime-changed'){await assert.rejects(runtime.recoverFrozenSession(target),/重连/);assert.equal(reads,0);return;}
 const result=await runtime.recoverFrozenSession(target);assert.equal(result.recovered,mode==='idle');
 assert.equal(server.startTurnCount,0);assert.equal(server.createThreadCount,0);
 const state=store.snapshot();assert.equal(Object.keys(state.commandJournal).length,0);
 const events=state.outbox.filter(e=>e.payload.userRequestedRecovery===true);assert.equal(events.length,mode==='idle'?1:0);
 if(mode==='idle'){
  assert.equal(events[0]?.type,'turn.interrupted');assert.equal(events[0]?.payload.resultKnown,false);
  assert.equal(state.managedThreads[old.nativeThreadId]?.activeTurnId,undefined);
  assert.equal(state.managedThreads[old.nativeThreadId]?.appServerEpoch,'new-runtime');
  assert.equal(state.managedThreads[old.nativeThreadId]?.lastTurnStatus,'interrupted');
  assert.equal(state.managedThreads[old.nativeThreadId]?.logicalSessionId,old.logicalSessionId);
 }
});

for(const provider of ['codex','claude','cursor','grok','kimi','qwen','codebuddy'] as const)test(`unified retry durably clears unknown state without replay: ${provider}`,async t=>{
 const {store,projects,directory}=await fixture();const project=projects[0]!;project.provider=provider;
 await store.update(s=>{s.projects[0]!.provider=provider;});
 let server!:FakeAppServer;const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>(server=new FakeAppServer('current-runtime',cb))});
 captureCallbacks(runtime);await runtime.initialize();t.after(async()=>{await runtime.shutdown();store.close();});
 const thread:ManagedThread={nativeThreadId:`native-${provider}`,projectId:project.id,logicalSessionId:'session',executionSegmentId:'segment-session',contentEpoch:1,appServerEpoch:server.appServerEpoch,sessionCwd:project.root,policyVersion:'remote-restricted-v1',policyVerified:true,createdAt:new Date().toISOString(),activeTurnId:'stale-turn'};
 await store.setManagedThread(thread);
 server.histories.set(thread.nativeThreadId,{nativeThreadId:thread.nativeThreadId,cwd:project.root,executionState:'idle',historyMode:'legacy',updatedAt:1,items:[]});
 const c=command(project,'uncertain-attempt','uncertain','session',server.appServerEpoch);
 await store.claimCommand(c,'hash');await store.reserveProjectCommand({projectId:project.id,commandId:c.commandId,attemptId:c.attemptId,envelopeHash:'hash',appServerEpoch:server.appServerEpoch});
 await store.markCommandUnknown(c.attemptId,{code:'DISCONNECT',message:'Original unknown result'});
 const before=store.snapshot();assert.equal(store.canSafelyRestart(),false);
 const target={mode:'retry',appServerEpoch:server.appServerEpoch,projectExternalId:project.id,logicalSessionId:'session',executionSegmentId:'segment-session',contentEpoch:1,nativeThreadId:thread.nativeThreadId,nativeTurnId:'stale-turn',recoveryToken:'a'.repeat(64),commands:[{command_id:c.commandId}]};
 const result=await runtime.recoverFrozenSession(target);assert.equal(result.recovered,true);assert.equal(result.resultKnown,false);
 const state=store.snapshot();assert.equal(state.managedThreads[thread.nativeThreadId]?.activeTurnId,undefined);assert.equal(Object.keys(state.projectReservations).length,0);assert.equal(store.canSafelyRestart(),true);
 assert.deepEqual(state.commandJournal,before.commandJournal,'original unknown result is preserved');assert.deepEqual(state.outbox,before.outbox,'no fabricated native terminal event');
 assert.equal(server.startTurnCount,0);assert.equal(server.createThreadCount,0);assert.equal(server.interruptTurnCount,0);
 const reads=server.readCount;assert.deepEqual(await runtime.recoverFrozenSession(target),result);assert.equal(server.readCount,reads,'same request is idempotent');
 const reopened=new StateStore(join(directory,'state'));await reopened.initialize();t.after(()=>reopened.close());
 assert.equal(reopened.snapshot().sessionRecoveryReceipts?.[String(target.recoveryToken)]?.recovered,true);
 await assert.rejects(reopened.claimCommand({...c,attemptId:'late-replay'},'hash'),/不会重发/);
 // An old completion arriving after the next turn starts cannot unsubscribe it.
 await store.updateManagedThread(thread.nativeThreadId,v=>{v.activeTurnId='new-turn';v.subscribed=true;});
 const unsubscribes=server.unsubscribeCount;
 await server.callbacks.onEvent({type:'turn.completed',nativeThreadId:thread.nativeThreadId,nativeTurnId:'stale-turn',payload:{}},server.appServerEpoch);
 assert.equal(server.unsubscribeCount,unsubscribes);assert.equal(store.snapshot().managedThreads[thread.nativeThreadId]?.activeTurnId,'new-turn');
});
for(const scenario of ['no-turn','sibling-orphan','running','unknown','wrong-cwd','changed-turn','changed-epoch','foreign-binding'] as const)test(`unified retry host checks: ${scenario}`,async t=>{
 const {store,projects}=await fixture();const project=projects[0]!;
 let server!:FakeAppServer;const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>(server=new FakeAppServer('same-runtime',cb))});
 captureCallbacks(runtime);await runtime.initialize();t.after(async()=>{await runtime.shutdown();store.close();});
 const thread:ManagedThread={nativeThreadId:'original',projectId:project.id,logicalSessionId:'session',executionSegmentId:'segment',contentEpoch:1,appServerEpoch:server.appServerEpoch,policyVersion:'remote-restricted-v1',policyVerified:true,createdAt:new Date().toISOString(),...(scenario==='no-turn'?{}:{activeTurnId:'old-turn'})};
 await store.setManagedThread(thread);
 if(scenario==='sibling-orphan')await store.setManagedThread({...thread,nativeThreadId:'sibling',logicalSessionId:'other',activeTurnId:'other-stale'});
 const sibling=store.snapshot().managedThreads.sibling;
 const originalRead=server.readThread.bind(server);server.readThread=async id=>{
  if(scenario==='changed-turn')await store.updateManagedThread(id,v=>{v.activeTurnId='new-turn';});
  return originalRead(id);
 };
 server.histories.set('original',{nativeThreadId:'original',cwd:scenario==='wrong-cwd'?'/wrong':project.root,executionState:scenario==='running'?'running':scenario==='unknown'?'unknown':'idle',historyMode:'legacy',updatedAt:1,items:[]});
 const target={mode:'retry',appServerEpoch:scenario==='changed-epoch'?'other-runtime':server.appServerEpoch,projectExternalId:project.id,logicalSessionId:scenario==='foreign-binding'?'other':'session',executionSegmentId:'segment',contentEpoch:1,nativeThreadId:'original',nativeTurnId:thread.activeTurnId??null,recoveryToken:'b'.repeat(64),commands:[]};
 if(['wrong-cwd','changed-turn','changed-epoch','foreign-binding'].includes(scenario))await assert.rejects(runtime.recoverFrozenSession(target));
 else assert.equal((await runtime.recoverFrozenSession(target)).recovered,['no-turn','sibling-orphan'].includes(scenario));
 assert.deepEqual(store.snapshot().managedThreads.sibling,sibling,'never clears another session');
 assert.equal(server.startTurnCount,0);assert.equal(server.createThreadCount,0);assert.equal(server.interruptTurnCount,0);
});
test('unified retry refuses an in-flight command and blocks command dispatch while checking native state',async t=>{
 const {store,projects}=await fixture();const project=projects[0]!;let server!:FakeAppServer;
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>(server=new FakeAppServer('runtime',cb))});runtime.setTransportGeneration(1);
 const {acks}=captureCallbacks(runtime);await runtime.initialize();t.after(async()=>{await runtime.shutdown();store.close();});
 const started=deferred<ThreadHistorySnapshot>();let checking=false;
 await store.setManagedThread({nativeThreadId:'original',projectId:project.id,logicalSessionId:'session',executionSegmentId:'segment-session',contentEpoch:1,appServerEpoch:server.appServerEpoch,policyVersion:'remote-restricted-v1',policyVerified:true,createdAt:new Date().toISOString()});
 server.readThread=async()=>{checking=true;return started.promise;};
 const target={mode:'retry',appServerEpoch:server.appServerEpoch,projectExternalId:project.id,logicalSessionId:'session',executionSegmentId:'segment-session',contentEpoch:1,nativeThreadId:'original',nativeTurnId:null,recoveryToken:'c'.repeat(64),commands:[]};
 const recovery=runtime.recoverFrozenSession(target);await waitFor(()=>checking,'native check did not start');
 await runtime.handleCommand(command(project,'during-recovery','during-recovery','session',server.appServerEpoch),1);
 assert.deepEqual(ackStates(acks,'during-recovery'),['invalidated']);assert.equal(server.startTurnCount,0);
 started.resolve({nativeThreadId:'original',cwd:project.root,executionState:'idle',historyMode:'legacy',updatedAt:1,items:[]});await recovery;
 const entering=deferred<void>(),release=deferred<TurnStartResult>();
 server.startTurnHook=async()=>{entering.resolve();return release.promise;};
 const sending=runtime.handleCommand(command(project,'new-send','new-send','session',server.appServerEpoch),1);
 await entering.promise;
 assert.equal((await runtime.recoverFrozenSession({...target,recoveryToken:'d'.repeat(64)})).recovered,false);
 release.resolve({nativeTurnId:'new-turn',status:'inProgress'});await sending;
});
for(const shape of ['before-invoke','existing-original','unknown-invocation'] as const)test(`first-message recovery preserves host identity or proves no native invocation: ${shape}`,async t=>{
 const {store,projects}=await fixture();const project=projects[0]!;let server!:FakeAppServer;
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>(server=new FakeAppServer('runtime',cb))});captureCallbacks(runtime);await runtime.initialize();t.after(async()=>{await runtime.shutdown();store.close();});
 const c=command(project,'first-attempt','first-command','first-session',server.appServerEpoch);
 await store.claimCommand(c,'first-hash');
 if(shape==='unknown-invocation')await store.update(s=>{s.commandJournal[c.commandId]!.invokingAt=new Date().toISOString();});
 await store.markCommandUnknown(c.attemptId,{code:'DISCONNECT',message:'disconnected'});
 if(shape==='existing-original'){
  await store.setManagedThread({nativeThreadId:'original',projectId:project.id,logicalSessionId:c.logicalSessionId,executionSegmentId:c.executionSegmentId,contentEpoch:1,appServerEpoch:server.appServerEpoch,policyVersion:'remote-restricted-v1',policyVerified:true,createdAt:new Date().toISOString()});
  server.histories.set('original',{nativeThreadId:'original',cwd:project.root,executionState:'idle',historyMode:'legacy',updatedAt:1,items:[]});
 }
 const target={mode:'retry',appServerEpoch:server.appServerEpoch,projectExternalId:project.id,logicalSessionId:c.logicalSessionId,executionSegmentId:c.executionSegmentId,contentEpoch:1,nativeThreadId:null,nativeTurnId:null,recoveryToken:'e'.repeat(64),commands:[{command_id:c.commandId}]};
 if(shape==='unknown-invocation'){
  await assert.rejects(runtime.recoverFrozenSession(target),/重新扫描/);assert.equal(store.snapshot().recoveryDisposals?.[c.commandId],undefined);
 }else{
  const result=await runtime.recoverFrozenSession(target);assert.equal(result.recovered,true);assert.equal(result.nativeThreadId,shape==='existing-original'?'original':null);
  assert.equal(server.readCount,shape==='existing-original'?1:0);assert.equal(store.canSafelyRestart(),true);
 }
 assert.equal(server.createThreadCount,0);assert.equal(server.startTurnCount,0);
});


test("unchanged verified native history skips body reads across restart; appends and file replacement invalidate it", async t => {
  const {store,projects}=await fixture();const project=projects[0]!;const id="fingerprint-native";
  const home=await mkdtemp(join(tmpdir(),"history-source-"));await mkdir(join(home,"sessions"));
  const path=join(home,"sessions","rollout.jsonl");
  const header=JSON.stringify({type:"session_meta",payload:{id,cwd:project.root}})+"\n";
  await writeFile(path,header);
  const snapshot:ThreadHistorySnapshot={nativeThreadId:id,cwd:project.root,historyMode:"paginated",executionState:"idle",updatedAt:1,items:[],paged:true,rolloutPath:path};
  let reads=0;
  const runtime=new AgentRuntime({store,identity,pairing,support:{...support,codexProfile:{...support.codexProfile!,codexHome:home}},appServerFactory:cb=>Object.assign(new FakeAppServer("fingerprint-epoch",cb),{
    readHistoryPage:async()=>{reads++;return {items:[{nativeTurnId:"turn",nativeItemId:`item-${reads}`,item:{type:"agentMessage",id:`item-${reads}`,text:"unchanged text"}}],nextCursor:null,pageSize:4};}
  })});
  await runtime.initialize();t.after(async()=>{await runtime.shutdown();store.close();await (await import("node:fs/promises")).rm(home,{recursive:true,force:true});});
  await store.setManagedThread({nativeThreadId:id,projectId:project.id,logicalSessionId:"fingerprint-session",executionSegmentId:"fingerprint-segment",appServerEpoch:"fingerprint-epoch",policyVersion:"remote-restricted-v1",policyVerified:false,contentEpoch:1,createdAt:new Date().toISOString(),historySyncInitialized:true});
  const sync=()=> (runtime as unknown as {syncPagedHistory(t:ManagedThread,existing:boolean,snapshot:ThreadHistorySnapshot):Promise<number>}).syncPagedHistory(store.snapshot().managedThreads[id]!,false,snapshot);
  await sync();assert.equal(reads,1);await sync();assert.equal(reads,1);
  const reopened=new StateStore(store.dataDir);await reopened.initialize();
  assert.equal(reopened.snapshot().managedThreads[id]?.historySourceFingerprint,store.snapshot().managedThreads[id]?.historySourceFingerprint);
  assert.equal(reopened.snapshot().managedThreads[id]?.historyPageSize,4);reopened.close();
  await (await import("node:fs/promises")).appendFile(path,'{"new":true}\n');await sync();assert.equal(reads,2);
  await sync();assert.equal(reads,2);
  await (await import("node:fs/promises")).unlink(path);await writeFile(path,header);await sync();assert.equal(reads,3);
  await (await import("node:fs/promises")).unlink(path);await sync();assert.equal(reads,4,"unverified source must never suppress reads");
});

test("history byte budget yields at a committed page and resumes with persisted smaller limits", async t => {
  const {store,projects}=await fixture();const id="byte-budget";const project=projects[0]!;const requests:unknown[]=[];
  const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>Object.assign(new FakeAppServer("bytes-epoch",cb),{
    readHistoryPage:async(_id:string,cursor:string|null,size?:number)=>{requests.push([cursor,size]);return {items:[{nativeTurnId:"turn",nativeItemId:cursor??"first",item:{type:"agentMessage",id:cursor??"first",text:"body"}}],nextCursor:cursor?null:"second",bytesRead:9*1024*1024,pageSize:4};}
  })});
  await runtime.initialize();t.after(async()=>{await runtime.shutdown();store.close();});
  await store.setManagedThread({nativeThreadId:id,projectId:project.id,logicalSessionId:"byte-session",executionSegmentId:"byte-segment",appServerEpoch:"bytes-epoch",policyVersion:"remote-restricted-v1",policyVerified:false,contentEpoch:1,createdAt:new Date().toISOString(),historySyncInitialized:true});
  const sync=()=> (runtime as unknown as {syncPagedHistory(t:ManagedThread,b:boolean):Promise<number>}).syncPagedHistory(store.snapshot().managedThreads[id]!,false);
  await sync();assert.deepEqual(requests,[[null,undefined]]);assert.equal(store.snapshot().managedThreads[id]?.historyPage?.cursor,"second");
  await sync();assert.deepEqual(requests,[[null,undefined],["second",4]]);assert.equal(store.snapshot().managedThreads[id]?.historyPage?.complete,true);
  assert.equal(store.snapshot().outbox.filter(e=>e.type==="item.completed").length,2);
});


test("file references reach native turns as complete original files; failed downloads never start a turn",async t=>{
  const {store,projects}=await fixture(2);
  let server!:FakeAppServer;
  const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:cb=>(server=new FakeAppServer("epoch-files",cb))});
  runtime.setTransportGeneration(1);const {acks}=captureCallbacks(runtime);await runtime.initialize();t.after(()=>runtime.shutdown());
  const content=Buffer.alloc(5*1024*1024+15,97),hash=createHash('sha256').update(content).digest('hex');
  const file={id:'upl_'+'b'.repeat(32),name:'report.txt',relativePath:'docs/report.txt',mimeType:'text/plain',size:content.length,sha256:hash};
  let downloads=0;
  const fetch=t.mock.method(globalThis,'fetch',async(input:any)=>{
    const url=new URL(String(input));assert.match(url.pathname,/file-uploads/);assert.equal(url.searchParams.get('commandId'),'file-command');downloads++;
    const offset=Number(url.pathname.split('/').at(-1));return new Response(content.subarray(offset,offset+1024*1024));
  });
  server.startTurnHook=async()=>{assert.equal(downloads,6);assert.deepEqual(await readFile(join(server.receivedExtras!.attachments![0]!.path,'report.txt')),content);return {nativeTurnId:'turn-files',status:'inProgress'};};
  const first=command(projects[0]!,'file-attempt','file-command','file-session',server.appServerEpoch);first.payload={prompt:'',fileReferences:[file]};
  await runtime.handleCommand(first,1);
  assert.equal(server.startTurnCount,1);assert.equal(server.receivedExtras!.attachments![0]!.name,'docs');assert.ok(ackStates(acks,'file-attempt').includes('applied'));
  assert.equal((await readFile(join(server.receivedExtras!.attachments![0]!.path,'..','.gitignore'),'utf8')),'*\n');
  fetch.mock.mockImplementation(async()=>new Response('',{status:401}));
  const second=command(projects[1]!,'file-denied','file-denied','denied-session',server.appServerEpoch);second.payload={prompt:'Use this file',fileReferences:[file]};
  await runtime.handleCommand(second,1);assert.equal(server.startTurnCount,1);assert.ok(ackStates(acks,'file-denied').includes('applied'));
  assert.equal(store.snapshot().inbox['file-denied']?.error?.code,'ATTACHMENT_PREPARATION_FAILED');
  assert.equal(ackStates(acks,'file-denied').includes('unknown'),false);
  assert.equal(store.snapshot().projectReservations[projects[1]!.id],undefined);
});

for(const provider of ['devin','antigravity'] as const)test(`claim publishes native configuration metadata before any prompt: ${provider}`,async t=>{
 const {store,projects}=await fixture();const project=projects[0]!;project.provider=provider;
 await store.update(s=>{s.projects[0]!.provider=provider;});
 const id=`acp_${provider}_${Buffer.from('native-empty').toString('base64url')}`;
 const options=[{id:'model',name:'Model',category:'model',current:'native-model',values:[{value:'native-model',name:'Native model'}]}];
 let server!:FakeAppServer;
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:callbacks=>{
  server=new FakeAppServer('native-options',callbacks);
  server.listThreadsHook=async()=>[{nativeThreadId:id,cwd:project.root,title:'Empty',executionState:'idle',historyMode:'legacy'}];
  const resume=server.resumeThread.bind(server);
  server.resumeThread=async(native,root)=>({...await resume(native,root),rawSummary:{provider,[provider+'Options']:options}});
  return Object.assign(server,{getAgentRuntimes:()=>({[provider]:{installed:true,state:'ready',capabilities:{resume:true,history:true}}})});
 }});
 t.after(async()=>{await runtime.shutdown();store.close();});captureCallbacks(runtime);runtime.setTransportGeneration(1);await runtime.initialize();
 const claim=claimCommand(project,id,'native-options-session',server.appServerEpoch);await runtime.handleCommand(claim,1);
 assert.equal(store.snapshot().commandJournal[claim.commandId]?.state,'applied');
 const event=store.snapshot().outbox.find(e=>e.type==='thread.claimed');
 assert.ok(event);assert.deepEqual((event.payload.effectivePolicy as Record<string,unknown>)[provider+'Options'],options);
 assert.equal(server.createThreadCount,0,'taking control must retain the original session');
 assert.equal(store.snapshot().managedThreads[id]?.activeTurnId,undefined,'configuration must not require a model task');
});

test("project-only native discovery registers Antigravity projects without synthetic sessions",async()=>{
 const {directory,store}=await fixture();const cwd=join(directory,'empty-agy-project');await mkdir(cwd);
 let server!:FakeAppServer;
 const runtime=new AgentRuntime({store,identity,pairing,support,appServerFactory:callbacks=>{
   server=new FakeAppServer('epoch-empty-project',callbacks);
   return Object.assign(server,{listProjectDirectories:async()=>[{provider:'antigravity' as const,cwd}]});
 }});
 captureCallbacks(runtime);
 try{
   await runtime.initialize();
   const state=store.snapshot(),project=state.projects.find(p=>p.provider==='antigravity'&&p.root===cwd);
   assert.ok(project);
   assert.equal(Object.values(state.discoveredThreads).filter(t=>t.projectId===project.id).length,0);
   const hello=runtime.helloPayload() as {projects:Array<{externalId:string}>};
   assert.ok(hello.projects.some(p=>p.externalId===project.id));
   assert.equal(server.createThreadCount,0);assert.equal(server.startTurnCount,0);assert.equal(server.readCount,0);
 }finally{await runtime.shutdown();}
});

test("routine turn notifications use durable events without redundant registry resets or full snapshots per delta", async t => {
  const { store, projects } = await fixture();
  let server!: FakeAppServer;
  const runtime = new AgentRuntime({ store, identity, pairing, support,
    appServerFactory: callbacks => (server = new FakeAppServer("epoch-performance", callbacks)) });
  runtime.setTransportGeneration(1);
  const signals: Record<string, unknown>[] = [];
  let registrations = 0;
  runtime.setCallbacks({ onOutboxChanged: () => undefined, onCommandAck: () => undefined,
    onRegistryChanged: () => { registrations++; }, onVolatile: event => signals.push(event) });
  await runtime.initialize();
  t.after(() => runtime.shutdown());
  const epoch = server.appServerEpoch;
  const nativeTurnId = "turn-perf";
  server.startTurnHook = async thread => {
    const before = registrations;
    await server.callbacks.onEvent({ type: "turn.started", nativeThreadId: thread.nativeThreadId, nativeTurnId, payload: {} }, epoch);
    assert.equal(registrations, before);
    return { nativeTurnId, status: "inProgress" };
  };
  await runtime.handleCommand(command(projects[0]!, "attempt", "command", "session", epoch), 1);
  const thread = Object.values(store.snapshot().managedThreads)[0]!;
  assert.equal(thread.activeTurnId, nativeTurnId);
  const nativeThreadId = thread.nativeThreadId;
  const updates = registrations;
  const snapshots = t.mock.method(store, "snapshot");
  for (let i = 0; i < 40; i++) server.callbacks.onVolatile({
    type: "agent_message.delta", nativeThreadId, nativeTurnId, payload: { delta: "a" },
  }, epoch);
  assert.equal(signals.length, 40);
  assert.equal(snapshots.mock.callCount(), 0);
  const hello = runtime.helloPayload();
  assert.equal(hello.capacity, "busy");
  assert.equal(snapshots.mock.callCount(), 1);
  assert.equal(runtime.heartbeatPayload().activeTurns, 1);
  assert.equal(snapshots.mock.callCount(), 2);
  await server.callbacks.onEvent({ type: "turn.started", nativeThreadId, nativeTurnId, payload: {} }, epoch);
  await server.callbacks.onEvent({ type: "turn.completed", nativeThreadId, nativeTurnId, payload: { turn: { status: "completed" } } }, epoch);
  assert.equal(registrations, updates);
  assert.equal(store.managedThread(nativeThreadId)?.activeTurnId, undefined);
  assert.ok(store.snapshot().outbox.some(e => e.type === "turn.completed" && e.nativeTurnId === nativeTurnId));
  await server.callbacks.onEvent({ type: "turn.started", nativeThreadId, nativeTurnId: "external", payload: {} }, epoch);
  assert.equal(registrations, updates + 1);
});

test("repeated hello bindings skip unchanged writes, never rewind epochs and validate before applying", async t => {
  const { store, projects } = await fixture();
  const runtime = new AgentRuntime({ store, identity, pairing, support });
  t.after(() => store.close());
  await store.setManagedThread({ nativeThreadId: "native", projectId: projects[0]!.id, logicalSessionId: "logical",
    executionSegmentId: "segment", appServerEpoch: "epoch", policyVersion: "remote-restricted-v1",
    policyVerified: true, contentEpoch: 1, createdAt: new Date().toISOString() });
  const policies = new Map(Array.from({ length: 40 }, (_, i) => ["project-"+i, { syncContent: true, retentionDays: 7 }] as const));
  const epochs = new Map<string, number>(Array.from({ length: 180 }, (_, i) => ["session-"+i, 1]));
  epochs.set("logical", 3);
  const writes = t.mock.method(store, "update");
  const snapshots = t.mock.method(store, "snapshot");
  await runtime.applyContentBindings(policies, epochs);
  await runtime.applyContentBindings(policies, epochs);
  epochs.set("logical", 2);
  await runtime.applyContentBindings(policies, epochs);
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(snapshots.mock.callCount(), 0);
  assert.equal(store.managedThread("native")?.contentEpoch, 3);
  assert.equal(store.snapshot().nativeThreadBindings.native?.contentEpoch, 3);
  epochs.set("logical", 4);
  await assert.rejects(runtime.applyContentBindings(new Map([["bad", { syncContent: true, retentionDays: 2 }]]), epochs), /retentionDays/);
  assert.equal(store.managedThread("native")?.contentEpoch, 3);
});
