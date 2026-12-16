import {windowsProcessStartToken} from './windows-process-identity.js';
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { chmod, mkdir, open, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { promisify } from "node:util";
import { threadProvider } from "./provider-identity.js";
import type { ProviderId } from "./provider-catalog.js";
import { MAX_PROJECTS, STATE_SCHEMA_VERSION } from "./constants.js";
import { AgentError } from "./errors.js";
import { syncDirectory } from "./durable-file.js";
import type {
  AgentState,
  ApprovalRecord,
  DiscoveredThread,
  DurableAgentEvent,
  FleetCommand,
  InboxEntry,
  InboxState,
  ManagedThread,
  NativeThreadBinding,
  MaintenanceOperation,
  PairingCredential,
  ProjectCommandReservation,
  ProjectDiscoveryStatus,
  ProjectRecord,
} from "./types.js";
import { canonicalJson, identifier, isRecord, nowIso, sha256 } from "./util.js";

const execFileAsync = promisify(execFile);

/** A claim never sends a task. Old agents also fenced history paging timeouts
 * after binding the thread; both cases still require proven writer release. */
function recoverableClaimTimeout(journal: AgentState["commandJournal"][string] | undefined): boolean {
  return journal?.state === "unknown" && journal.commandType === "thread.claim" &&
    journal.error?.code === "APP_SERVER_TIMEOUT" &&
    ["thread/resume did not respond in time", "thread/items/list did not respond in time"].includes(journal.error.message);
}

function emptyState(): AgentState {
  return {
    nativeDeletionTombstones: {},
    schemaVersion: STATE_SCHEMA_VERSION,
    projects: [],
    lastTransportGeneration: 0,
    producerStreams: {},
    inbox: {},
    commandJournal: {},
    projectReservations: {},
    outbox: [],
    approvals: {},
    managedThreads: {},
    discoveredThreads: {},
    projectDiscovery: {},
    projectContentPolicies: {},
    nativeThreadBindings: {},
    maintenanceOperations: {},
  };
}

/** Directories whose working files are changed by a durable worktree operation. */
function worktreeWriteRoots(state: AgentState, operation: MaintenanceOperation): string[] {
  const project = state.projects.find(p => p.id === operation.recoveryTarget?.projectExternalId);
  if (!project) return [];
  if (operation.operationType === "worktree.merge") return [project.root, project.worktree?.sourceRoot ?? project.root];
  if (operation.operationType === "worktree.remove") return [project.root];
  if (operation.operationType === "worktree.create" && operation.recoveryTarget?.setup === true && typeof operation.recoveryTarget.adoptPath === "string") return [operation.recoveryTarget.adoptPath];
  return [];
}

function externalProjectActivity(
  state: AgentState,
  projectId: string,
  appServerEpoch: string,
): DiscoveredThread | undefined {
  const discovery = state.projectDiscovery[projectId];
  if (
    !discovery ||
    discovery.projectId !== projectId ||
    discovery.appServerEpoch !== appServerEpoch ||
    discovery.state !== "healthy"
  ) {
    throw new AgentError(
      "PROJECT_DISCOVERY_UNAVAILABLE",
      "the current App Server epoch has not completed a successful thread discovery for this project",
    );
  }
  return Object.values(state.discoveredThreads).find(
    (thread) =>
      thread.projectId === projectId &&
      thread.availability === "available" &&
      (thread.executionState === "running" || thread.executionState === "unknown"),
  );
}

function validateState(value: unknown): AgentState {
  if (typeof value !== "object" || value === null) throw new AgentError("STATE_CORRUPT", "state is not an object");
  const candidate = value as Omit<Partial<AgentState>, "schemaVersion"> & { schemaVersion?: number };
  if (candidate.schemaVersion !== 1 && candidate.schemaVersion !== STATE_SCHEMA_VERSION) {
    throw new AgentError("STATE_VERSION_UNSUPPORTED", `unsupported state schema ${String(candidate.schemaVersion)}`);
  }
  if (
    !Array.isArray(candidate.projects) ||
    typeof candidate.producerStreams !== "object" ||
    candidate.producerStreams === null ||
    typeof candidate.inbox !== "object" ||
    candidate.inbox === null ||
    !Array.isArray(candidate.outbox) ||
    typeof candidate.approvals !== "object" ||
    candidate.approvals === null ||
    typeof candidate.managedThreads !== "object" ||
    candidate.managedThreads === null
  ) {
    throw new AgentError("STATE_CORRUPT", "state is missing a required collection");
  }
  if (candidate.releasedCursorWorkers !== undefined && (!Array.isArray(candidate.releasedCursorWorkers) || candidate.releasedCursorWorkers.some(record => !isRecord(record) || !Number.isSafeInteger(record.pid) || Number(record.pid) <= 0 || typeof record.token !== "string" || !record.token || typeof record.args !== "string"))) throw new AgentError("STATE_CORRUPT", "Invalid Cursor worker identity records");
  if (candidate.extraSkillRoots !== undefined && (!Array.isArray(candidate.extraSkillRoots) || candidate.extraSkillRoots.length > 16 || candidate.extraSkillRoots.some(p => typeof p !== "string" || !p || p.length > 1024 || p.includes("\0")))) throw new AgentError("STATE_CORRUPT", "Invalid additional skill directories");
  if (candidate.discoveredThreads === undefined) candidate.discoveredThreads = {};
  if (candidate.projectDiscovery === undefined) candidate.projectDiscovery = {};
  if (candidate.projectContentPolicies === undefined) candidate.projectContentPolicies = {};
  if (candidate.nativeThreadBindings === undefined) candidate.nativeThreadBindings = {};
  if (candidate.maintenanceOperations === undefined) candidate.maintenanceOperations = {};
  if (typeof candidate.nativeThreadBindings !== "object" || candidate.nativeThreadBindings === null) {
    throw new AgentError("STATE_CORRUPT", "state nativeThreadBindings is invalid");
  }
  if (typeof candidate.discoveredThreads !== "object" || candidate.discoveredThreads === null) {
    throw new AgentError("STATE_CORRUPT", "state discoveredThreads is invalid");
  }
  if (typeof candidate.projectDiscovery !== "object" || candidate.projectDiscovery === null) {
    throw new AgentError("STATE_CORRUPT", "state projectDiscovery is invalid");
  }
  if (typeof candidate.projectContentPolicies !== "object" || candidate.projectContentPolicies === null) {
    throw new AgentError("STATE_CORRUPT", "state projectContentPolicies is invalid");
  }
  for (const [projectId, rawStatus] of Object.entries(candidate.projectDiscovery)) {
    const status = rawStatus as Partial<ProjectDiscoveryStatus> | null;
    if (
      typeof status !== "object" ||
      status === null ||
      status.projectId !== projectId ||
      typeof status.appServerEpoch !== "string" ||
      (status.state !== "healthy" && status.state !== "unavailable") ||
      typeof status.lastAttemptAt !== "string" ||
      (status.lastSuccessfulAt !== undefined && typeof status.lastSuccessfulAt !== "string")
    ) {
      throw new AgentError("STATE_CORRUPT", `state projectDiscovery entry ${projectId} is invalid`);
    }
  }
  if (!Number.isSafeInteger(candidate.lastTransportGeneration) || Number(candidate.lastTransportGeneration) < 0) {
    candidate.lastTransportGeneration = 0;
  }
  if (candidate.nativeDeletionTombstones === undefined) candidate.nativeDeletionTombstones = {};
  if (!isRecord(candidate.nativeDeletionTombstones) || Object.entries(candidate.nativeDeletionTombstones).some(([id, timestamp]) => !id || typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)))) throw new AgentError("STATE_CORRUPT", "state native deletion tombstones are invalid");
  if (candidate.commandJournal === undefined) candidate.commandJournal = {};
  if (candidate.projectReservations === undefined) candidate.projectReservations = {};
  if (
    typeof candidate.commandJournal !== "object" || candidate.commandJournal === null ||
    typeof candidate.projectReservations !== "object" || candidate.projectReservations === null
  ) {
    throw new AgentError("STATE_CORRUPT", "state command journal or project reservations are invalid");
  }
  if (candidate.schemaVersion === 1) {
    for (const entry of Object.values(candidate.inbox)) {
      const legacy = entry as InboxEntry & { payloadHash?: string };
      if (typeof legacy.envelopeHash !== "string") {
        legacy.envelopeHash = `legacy:${legacy.payloadHash ?? "unknown"}`;
      }
    }
    candidate.schemaVersion = STATE_SCHEMA_VERSION;
  }
  for (const thread of Object.values(candidate.managedThreads)) {
    if (!thread.logicalSessionId || !thread.executionSegmentId) continue;
    candidate.nativeThreadBindings[thread.nativeThreadId] ??= {
      nativeThreadId: thread.nativeThreadId,
      codexProfileId: thread.codexProfileId ?? "default",
      projectId: thread.projectId,
      logicalSessionId: thread.logicalSessionId,
      executionSegmentId: thread.executionSegmentId,
      managementRevision: thread.managementRevision ?? 1,
      managed: true,
      contentEpoch: thread.contentEpoch ?? 1,
      ...(thread.sessionCwd === undefined ? {} : { sessionCwd: thread.sessionCwd }),
    };
  }
  return candidate as AgentState;
}

interface StateRow {
  schema_version: number;
  state_json: string;
  updated_at: string;
  revision: number | bigint;
}

interface RuntimeOwnerRow {
  owner_token: string;
  pid: number;
  process_start_token: string;
  acquired_at: string;
}

export interface RuntimeOwnershipLease {
  ownerToken: string;
  pid: number;
  processStartToken: string;
  acquiredAt: string;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && "then" in value && typeof value.then === "function";
}

function sameRuntimeOwner(left: RuntimeOwnerRow | undefined, right: RuntimeOwnerRow | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.owner_token === right.owner_token &&
    left.pid === right.pid &&
    left.process_start_token === right.process_start_token &&
    left.acquired_at === right.acquired_at
  );
}

/** Linux /proc field 22 identifies a process incarnation and defeats PID reuse. */
export async function linuxProcessStartToken(pid: number): Promise<string | undefined> {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    const statLine = await readFile(`/proc/${pid}/stat`, "utf8");
    const commandEnd = statLine.lastIndexOf(")");
    if (commandEnd < 0) return undefined;
    const fieldsAfterCommand = statLine.slice(commandEnd + 1).trim().split(/\s+/u);
    // fieldsAfterCommand[0] is field 3 (state), so field 22 is index 19.
    const token = fieldsAfterCommand[19];
    return token && /^\d+$/u.test(token) ? token : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Stable-enough process incarnation token for the three P0b host families. */
export async function platformProcessStartToken(pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (process.platform === "linux") return linuxProcessStartToken(pid);
  try {
    if (process.platform === "darwin") {
      const { stdout } = await execFileAsync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
        timeout: 5_000,
        maxBuffer: 16_384,
        encoding: "utf8",
      });
      const started = stdout.trim();
      return started ? `darwin:${started}` : undefined;
    }
    if (process.platform === "win32") return windowsProcessStartToken(pid);
  } catch {
    return undefined;
  }
  return undefined;
}

export interface EventInput {
  occurredAt?: string;
  machineId: string;
  producerEpoch: string;
  appServerEpoch?: string;
  type: string;
  payload: Record<string, unknown>;
  logicalSessionId?: string;
  executionSegmentId?: string;
  projectId?: string;
  nativeThreadId?: string;
  nativeTurnId?: string;
  nativeItemId?: string;
  contentEpoch?: number;
}

function syncThreadBinding(state: AgentState, thread: ManagedThread): void {
  const binding = state.nativeThreadBindings[thread.nativeThreadId];
  if (!binding) return;
  binding.contentEpoch = thread.contentEpoch;
  binding.projectId = thread.projectId;
  if (thread.sessionCwd !== undefined) binding.sessionCwd = thread.sessionCwd;
}

function appendEventToState(state: AgentState, input: EventInput): DurableAgentEvent {
  const stream = state.producerStreams[input.producerEpoch];
  if (!stream) throw new AgentError("PRODUCER_EPOCH_UNKNOWN", "producer epoch has not been initialized");
  const contentEpoch = input.contentEpoch ?? 1;
  if (!Number.isSafeInteger(contentEpoch) || contentEpoch < 1) {
    throw new AgentError("CONTENT_EPOCH_INVALID", "event content epoch must be a positive integer");
  }
  const syncContent = ["thread.released", "thread.claimed"].includes(input.type) ||
    input.projectId === undefined || state.projectContentPolicies[input.projectId]?.syncContent !== false;
  const payload = syncContent ? structuredClone(input.payload) : { suppressed: true };
  const event: DurableAgentEvent = {
    ...input,
    eventId: identifier("evt"),
    sourceKind: "agent",
    hostSeq: stream.lastProducedSeq + 1,
    schemaVersion: "1.0",
    contentEpoch,
    occurredAt: input.occurredAt ?? nowIso(),
    payload,
    payloadHash: sha256(canonicalJson(payload)),
    ...(syncContent ? {} : { payloadState: "suppressed" as const }),
  };
  stream.lastProducedSeq = event.hostSeq;
  state.outbox.push(event);
  return structuredClone(event);
}

function bindDiscovery(state: AgentState, thread: Omit<DiscoveredThread, "firstSeenAt" | "lastSeenAt" | "lastReconciledAt">): NativeThreadBinding {
  const existing = state.nativeThreadBindings[thread.nativeThreadId];
  const binding: NativeThreadBinding = {
    nativeThreadId: thread.nativeThreadId,
    codexProfileId: thread.codexProfileId ?? existing?.codexProfileId ?? "default",
    projectId: thread.projectId,
    logicalSessionId: existing?.logicalSessionId ?? thread.externalId,
    executionSegmentId: existing?.executionSegmentId ?? thread.executionSegmentExternalId,
    managementRevision: existing?.managementRevision ?? 1,
    managed: existing?.managed ?? false,
    contentEpoch: existing?.contentEpoch ?? 1,
    ...(thread.sessionCwd === undefined ? {} : { sessionCwd: thread.sessionCwd }),
    title: thread.title,
  };
  state.nativeThreadBindings[thread.nativeThreadId] = binding;
  return binding;
}

export class StateStore {
  readonly dataDir: string;
  readonly statePath: string;
  readonly legacyStatePath: string;
  readonly legacyBackupPath: string;
  readonly privateKeyPath: string;
  private state: AgentState = emptyState();
  private database: DatabaseSync | undefined;
  /** Revision of the exact row this process last committed or loaded. */
  private committedStamp: string | undefined;
  private revisionQuery: StatementSync | undefined;
  private receiptInsert: StatementSync | undefined;
  private outboxIds: Set<string> | undefined;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.statePath = join(dataDir, "state.sqlite");
    this.legacyStatePath = join(dataDir, "state.json");
    this.legacyBackupPath = join(dataDir, "state.json.imported.bak");
    this.privateKeyPath = join(dataDir, "machine-ed25519.pem");
  }

  async initialize(): Promise<void> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    await chmod(this.dataDir, 0o700);
    if (this.database?.isOpen) {
      this.state = this.readCurrentState();
      return;
    }

    const databaseFile = await open(this.statePath, "a", 0o600);
    await databaseFile.close();
    await chmod(this.statePath, 0o600);

    const database = new DatabaseSync(this.statePath, { allowExtension: false });
    this.database = database;
    try {
      database.exec("PRAGMA foreign_keys = ON");
      database.exec("PRAGMA busy_timeout = 5000");
      database.exec("PRAGMA journal_mode = WAL");
      database.exec("PRAGMA synchronous = FULL");
      const foreignKeys = database.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
      const busyTimeout = database.prepare("PRAGMA busy_timeout").get() as { timeout: number };
      const journalMode = database.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
      const synchronous = database.prepare("PRAGMA synchronous").get() as { synchronous: number };
      if (
        foreignKeys.foreign_keys !== 1 ||
        busyTimeout.timeout !== 5_000 ||
        journalMode.journal_mode.toLowerCase() !== "wal" ||
        synchronous.synchronous !== 2
      ) {
        throw new AgentError("SQLITE_CONFIGURATION_FAILED", "required durable SQLite pragmas could not be enabled");
      }
      database.exec(`
        CREATE TABLE IF NOT EXISTS agent_state (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          schema_version INTEGER NOT NULL,
          state_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 0
        ) STRICT;
        CREATE TABLE IF NOT EXISTS history_item_receipts (
          native_thread_id TEXT NOT NULL, content_epoch INTEGER NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
          PRIMARY KEY(native_thread_id, content_epoch, turn_id, item_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS runtime_owner (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          owner_token TEXT NOT NULL UNIQUE,
          pid INTEGER NOT NULL CHECK (pid > 0),
          process_start_token TEXT NOT NULL,
          acquired_at TEXT NOT NULL
        ) STRICT;
      `);

      const existingBeforeImport = database.prepare("SELECT 1 FROM agent_state WHERE singleton = 1").get();
      const legacy = existingBeforeImport ? undefined : await this.readLegacyState();
      database.exec("BEGIN IMMEDIATE");
      try {
        this.ensureStateRevisionColumn();
        const row = this.readStateRow();
        if (!row) {
          const initial = legacy?.state ?? emptyState();
          database.prepare(
            "INSERT INTO agent_state (singleton, schema_version, state_json, updated_at) VALUES (1, ?, ?, ?)",
          ).run(STATE_SCHEMA_VERSION, JSON.stringify(initial), nowIso());
        }
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
      this.state = this.readCurrentState();
      await chmod(this.statePath, 0o600);
      if (legacy?.sourcePath === this.legacyStatePath || existingBeforeImport) await this.preserveLegacyBackupIfPresent();
    } catch (error) {
      database.close();
      this.database = undefined;
      throw error;
    }
  }

  snapshot(): AgentState {
    if (this.database?.isTransaction) return structuredClone(this.parseStateRow(this.requireStateRow()));
    this.ensureFresh();
    return structuredClone(this.state);
  }

  pairingCredential(): AgentState["pairing"] {
    this.ensureFresh();
    return structuredClone(this.state.pairing);
  }

  streamsAcknowledged(watermarks: readonly {producerEpoch: string; throughHostSeq: number}[]): boolean {
    this.ensureFresh();
    return watermarks.every(({producerEpoch, throughHostSeq}) => {
      const stream = this.state.producerStreams[producerEpoch];
      return stream !== undefined && stream.lastAckedSeq >= throughHostSeq;
    });
  }

  discoveryTargets() {
    this.ensureFresh();
    const managed = Object.values(this.state.managedThreads);
    return {
      metadataRevisions: Object.fromEntries(managed.map(thread => [thread.nativeThreadId, thread.metadataRevision ?? 0])),
      background: structuredClone(managed.filter(thread => thread.backgroundCommands?.length)),
    };
  }

  projectRecords(): ProjectRecord[] {
    this.ensureFresh();
    return structuredClone(this.state.projects);
  }

  previousSessionCwd(threadId: string): string | undefined {
    this.ensureFresh();
    return (this.state.managedThreads[threadId] ?? this.state.discoveredThreads[threadId])?.sessionCwd;
  }

  discoveryUsage(threadId: string, projectId: string) {
    this.ensureFresh();
    if (this.state.projectContentPolicies[projectId]?.syncContent === false) return { syncContent: false } as const;
    const prior = this.state.managedThreads[threadId]?.nativeUsage ?? this.state.discoveredThreads[threadId]?.nativeUsage;
    return { syncContent: true, prior: structuredClone(prior) } as const;
  }

  /** Only clone the selected rotating window, never unrelated outbox bodies. */
  historyWindow(offset: number) {
    this.ensureFresh();
    const managed = Object.values(this.state.managedThreads);
    const eligible = managed.filter(thread => {
      const canSync = thread.historySyncInitialized === true ||
        (thread.historyMode === "paginated" && threadProvider(thread.nativeThreadId) === "codex");
      return canSync && !thread.realtimeSessionId && thread.activeTurnId === undefined && !this.state.projectReservations[thread.projectId];
    }).sort((a,b) => a.nativeThreadId.localeCompare(b.nativeThreadId));
    const start = offset % Math.max(eligible.length, 1);
    const threads = Array.from({length: Math.min(25, eligible.length)}, (_, i) => eligible[(start+i) % eligible.length]!);
    return { discoveredCount: Object.keys(this.state.discoveredThreads).length + managed.length,
      total: eligible.length, start, threads: structuredClone(threads) };
  }

  idleHistoryThread(threadId: string): ManagedThread | undefined {
    this.ensureFresh();
    const thread = this.state.managedThreads[threadId];
    if (!thread || thread.activeTurnId || thread.realtimeSessionId || this.state.projectReservations[thread.projectId]) return undefined;
    return structuredClone(thread);
  }

  // Bound pending body data while the relay drains it to the control plane.
  historyPageTarget(threadId: string): ManagedThread | undefined {
    this.ensureFresh();
    if (this.state.outbox.length >= 1000) return undefined;
    return structuredClone(this.state.managedThreads[threadId]);
  }

  /** One managed thread, without cloning the outbox or the rest of the snapshot. */
  managedThread(threadId: string): ManagedThread | undefined {
    this.ensureFresh();
    const thread = this.state.managedThreads[threadId];
    return thread ? structuredClone(thread) : undefined;
  }

  /** Deltas need only immutable scalar bindings, never the potentially large history digests. */
  volatileBinding(threadId: string) {
    this.ensureFresh();
    const thread = this.state.managedThreads[threadId];
    if (!thread) return undefined;
    const { appServerEpoch, realtimeSessionId, logicalSessionId, executionSegmentId, projectId } = thread;
    return { appServerEpoch, realtimeSessionId, logicalSessionId, executionSegmentId, projectId };
  }

  projectDirectoryKey(projectId: string): string | undefined {
    this.ensureFresh();
    const project = this.state.projects.find(candidate => candidate.id === projectId);
    return project && JSON.stringify([project.device, project.inode]);
  }

  syncsProjectContent(projectId: string): boolean {
    this.ensureFresh();
    return this.state.projectContentPolicies[projectId]?.syncContent !== false;
  }

  /** Persisted events waiting for acknowledgement, in host sequence order. */
  pendingOutbox(): DurableAgentEvent[] {
    this.ensureFresh();
    return this.state.outbox.slice();
  }

  outboxHas(eventId: string): boolean {
    this.ensureFresh();
    // A mutator may still change the draft. Never build a reusable index on it.
    if (this.database?.isTransaction) return this.state.outbox.some(event => event.eventId === eventId);
    this.outboxIds ??= new Set(this.state.outbox.map(event => event.eventId));
    return this.outboxIds.has(eventId);
  }

  externalProjectActivity(projectId: string, appServerEpoch: string): DiscoveredThread | undefined {
    this.ensureFresh();
    const activity = externalProjectActivity(this.state, projectId, appServerEpoch);
    return activity ? structuredClone(activity) : undefined;
  }

  update<T>(mutator: (draft: AgentState) => T | Promise<T>): Promise<T> {
    const database = this.requireDatabase();
    try {
      database.exec("BEGIN IMMEDIATE");
      let mutated = false;
      try {
        // Another connection increments revision. updated_at and the JSON byte
        // length can stay the same for a same-sized write in the same millisecond,
        // so those are not a safe stamp. Skip the full parse only when revision matches.
        if (this.readStamp() !== this.committedStamp) this.state = this.readCurrentState();
        this.outboxIds = undefined;
        mutated = true;
        const value = mutator(this.state);
        if (isPromiseLike(value)) {
          void Promise.resolve(value).catch(() => undefined);
          throw new AgentError(
            "ASYNC_STATE_MUTATOR_UNSUPPORTED",
            "state update callbacks must be synchronous so the SQLite write transaction cannot span an event-loop turn",
          );
        }
        const validated = validateState(this.state);
        const result = database.prepare(
          "UPDATE agent_state SET schema_version = ?, state_json = ?, updated_at = ?, revision = revision + 1 WHERE singleton = 1 RETURNING revision",
        ).get(STATE_SCHEMA_VERSION, JSON.stringify(validated), nowIso()) as { revision: number | bigint } | undefined;
        if (!result) throw new AgentError("STATE_CORRUPT", "SQLite state snapshot is missing");
        database.exec("COMMIT");
        this.state = validated;
        this.committedStamp = String(result.revision);
        return Promise.resolve(value);
      } catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
        if (mutated) {
          try { this.state = this.readCurrentState(); } catch { this.committedStamp = undefined; }
        }
        throw error;
      }
    } catch (error) {
      return Promise.reject(error);
    }
  }

  async acquireRuntimeOwnership(): Promise<RuntimeOwnershipLease> {
    const database = this.requireDatabase();
    const processStartToken = await platformProcessStartToken(process.pid);
    if (!processStartToken) {
      throw new AgentError("PROCESS_IDENTITY_UNAVAILABLE", "cannot read the current process start token");
    }

    for (;;) {
      const observed = this.readRuntimeOwner();
      const observedStart = observed === undefined ? undefined : await platformProcessStartToken(observed.pid);
      const observedIsLive = observed !== undefined && observedStart === observed.process_start_token;
      database.exec("BEGIN IMMEDIATE");
      try {
        const locked = this.readRuntimeOwner();
        if (!sameRuntimeOwner(observed, locked)) {
          database.exec("ROLLBACK");
          continue;
        }
        if (locked && observedIsLive) {
          throw new AgentError(
            "RUNTIME_ALREADY_RUNNING",
            `another agentfleet runtime owns this data directory (pid ${locked.pid})`,
          );
        }
        if (locked) database.prepare("DELETE FROM runtime_owner WHERE singleton = 1").run();
        const lease: RuntimeOwnershipLease = {
          ownerToken: randomUUID(),
          pid: process.pid,
          processStartToken,
          acquiredAt: nowIso(),
        };
        database.prepare(
          "INSERT INTO runtime_owner (singleton, owner_token, pid, process_start_token, acquired_at) VALUES (1, ?, ?, ?, ?)",
        ).run(lease.ownerToken, lease.pid, lease.processStartToken, lease.acquiredAt);
        database.exec("COMMIT");
        return lease;
      } catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
        throw error;
      }
    }
  }

  async releaseRuntimeOwnership(lease: RuntimeOwnershipLease): Promise<boolean> {
    const database = this.requireDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = database.prepare(
        "DELETE FROM runtime_owner WHERE singleton = 1 AND owner_token = ? AND pid = ? AND process_start_token = ?",
      ).run(lease.ownerToken, lease.pid, lease.processStartToken);
      database.exec("COMMIT");
      return Number(result.changes) === 1;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    if (!this.database?.isOpen) return;
    if (this.database.isTransaction) this.database.exec("ROLLBACK");
    this.revisionQuery = undefined;
    this.receiptInsert = undefined;
    this.database.close();
    this.database = undefined;
  }

  private requireDatabase(): DatabaseSync {
    if (!this.database?.isOpen) throw new AgentError("STATE_NOT_INITIALIZED", "state store has not been initialized");
    return this.database;
  }

  private readStateRow(): StateRow | undefined {
    return this.requireDatabase().prepare(
      "SELECT schema_version, state_json, updated_at, revision FROM agent_state WHERE singleton = 1",
    ).get() as StateRow | undefined;
  }

  private requireStateRow(): StateRow {
    const row = this.readStateRow();
    if (!row) throw new AgentError("STATE_CORRUPT", "SQLite state snapshot is missing");
    return row;
  }

  private ensureStateRevisionColumn(): void {
    const columns = this.requireDatabase().prepare("PRAGMA table_info(agent_state)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "revision")) this.requireDatabase().exec("ALTER TABLE agent_state ADD COLUMN revision INTEGER NOT NULL DEFAULT 0");
    // Older helpers do not know about revision. Their writes must invalidate caches too.
    this.requireDatabase().exec(`CREATE TRIGGER IF NOT EXISTS agent_state_revision_guard
      AFTER UPDATE ON agent_state WHEN NEW.revision = OLD.revision BEGIN
      UPDATE agent_state SET revision = OLD.revision + 1 WHERE singleton = NEW.singleton;
      END`);
  }

  /** Monotonic commit counter. It changes on every write, including another connection's. */
  private readStamp(): string | undefined {
    this.revisionQuery ??= this.requireDatabase().prepare("SELECT revision FROM agent_state WHERE singleton = 1");
    const row = this.revisionQuery.get() as { revision: number | bigint } | undefined;
    return row ? String(row.revision) : undefined;
  }

  private ensureFresh(): void {
    if (this.database?.isTransaction) return;
    if (this.readStamp() === this.committedStamp) return;
    this.state = this.readCurrentState();
  }

  private parseStateRow(row: StateRow): AgentState {
    if (row.schema_version !== STATE_SCHEMA_VERSION) {
      throw new AgentError("STATE_VERSION_UNSUPPORTED", `unsupported SQLite state schema ${row.schema_version}`);
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(row.state_json) as unknown;
    } catch {
      throw new AgentError("STATE_CORRUPT", "SQLite state snapshot is not valid JSON");
    }
    const validated = validateState(decoded);
    if (validated.schemaVersion !== row.schema_version) {
      throw new AgentError("STATE_CORRUPT", "SQLite state row and snapshot schema versions disagree");
    }
    return validated;
  }

  private readCurrentState(): AgentState {
    const row = this.requireStateRow();
    const validated = this.parseStateRow(row);
    this.outboxIds = undefined;
    this.committedStamp = String(row.revision);
    return validated;
  }

  private readRuntimeOwner(): RuntimeOwnerRow | undefined {
    return this.requireDatabase().prepare(
      "SELECT owner_token, pid, process_start_token, acquired_at FROM runtime_owner WHERE singleton = 1",
    ).get() as RuntimeOwnerRow | undefined;
  }

  private async readLegacyState(): Promise<{ state: AgentState; sourcePath: string } | undefined> {
    // Once a backup exists it is the immutable import source; a leftover
    // state.json may have been changed after an earlier successful migration.
    for (const sourcePath of [this.legacyBackupPath, this.legacyStatePath]) {
      try {
        const decoded = JSON.parse(await readFile(sourcePath, "utf8")) as unknown;
        await chmod(sourcePath, 0o600);
        return { state: validateState(decoded), sourcePath };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
    }
    return undefined;
  }

  private async preserveLegacyBackupIfPresent(): Promise<void> {
    try {
      const existing = await open(this.legacyBackupPath, "r");
      await existing.close();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw error;
      let contents: Buffer;
      try {
        contents = await readFile(this.legacyStatePath);
      } catch (readError) {
        if ((readError as NodeJS.ErrnoException).code === "ENOENT") return;
        throw readError;
      }
      const temporaryPath = `${this.legacyBackupPath}.tmp-${process.pid}-${randomUUID()}`;
      const temporary = await open(temporaryPath, "wx", 0o600);
      try {
        await temporary.writeFile(contents);
        await temporary.sync();
      } finally {
        await temporary.close();
      }
      await chmod(temporaryPath, 0o600);
      await rename(temporaryPath, this.legacyBackupPath);
      await syncDirectory(this.dataDir);
    }
    await chmod(this.legacyBackupPath, 0o600);
    try {
      await chmod(this.legacyStatePath, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async setIdentity(identity: NonNullable<AgentState["identity"]>): Promise<void> {
    await this.update((state) => {
      state.identity = identity;
    });
  }

  async setPairing(pairing: PairingCredential): Promise<void> {
    await this.update((state) => {
      state.pairing = pairing;
    });
  }

  async saveReleasedCursorWorkers(records: NonNullable<AgentState["releasedCursorWorkers"]>): Promise<void> {
    await this.update(state => { state.releasedCursorWorkers = structuredClone(records); });
  }

  async recordMaintenance(operation: MaintenanceOperation): Promise<void> {
    await this.update((state) => {
      const previous = state.maintenanceOperations[operation.operationId];
      if (previous && previous.operationType !== operation.operationType) throw new AgentError("MAINTENANCE_CONFLICT", "operation id was already used for a different action");
      if (!previous && operation.state === "running" && operation.operationType.startsWith("worktree.") && state.maintenanceDrain) {
        throw new AgentError("MAINTENANCE_BUSY", "主机正在维护，请结束后重试工作树操作");
      }
      if (!previous && operation.state === "running" && operation.operationType.startsWith("worktree.")) {
        const project = state.projects.find(p => p.id === operation.recoveryTarget?.projectExternalId);
        const repository = project?.worktree?.sourceRoot ?? project?.root;
        // Serialize git administrative mutations for a repository, while other repositories keep working.
        if (repository && Object.values(state.maintenanceOperations).some(other => {
          if (other.state !== "running" || !other.operationType.startsWith("worktree.")) return false;
          const target = state.projects.find(p => p.id === other.recoveryTarget?.projectExternalId);
          return (target?.worktree?.sourceRoot ?? target?.root) === repository;
        })) throw new AgentError("WORKTREE_BUSY", "该仓库已有工作树操作，请稍后重试");
        const roots = new Set(worktreeWriteRoots(state, operation));
        const affected = new Set(state.projects.filter(p => roots.has(p.root)).map(p => p.id));
        if (Object.values(state.projectReservations).some(r => affected.has(r.projectId)) ||
          Object.values(state.managedThreads).some(t => (roots.has(t.sessionCwd ?? "") || affected.has(t.projectId)) && (t.activeTurnId !== undefined || t.realtimeSessionId !== undefined)) ||
          Object.values(state.discoveredThreads).some(t => (roots.has(t.sessionCwd ?? "") || affected.has(t.projectId)) && t.availability === "available" && ["running", "unknown"].includes(t.executionState))) {
          throw new AgentError("WORKTREE_BUSY", "相关目录仍有任务或待核验操作，请结束后重试");
        }
      }
      state.maintenanceOperations[operation.operationId] = structuredClone(operation);
      const terminal = Object.values(state.maintenanceOperations).filter((item) => item.state !== "running").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      for (const old of terminal.slice(200)) if (old.operationType !== "images.clean" && old.operationType !== "versions.clean" && !old.operationType.startsWith("worktree.")) delete state.maintenanceOperations[old.operationId];
    });
  }

  async setMaintenanceDrain(operationId: string | undefined): Promise<void> {
    await this.update((state) => {
      if (operationId === undefined) delete state.maintenanceDrain;
      else if (state.maintenanceDrain && state.maintenanceDrain.operationId !== operationId) throw new AgentError("MAINTENANCE_BUSY", "another maintenance operation is draining the agent");
      else state.maintenanceDrain = { operationId, startedAt: nowIso() };
    });
  }

  /** Serialize admission with command claims; waiting for an update never drains work. */
  async tryBeginUpdate(operationId: string): Promise<boolean> {
    return this.update(state => {
      if (state.maintenanceDrain || !this.canSafelyRestart()) return false;
      state.maintenanceDrain = { operationId, startedAt: nowIso() };
      return true;
    });
  }

  async finishUpdateAdmission(operationId: string): Promise<void> {
    await this.update(state => {
      if (state.maintenanceDrain?.operationId === operationId) delete state.maintenanceDrain;
    });
  }

  async setPanelVoiceRuntime(value: {voiceId:string;pid?:number} | undefined) { await this.update(state=>{if(value)state.panelVoiceRuntime=value;else delete state.panelVoiceRuntime;}); }

  private auxiliaryActivities = new Set<string>();
  setAuxiliaryActivity(id: string, active: boolean) { if (active) this.auxiliaryActivities.add(id); else this.auxiliaryActivities.delete(id); }

  canSafelyRestart(recoverableClaims: readonly string[] = []): boolean {
    const state = this.snapshot();
    const ignored = new Set(recoverableClaims.filter(id => recoverableClaimTimeout(state.commandJournal[id])));
    return this.auxiliaryActivities.size === 0 && !state.panelVoiceRuntime && !Object.values(state.maintenanceOperations).some(operation => operation.state === "running" && ["images.preview", "images.clean", "versions.clean", "worktree.create", "worktree.merge", "worktree.remove"].includes(operation.operationType)) &&
      !Object.values(state.managedThreads).some((thread) =>
        thread.activeTurnId !== undefined ||
        thread.realtimeSessionId !== undefined ||
        (!thread.archived && Boolean(thread.backgroundCommands?.some(entry =>
          entry.logicalSessionId === thread.logicalSessionId &&
          entry.executionSegmentId === thread.executionSegmentId &&
          entry.contentEpoch === thread.contentEpoch,
        )))) &&
      !Object.values(state.approvals).some((approval) => approval.state === "pending" || approval.state === "delivery_unknown") &&
      !Object.values(state.commandJournal).some((command) => ["claimed", "invoking", "responded", "unknown"].includes(command.state) && !ignored.has(command.commandId) && !state.recoveryDisposals?.[command.commandId]) &&
      Object.values(state.projectReservations).every(reservation => ignored.has(reservation.commandId));
  }

  /** Caller must first prove every native writer idle and released under maintenance drain. */
  async settleReleasedClaimTimeouts(commandIds: readonly string[]): Promise<number> {
    if (!this.snapshot().maintenanceDrain || !this.canSafelyRestart(commandIds)) return 0;
    return this.update(state => {
      if (!state.maintenanceDrain || !this.canSafelyRestart(commandIds)) return 0;
      let count = 0;
      for (const id of commandIds) {
        const journal = state.commandJournal[id];
        if (!journal || !recoverableClaimTimeout(journal)) continue;
        const error = { code: "THREAD_CLAIM_ABORTED", message: "接管超时；已确认会话执行连接释放。原会话和历史保留，可以重新接管。" };
        journal.state = "applied";
        journal.error = error;
        journal.updatedAt = nowIso();
        for (const entry of Object.values(state.inbox)) {
          if (entry.commandId !== id || entry.envelopeHash !== journal.envelopeHash) continue;
          entry.state = "applied"; entry.error = error; entry.updatedAt = journal.updatedAt;
        }
        for (const [projectId, reservation] of Object.entries(state.projectReservations)) {
          if (reservation.commandId === id && reservation.envelopeHash === journal.envelopeHash) delete state.projectReservations[projectId];
        }
        count++;
      }
      return count;
    });
  }

  /**
   * Repair a turn/start whose synchronous response was lost after Codex had
   * already created and finished the turn.  The project reservation proves
   * exclusive ownership, and the native UUIDv7 timestamp fences the terminal
   * turn to the invocation window.  Ambiguous matches remain frozen.
   */
  async recoverLateTerminalTurn(commandId: string): Promise<boolean> {
    return this.update((state) => {
      const journal = state.commandJournal[commandId];
      if (!journal || journal.commandType !== "turn.start" || journal.state !== "unknown" || !journal.invokingAt) return false;
      const reservation = Object.values(state.projectReservations).find(candidate => candidate.commandId === commandId && candidate.state === "unknown");
      if (!reservation) return false;
      const lower = Date.parse(journal.invokingAt);
      const upper = Date.parse(journal.updatedAt) + 5 * 60_000;
      if (!Number.isFinite(lower) || !Number.isFinite(upper)) return false;
      const candidates = Object.values(state.managedThreads).filter(thread => {
        if (thread.projectId !== reservation.projectId || thread.activeTurnId !== undefined || !thread.lastTurnId || !["completed", "failed", "interrupted"].includes(thread.lastTurnStatus ?? "")) return false;
        const compact = thread.lastTurnId.replaceAll("-", "");
        if (!/^[0-9a-fA-F]{32}$/.test(compact) || compact[12] !== "7") return false;
        const createdAt = Number.parseInt(compact.slice(0, 12), 16);
        return Number.isSafeInteger(createdAt) && createdAt >= lower && createdAt <= upper;
      });
      if (candidates.length !== 1) return false;
      const thread = candidates[0]!;
      const response = { nativeThreadId: thread.nativeThreadId, nativeTurnId: thread.lastTurnId!, status: thread.lastTurnStatus! };
      const timestamp = nowIso();
      journal.state = "applied";
      journal.response = response;
      delete journal.error;
      journal.updatedAt = timestamp;
      for (const entry of Object.values(state.inbox)) {
        if (entry.commandId !== commandId) continue;
        entry.state = "applied";
        entry.response = response;
        delete entry.error;
        entry.updatedAt = timestamp;
      }
      for (const [projectId, item] of Object.entries(state.projectReservations)) {
        if (item.commandId === commandId) delete state.projectReservations[projectId];
      }
      return true;
    });
  }

  /** Older agents fenced metadata-only Claude resume failures as uncertain sends.
   * These exact failures happen before startTurn; retain the negative receipt,
   * never fabricate a native turn or retry the original command.
   */
  async recoverClaudeResumePreflight(commandId: string): Promise<boolean> {
    return this.update(state => {
      const journal = state.commandJournal[commandId];
      if (journal?.state !== "unknown" || !["turn.start", "turn.queue"].includes(journal.commandType) || !journal.invokingAt || journal.response !== undefined ||
          !["CLAUDE_SESSION_MISSING", "THREAD_CWD_MISMATCH"].includes(journal.error?.code ?? "")) return false;
      const reservations = Object.values(state.projectReservations).filter(r => r.commandId === commandId);
      if (reservations.length !== 1) return false;
      const reservation = reservations[0]!;
      if (reservation.state !== "unknown" || reservation.envelopeHash !== journal.envelopeHash || reservation.attemptId !== journal.canonicalAttemptId ||
          state.projects.find(p => p.id === reservation.projectId)?.provider !== "claude") return false;
      const threads = Object.values(state.managedThreads).filter(t => t.projectId === reservation.projectId);
      if (!threads.length || threads.some(t => t.activeTurnId !== undefined || t.realtimeSessionId !== undefined || !t.nativeThreadId.startsWith("claude_"))) return false;
      if (Object.values(state.approvals).some(a => a.projectId === reservation.projectId && ["pending", "delivery_unknown"].includes(a.state))) return false;
      const entries = Object.values(state.inbox).filter(e => e.commandId === commandId);
      const original = state.inbox[journal.canonicalAttemptId];
      if (!original || !entries.length || entries.some(e => e.state !== "unknown" || e.envelopeHash !== journal.envelopeHash || e.response !== undefined || e.error?.code !== journal.error?.code)) return false;
      const timestamp = nowIso();
      journal.state = "applied";
      journal.updatedAt = timestamp;
      for (const entry of entries) { entry.state = "applied"; entry.updatedAt = timestamp; }
      delete state.projectReservations[reservation.projectId];
      return true;
    });
  }

  /** Attach, refresh or retire the worktree metadata of every provider's project at this root. */
  async setProjectWorktree(root: string, worktree: NonNullable<ProjectRecord["worktree"]>): Promise<void> {
    await this.update((state) => {
      for (const project of state.projects) if (project.root === root) project.worktree = { ...worktree };
    });
  }

  async addProject(project: ProjectRecord): Promise<void> {
    await this.update((state) => {
      const sameAlias = state.projects.find(
        (entry) => (entry.source ?? "explicit") === "explicit" && entry.alias === project.alias && (entry.provider ?? "codex") === (project.provider ?? "codex"),
      );
      if (sameAlias && sameAlias.root !== project.root) {
        throw new AgentError("PROJECT_ALIAS_EXISTS", `project alias '${project.alias}' is already in use`);
      }
      const existing = state.projects.find((entry) => entry.root === project.root && (entry.provider ?? "codex") === (project.provider ?? "codex"));
      if (existing) {
        existing.alias = project.alias;
        existing.device = project.device;
        existing.inode = project.inode;
        existing.identityVersion += 1;
        if (project.source !== "bootstrap_fallback") existing.source = project.source ?? "explicit";
        return;
      }
      if (state.projects.length >= MAX_PROJECTS) {
        throw new AgentError("PROJECT_LIMIT_REACHED", `P0a supports at most ${MAX_PROJECTS} authorized projects`);
      }
      state.projects.push(project);
    });
  }

  /** One durable write for all providers sharing this directory. */
  async addProjectProviders(directory: ProjectRecord, providers: readonly ProviderId[]): Promise<ProjectRecord[]> {
    return this.update(state => {
      const siblings = state.projects.filter(project => project.root === directory.root);
      const worktree = siblings.find(project => project.worktree && !project.worktree.removedAt)?.worktree;
      const policies = siblings.flatMap(project => state.projectContentPolicies[project.id] ?? []);
      const registered = providers.map(provider => {
        const existing = siblings.find(project => (project.provider ?? "codex") === provider);
        if (existing) {
          if (existing.device !== directory.device || existing.inode !== directory.inode || existing.worktree?.removedAt) {
            throw new AgentError("PROJECT_IDENTITY_CHANGED", "现有项目的目录已变化，请先核验宿主机路径");
          }
          if ((existing.source ?? "explicit") !== "explicit") {
            const aliasTaken = state.projects.some(project => (project.provider ?? "codex") === provider &&
              (project.source ?? "explicit") === "explicit" && project.id !== existing.id && project.alias === existing.alias);
            if (aliasTaken) throw new AgentError("PROJECT_ALIAS_EXISTS", `项目名称 ${existing.alias} 已被 ${provider} 中的其他目录使用`);
            existing.source = "explicit";
          }
          return existing;
        }
        if (state.projects.some(project => (project.provider ?? "codex") === provider &&
          (project.source ?? "explicit") === "explicit" && project.alias === directory.alias)) {
          throw new AgentError("PROJECT_ALIAS_EXISTS", `项目名称 ${directory.alias} 已被 ${provider} 中的其他目录使用`);
        }
        if (state.projects.length >= MAX_PROJECTS) throw new AgentError("PROJECT_LIMIT_REACHED", "主机已达到项目登记上限");
        const project: ProjectRecord = { ...directory, id: identifier("proj"), provider, sharedRegistration: true, ...(worktree ? { worktree: { ...worktree } } : {}) };
        state.projects.push(project);
        if (policies.length) state.projectContentPolicies[project.id] = {
          syncContent: policies.every(policy => policy.syncContent),
          retentionDays: Math.min(...policies.map(policy => policy.retentionDays)),
        };
        return project;
      });
      return structuredClone(registered);
    });
  }

  async beginProducerEpoch(epoch: string): Promise<void> {
    await this.update((state) => {
      state.activeProducerEpoch = epoch;
      state.producerStreams[epoch] = { lastProducedSeq: 0, lastAckedSeq: 0 };
    });
  }

  async reserveTransportGeneration(): Promise<number> {
    return this.update((state) => {
      state.lastTransportGeneration += 1;
      return state.lastTransportGeneration;
    });
  }

  async appendEvent(input: EventInput): Promise<DurableAgentEvent> {
    return this.update((state) => {
      const event = appendEventToState(state,input);
      if (input.type === "item.completed" && input.nativeThreadId && input.nativeTurnId && input.nativeItemId) this.rememberHistoryItem(input);
      return event;
    });
  }

  /**
   * Persist item events and their history cursor in one transaction.
   * A failed batch rolls back both the outbox and the cursor.
   */
  async appendThreadEvents(threadId: string, inputs: readonly EventInput[], epoch: string, history?: { cursor: string; count: number }): Promise<DurableAgentEvent[]> {
    if (!inputs.length) return [];
    return this.update(state => {
      const thread = state.managedThreads[threadId];
      if (!thread || thread.appServerEpoch !== epoch) throw new AgentError("THREAD_EPOCH_CHANGED", "managed thread changed before the event batch was saved");
      if (!thread.logicalSessionId || !thread.executionSegmentId) throw new AgentError("SESSION_BINDING_UNKNOWN", "managed thread lacks a durable session binding");
      const events: DurableAgentEvent[] = [];
      for (const input of inputs) {
        if (input.nativeThreadId !== threadId || input.logicalSessionId !== thread.logicalSessionId || input.executionSegmentId !== thread.executionSegmentId || input.appServerEpoch !== epoch) {
          throw new AgentError("PRECONDITION_INVALID", "event batch does not match the managed thread");
        }
        if (input.type === "item.completed" && input.nativeItemId && input.nativeTurnId && threadId.startsWith("acp_antigravity_")) {
          const pending = thread.backgroundCommands ?? [];
          const matches = (entry: typeof pending[number]) => entry.itemId === input.nativeItemId && entry.turnId === input.nativeTurnId
            && entry.contentEpoch === input.contentEpoch && entry.logicalSessionId === input.logicalSessionId && entry.executionSegmentId === input.executionSegmentId;
          if (input.payload.backgroundResultPending === true && !pending.some(matches)) {
            thread.backgroundCommands = [...pending, { itemId:input.nativeItemId, turnId:input.nativeTurnId, logicalSessionId:thread.logicalSessionId,
              executionSegmentId:thread.executionSegmentId, contentEpoch:thread.contentEpoch }];
          } else if (input.payload.backgroundResultReceipt === true) {
            if (!pending.some(matches) || thread.contentEpoch !== input.contentEpoch) continue;
            thread.backgroundCommands = pending.filter(entry=>!matches(entry));
          }
        }
        const event = appendEventToState(state, input);
        if (input.type === "item.completed" && input.nativeTurnId && input.nativeItemId) this.rememberHistoryItem(input);
        events.push(event);
      }
      if (history && history.count > 0) {
        thread.historySyncInitialized = true;
        thread.historyCursor = history.cursor;
        delete thread.historyReplyAnchor;
        if (thread.historyMode !== "paginated" && threadProvider(threadId) === "codex") {
          const live = inputs.findLast(input => input.type === "item.completed" && input.nativeItemId === history.cursor);
          const item = live?.payload.item;
          if (live?.nativeTurnId && isRecord(item) && item.type === "agentMessage" && typeof item.text === "string" && item.text && !item.truncated) {
            thread.historyReplyAnchor = { itemId: history.cursor, turnId: live.nativeTurnId, textHash: sha256(item.text) };
          }
        }
        thread.historyItemCount = (thread.historyItemCount ?? 0) + history.count;
        thread.lastHistoryUpdatedAt = Math.floor(Date.now() / 1_000);
        const binding = state.nativeThreadBindings[threadId];
        if (binding) {
          binding.contentEpoch = thread.contentEpoch;
          binding.projectId = thread.projectId;
          if (thread.sessionCwd !== undefined) binding.sessionCwd = thread.sessionCwd;
        }
      }
      return events;
    });
  }

  async setProjectContentPolicy(projectId: string, syncContent: boolean, retentionDays: number): Promise<void> {
    await this.applyContentBindings(new Map([[projectId, { syncContent, retentionDays }]]), new Map());
  }

  /** Apply one hello acknowledgement atomically, before any pending content is drained. */
  async applyContentBindings(
    policies: ReadonlyMap<string, { syncContent: boolean; retentionDays: number }>,
    epochs: ReadonlyMap<string, number>,
  ): Promise<void> {
    const shouldScrub = (event: DurableAgentEvent) =>
      event.projectId !== undefined && policies.get(event.projectId)?.syncContent === false &&
      event.payloadState !== "suppressed" && !["thread.released", "thread.claimed"].includes(event.type);
    const nextEpoch = (thread: ManagedThread) =>
      thread.logicalSessionId === undefined ? undefined : epochs.get(thread.logicalSessionId);
    this.ensureFresh();
    // A periodic hello normally changes nothing. Avoid serializing the entire
    // state even once in that case, including when a peer has already updated it.
    const changed = [...policies].some(([id, policy]) => {
      const prior = this.state.projectContentPolicies[id];
      return prior?.syncContent !== policy.syncContent || prior.retentionDays !== policy.retentionDays;
    });
    if (!changed && !(policies.size && this.state.outbox.some(shouldScrub)) &&
        !(epochs.size && Object.values(this.state.managedThreads).some(t => (nextEpoch(t) ?? 0) > (t.contentEpoch ?? 1)))) return;

    await this.update(state => {
      for (const [id, policy] of policies) state.projectContentPolicies[id] = { ...policy };
      for (const event of state.outbox) {
        if (!shouldScrub(event)) continue;
        event.payload = { suppressed: true };
        event.payloadState = "suppressed";
        event.payloadHash = sha256(canonicalJson({ suppressed: true }));
      }
      // Recheck inside the write transaction. A second connection may have
      // advanced a binding since the initial read.
      for (const thread of Object.values(state.managedThreads)) {
        const epoch = nextEpoch(thread);
        if (epoch !== undefined && epoch > (thread.contentEpoch ?? 1)) {
          thread.contentEpoch = epoch;
          syncThreadBinding(state, thread);
        }
      }
    });
  }

  async acknowledge(epoch: string, throughHostSeq: number): Promise<void> {
    await this.update((state) => {
      const stream = state.producerStreams[epoch];
      if (!stream) throw new AgentError("ACK_EPOCH_UNKNOWN", "ack references an unknown producer epoch");
      if (!Number.isSafeInteger(throughHostSeq) || throughHostSeq < stream.lastAckedSeq || throughHostSeq > stream.lastProducedSeq) {
        throw new AgentError("ACK_RANGE_INVALID", "ack is outside the produced sequence range");
      }
      stream.lastAckedSeq = throughHostSeq;
      state.outbox = state.outbox.filter(
        (event) => event.producerEpoch !== epoch || event.hostSeq > throughHostSeq,
      );
    });
  }

  private rememberHistoryItem(event: Pick<EventInput,"nativeThreadId"|"contentEpoch"|"nativeTurnId"|"nativeItemId">): boolean {
    this.receiptInsert ??= this.requireDatabase().prepare("INSERT OR IGNORE INTO history_item_receipts(native_thread_id,content_epoch,turn_id,item_id) VALUES(?,?,?,?)");
    return Number(this.receiptInsert.run(event.nativeThreadId!,event.contentEpoch ?? 1,event.nativeTurnId!,event.nativeItemId!).changes) === 1;
  }

  async appendHistoryBatch(
    nativeThreadId: string, events: EventInput[], cursor: string, checkpoint?: ManagedThread["historyPage"],
    skipped: {nativeTurnId:string;nativeItemId:string}[] = [], pageSize?: number,
  ): Promise<number> {
    // A native reader may return the same empty terminal page on every scan.
    // Never skip the first baseline or a page with receipts to record.
    if (!events.length && !skipped.length && checkpoint?.complete) {
      this.ensureFresh();
      const current = this.state.managedThreads[nativeThreadId];
      if (current?.historySyncInitialized && current.historyPage?.complete &&
          canonicalJson(current.historyPage) === canonicalJson(checkpoint) &&
          (!cursor || current.historyCursor === cursor) && (!pageSize || current.historyPageSize === pageSize)) return 0;
    }
    return this.update((state) => {
      const thread = state.managedThreads[nativeThreadId];
      if (!thread) throw new AgentError("THREAD_NOT_MANAGED", "History target was released");
      let imported = 0;
      for (const item of skipped) this.rememberHistoryItem({...item,nativeThreadId,contentEpoch:thread.contentEpoch ?? 1});
      for (const event of events) {
        if (event.nativeThreadId !== nativeThreadId || event.executionSegmentId !== thread.executionSegmentId ||
          event.contentEpoch !== (thread.contentEpoch ?? 1)) {
          throw new AgentError("PRECONDITION_INVALID", "History target changed during import");
        }
        if (this.rememberHistoryItem(event)) { appendEventToState(state, event); imported++; }
      }
      if (checkpoint) { thread.historyPage = checkpoint; thread.historySyncInitialized = thread.historySyncInitialized || checkpoint.complete; thread.historyItemCount = (thread.historyItemCount ?? 0) + imported; }
      if (pageSize) thread.historyPageSize = pageSize;
      // Commit the cursor with its events so interruption cannot duplicate a batch.
      if (cursor) thread.historyCursor = cursor;
      return imported;
    });
  }

  async acknowledgeEvents(eventIds: ReadonlySet<string>): Promise<void> {
    await this.update(state => {
      const through = new Map<string, number>();
      for (const event of state.outbox) {
        if (eventIds.has(event.eventId)) through.set(event.producerEpoch, Math.max(through.get(event.producerEpoch) ?? 0, event.hostSeq));
      }
      for (const [epoch, seq] of through) state.producerStreams[epoch]!.lastAckedSeq = seq;
      state.outbox = state.outbox.filter(event => event.hostSeq > (through.get(event.producerEpoch) ?? 0));
    });
  }

  async claimCommand(command: FleetCommand, envelopeHash: string): Promise<{ entry: InboxEntry; isNew: boolean }> {
    return this.update((state) => {
      if(state.recoveryDisposals?.[command.commandId])throw new AgentError("COMMAND_RECOVERY_DISMISSED","该操作的等待状态已由用户解除，原命令不会重发");
      const existing = state.inbox[command.attemptId];
      if (existing) {
        const journal = state.commandJournal[command.commandId];
        if (!journal || existing.envelopeHash.startsWith("legacy:")) {
          throw new AgentError("LEGACY_COMMAND_REPLAY_UNSAFE", "legacy command state cannot prove an immutable replay envelope");
        }
        if (
          existing.envelopeHash !== envelopeHash ||
          journal.envelopeHash !== envelopeHash ||
          existing.commandId !== command.commandId
        ) {
          throw new AgentError("INBOX_CORRUPTION", "attempt id was reused with different immutable content");
        }
        if (!["applied", "rejected", "unknown"].includes(journal.state)) {
          const timestamp = nowIso();
          const failure = {
            code: "COMMAND_OUTCOME_UNCERTAIN",
            message: `command replay encountered persisted non-terminal state '${journal.state}'`,
          };
          journal.state = "unknown";
          journal.error = failure;
          journal.updatedAt = timestamp;
          for (const item of Object.values(state.inbox)) {
            if (item.commandId !== command.commandId) continue;
            item.state = "unknown";
            item.error = failure;
            item.updatedAt = timestamp;
          }
          const reservation = Object.values(state.projectReservations).find(
            (candidate) => candidate.commandId === command.commandId,
          );
          if (reservation) {
            reservation.state = "unknown";
            reservation.updatedAt = timestamp;
          }
        }
        return { entry: structuredClone(existing), isNew: false };
      }
      const journal = state.commandJournal[command.commandId];
      if (journal) {
        if (journal.envelopeHash !== envelopeHash) {
          throw new AgentError("COMMAND_ENVELOPE_CONFLICT", "command id was reused with different immutable content");
        }
        if (!["applied", "rejected", "unknown"].includes(journal.state)) {
          const failure = {
            code: "COMMAND_OUTCOME_UNCERTAIN",
            message: `command replay encountered persisted non-terminal state '${journal.state}'`,
          };
          journal.state = "unknown";
          journal.error = failure;
          journal.updatedAt = nowIso();
          for (const item of Object.values(state.inbox)) {
            if (item.commandId === command.commandId && !["applied", "rejected", "unknown"].includes(item.state)) {
              item.state = "unknown";
              item.error = failure;
              item.updatedAt = journal.updatedAt;
            }
          }
          const reservation = state.projectReservations[command.projectId];
          if (reservation?.commandId === command.commandId) {
            reservation.state = "unknown";
            reservation.updatedAt = journal.updatedAt;
          }
        }
        const receivedAt = nowIso();
        const replay: InboxEntry = {
          attemptId: command.attemptId,
          commandId: command.commandId,
          commandType: command.type,
          envelopeHash,
          state: journal.state,
          receivedAt,
          updatedAt: receivedAt,
          replayedFromAttemptId: journal.canonicalAttemptId,
          ...(journal.invokingAt === undefined ? {} : { invokingAt: journal.invokingAt }),
          ...(journal.response === undefined ? {} : { response: structuredClone(journal.response) }),
          ...(journal.error === undefined ? {} : { error: structuredClone(journal.error) }),
        };
        state.inbox[command.attemptId] = replay;
        return { entry: structuredClone(replay), isNew: false };
      }
      const legacy = Object.values(state.inbox).find((entry) => entry.commandId === command.commandId);
      if (legacy) {
        throw new AgentError("LEGACY_COMMAND_REPLAY_UNSAFE", "legacy command state cannot prove an immutable replay envelope");
      }
      const now = nowIso();
      const entry: InboxEntry = {
        attemptId: command.attemptId,
        commandId: command.commandId,
        commandType: command.type,
        envelopeHash,
        state: "claimed",
        receivedAt: now,
        updatedAt: now,
      };
      state.inbox[command.attemptId] = entry;
      state.commandJournal[command.commandId] = {
        commandId: command.commandId,
        commandType: command.type,
        envelopeHash,
        canonicalAttemptId: command.attemptId,
        state: "claimed",
        receivedAt: now,
        updatedAt: now,
      };
      return { entry: structuredClone(entry), isNew: true };
    });
  }

  async transitionCommand(
    attemptId: string,
    expected: InboxState | InboxState[],
    next: InboxState,
    fields: Pick<InboxEntry, "response" | "error"> = {},
  ): Promise<InboxEntry> {
    return this.update((state) => {
      const entry = state.inbox[attemptId];
      if (!entry) throw new AgentError("ATTEMPT_NOT_FOUND", "attempt is not in the durable inbox");
      const journal = state.commandJournal[entry.commandId];
      if (!journal || journal.canonicalAttemptId !== attemptId || journal.envelopeHash !== entry.envelopeHash) {
        throw new AgentError("COMMAND_JOURNAL_CONFLICT", "attempt is not the canonical command execution");
      }
      const allowed = Array.isArray(expected) ? expected : [expected];
      if (!allowed.includes(entry.state)) {
        throw new AgentError("ATTEMPT_STATE_CONFLICT", `cannot move attempt from ${entry.state} to ${next}`);
      }
      entry.state = next;
      entry.updatedAt = nowIso();
      if (next === "invoking") entry.invokingAt = entry.updatedAt;
      if (fields.response !== undefined) entry.response = structuredClone(fields.response);
      if (fields.error !== undefined) entry.error = structuredClone(fields.error);
      journal.state = next;
      journal.updatedAt = entry.updatedAt;
      if (entry.invokingAt !== undefined) journal.invokingAt = entry.invokingAt;
      if (fields.response !== undefined) journal.response = structuredClone(fields.response);
      if (fields.error !== undefined) journal.error = structuredClone(fields.error);
      return structuredClone(entry);
    });
  }

  async reserveProjectCommand(
    input: Omit<ProjectCommandReservation, "state" | "createdAt" | "updatedAt">,
    requireIdleProject = false,
  ): Promise<ProjectCommandReservation> {
    return this.update((state) => {
      const journal = state.commandJournal[input.commandId];
      if (!journal || journal.canonicalAttemptId !== input.attemptId || journal.envelopeHash !== input.envelopeHash) {
        throw new AgentError("COMMAND_JOURNAL_CONFLICT", "project reservation is not owned by the canonical command attempt");
      }
      const root = state.projects.find(p => p.id === input.projectId)?.root;
      if (root && Object.values(state.maintenanceOperations).some(operation => operation.state === "running" && worktreeWriteRoots(state, operation).includes(root))) {
        throw new AgentError("WORKTREE_BUSY", "该目录正在执行工作树操作，请完成后重试");
      }
      const existing = state.projectReservations[input.projectId];
      if (existing) {
        if (
          existing.commandId === input.commandId &&
          existing.attemptId === input.attemptId &&
          existing.envelopeHash === input.envelopeHash &&
          existing.appServerEpoch === input.appServerEpoch
        ) {
          if (existing.state === "unknown") {
            throw new AgentError("PROJECT_OUTCOME_UNKNOWN", "the command reservation has an uncertain outcome");
          }
          return structuredClone(existing);
        }
        throw new AgentError(
          existing.state === "unknown" ? "PROJECT_OUTCOME_UNKNOWN" : "PROJECT_BUSY",
          existing.state === "unknown"
            ? "a prior command has an uncertain outcome for this project"
            : "another command is starting on this project",
        );
      }
      if (
        requireIdleProject &&
        Object.values(state.managedThreads).some(
          (thread) => thread.projectId === input.projectId && thread.activeTurnId !== undefined,
        )
      ) {
        throw new AgentError("PROJECT_BUSY", "project already has an active AgentFleet turn");
      }
      if (requireIdleProject) {
        const external = externalProjectActivity(state, input.projectId, input.appServerEpoch);
        if (external) {
          throw new AgentError(
            "PROJECT_EXTERNAL_ACTIVITY",
            `existing Codex thread ${external.nativeThreadId} is ${external.executionState} on this project`,
          );
        }
      }
      const timestamp = nowIso();
      const reservation: ProjectCommandReservation = {
        ...input,
        state: "starting",
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      state.projectReservations[input.projectId] = reservation;
      return structuredClone(reservation);
    });
  }

  async releaseProjectCommand(owner: Omit<ProjectCommandReservation, "state" | "createdAt" | "updatedAt">): Promise<boolean> {
    return this.update((state) => {
      const existing = state.projectReservations[owner.projectId];
      if (!existing) return false;
      if (
        existing.commandId !== owner.commandId ||
        existing.attemptId !== owner.attemptId ||
        existing.envelopeHash !== owner.envelopeHash ||
        existing.appServerEpoch !== owner.appServerEpoch
      ) {
        throw new AgentError("PROJECT_RESERVATION_CONFLICT", "project reservation owner changed");
      }
      delete state.projectReservations[owner.projectId];
      return true;
    });
  }

  async markCommandUnknown(
    attemptId: string,
    error: { code: string; message: string },
  ): Promise<InboxEntry> {
    return this.update((state) => {
      const entry = state.inbox[attemptId];
      if (!entry) throw new AgentError("ATTEMPT_NOT_FOUND", "attempt is not in the durable inbox");
      const journal = state.commandJournal[entry.commandId];
      if (!journal || journal.canonicalAttemptId !== attemptId) {
        throw new AgentError("COMMAND_JOURNAL_CONFLICT", "attempt is not the canonical command execution");
      }
      const timestamp = nowIso();
      entry.state = "unknown";
      entry.error = structuredClone(error);
      entry.updatedAt = timestamp;
      journal.state = "unknown";
      journal.error = structuredClone(error);
      journal.updatedAt = timestamp;
      const reservation = Object.values(state.projectReservations).find(
        (candidate) => candidate.commandId === entry.commandId && candidate.attemptId === attemptId,
      );
      if (reservation) {
        reservation.state = "unknown";
        reservation.updatedAt = timestamp;
      }
      return structuredClone(entry);
    });
  }

  async handleAppServerExit(appServerEpoch: string, projectId?: string): Promise<{ unknownReservations: number; unknownCommands: number }> {
    return this.update((state) => {
      const reservations = Object.values(state.projectReservations).filter(
        (reservation) => reservation.appServerEpoch === appServerEpoch && (projectId === undefined || reservation.projectId === projectId),
      );
      const timestamp = nowIso();
      let unknownCommands = 0;
      let unknownReservations = 0;
      for (const reservation of reservations) {
        const journal = state.commandJournal[reservation.commandId];
        if (journal && ["applied", "rejected"].includes(journal.state)) {
          delete state.projectReservations[reservation.projectId];
          continue;
        }
        if (journal && !["applied", "rejected", "unknown"].includes(journal.state)) {
          const error = { code: "APP_SERVER_EXITED", message: "app-server exited before command completion was proven" };
          journal.state = "unknown";
          journal.error = error;
          journal.updatedAt = timestamp;
          const entry = state.inbox[journal.canonicalAttemptId];
          if (entry) {
            entry.state = "unknown";
            entry.error = error;
            entry.updatedAt = timestamp;
          }
          unknownCommands += 1;
        }
        reservation.state = "unknown";
        reservation.updatedAt = timestamp;
        unknownReservations += 1;
      }
      return { unknownReservations, unknownCommands };
    });
  }

  async recoverPreviousRuntimeTurn(expected: ManagedThread, event: EventInput, status: string, previousAppServerEpoch = expected.appServerEpoch): Promise<boolean> {
    return this.update(state => {
      const current = state.managedThreads[expected.nativeThreadId];
      const retainedOldTurn = current?.activeTurnId === event.nativeTurnId && current?.appServerEpoch === previousAppServerEpoch;
      const clearedDuringReconnect = current?.activeTurnId === undefined && current?.appServerEpoch === event.appServerEpoch;
      if (!current || !event.nativeTurnId || !event.appServerEpoch || !["completed", "failed", "interrupted"].includes(status) ||
          previousAppServerEpoch === event.appServerEpoch || (!retainedOldTurn && !clearedDuringReconnect) ||
          current.contentEpoch !== expected.contentEpoch || current.logicalSessionId !== expected.logicalSessionId ||
          current.executionSegmentId !== expected.executionSegmentId || current.projectId !== expected.projectId ||
          current.sessionCwd !== expected.sessionCwd || state.projectReservations[current.projectId]) return false;
      // Persist the proof and projection together, so a crash cannot lose the terminal event.
      appendEventToState(state, event);
      // Catalog reconciliation may already have advanced the thread to a newer
      // terminal turn. Preserve that projection while still emitting proof for
      // the exact older turn held by the control-plane reservation.
      if (!current.lastTurnId || current.lastTurnId === event.nativeTurnId || !["completed", "failed", "interrupted"].includes(current.lastTurnStatus ?? "")) {
        current.lastTurnId = event.nativeTurnId;
        current.lastTurnStatus = status;
      }
      delete current.activeTurnId;
      current.appServerEpoch = event.appServerEpoch;
      current.policyVerified = false;
      current.subscribed = false;
      for (const approval of Object.values(state.approvals)) {
        if (approval.nativeThreadId === current.nativeThreadId && approval.appServerEpoch === previousAppServerEpoch && approval.state === "pending") approval.state = "invalidated";
      }
      return true;
    });
  }

  async reconcileInterruptedWork(): Promise<{ unknownReservations: number; unknownCommands: number }> {
    return this.update((state) => {
      const timestamp = nowIso();
      let unknownCommands = 0;
      for (const journal of Object.values(state.commandJournal)) {
        if (state.recoveryDisposals?.[journal.commandId] || ["applied", "rejected", "unknown"].includes(journal.state)) continue;
        const error = { code: "AGENT_RESTARTED_DURING_COMMAND", message: "agent restarted before command completion was proven" };
        journal.state = "unknown";
        journal.error = error;
        journal.updatedAt = timestamp;
        const entry = state.inbox[journal.canonicalAttemptId];
        if (entry) {
          entry.state = "unknown";
          entry.error = error;
          entry.updatedAt = timestamp;
        }
        unknownCommands += 1;
      }
      let unknownReservations = 0;
      for (const reservation of Object.values(state.projectReservations)) {
        const journal = state.commandJournal[reservation.commandId];
        if (journal && ["applied", "rejected"].includes(journal.state)) {
          delete state.projectReservations[reservation.projectId];
          continue;
        }
        reservation.state = "unknown";
        reservation.updatedAt = timestamp;
        unknownReservations += 1;
      }
      return { unknownReservations, unknownCommands };
    });
  }

  async upsertApproval(approval: ApprovalRecord): Promise<void> {
    await this.update((state) => {
      const existing = state.approvals[approval.approvalId];
      if (existing && (existing.actionHash !== approval.actionHash || existing.appServerEpoch !== approval.appServerEpoch)) {
        throw new AgentError("APPROVAL_ID_COLLISION", "approval id was reused with different content");
      }
      state.approvals[approval.approvalId] = structuredClone(existing ?? approval);
    });
  }

  async decideApproval(
    approvalId: string,
    decision: NonNullable<ApprovalRecord["decision"]>,
  ): Promise<ApprovalRecord> {
    return this.update((state) => {
      const approval = state.approvals[approvalId];
      if (!approval) throw new AgentError("APPROVAL_NOT_FOUND", "approval is not pending on this agent");
      if (approval.state !== "pending") throw new AgentError("APPROVAL_ALREADY_RESOLVED", "approval is no longer pending");
      approval.state = "decided";
      approval.decision = decision;
      approval.updatedAt = nowIso();
      return structuredClone(approval);
    });
  }

  async setApprovalState(
    approvalId: string,
    stateValue: ApprovalRecord["state"],
  ): Promise<ApprovalRecord> {
    return this.update((state) => {
      const approval = state.approvals[approvalId];
      if (!approval) throw new AgentError("APPROVAL_NOT_FOUND", "approval does not exist");
      approval.state = stateValue;
      approval.updatedAt = nowIso();
      return structuredClone(approval);
    });
  }

  async invalidateApprovals(appServerEpoch: string, threadId?: string): Promise<ApprovalRecord[]> {
    return this.update((state) => {
      const invalidated: ApprovalRecord[] = [];
      for (const approval of Object.values(state.approvals)) {
        if (approval.appServerEpoch === appServerEpoch && approval.state === "pending" && (threadId === undefined || approval.nativeThreadId === threadId)) {
          approval.state = "invalidated";
          approval.updatedAt = nowIso();
          invalidated.push(structuredClone(approval));
        }
      }
      return invalidated;
    });
  }

  async setManagedThread(thread: ManagedThread): Promise<ManagedThread> {
    return this.update((state) => {
      const previous = state.nativeThreadBindings[thread.nativeThreadId];
      const revision = previous === undefined ? 1 : previous.managementRevision + (previous.managed ? 0 : 1);
      const managed = { ...structuredClone(thread), managementRevision: revision, codexProfileId: thread.codexProfileId ?? "default" };
      const prior=state.managedThreads[thread.nativeThreadId];
      if (prior?.backgroundCommands?.length && prior.logicalSessionId===managed.logicalSessionId && prior.executionSegmentId===managed.executionSegmentId && prior.contentEpoch===managed.contentEpoch)
        managed.backgroundCommands=prior.backgroundCommands;
      state.managedThreads[thread.nativeThreadId] = managed;
      if (thread.logicalSessionId && thread.executionSegmentId) {
        state.nativeThreadBindings[thread.nativeThreadId] = {
          nativeThreadId: thread.nativeThreadId,
          codexProfileId: managed.codexProfileId,
          projectId: thread.projectId,
          logicalSessionId: thread.logicalSessionId,
          executionSegmentId: thread.executionSegmentId,
          managementRevision: revision,
          managed: true,
          contentEpoch: thread.contentEpoch ?? 1,
          ...(thread.sessionCwd === undefined ? {} : { sessionCwd: thread.sessionCwd }),
          ...(previous?.title === undefined ? {} : { title: previous.title }),
        };
      }
      delete state.discoveredThreads[thread.nativeThreadId];
      return structuredClone(managed);
    });
  }

  async commitNativeDeletion(command:FleetCommand,ids:string[]):Promise<Record<string,unknown>> {
    return this.update(state=>{
      const entry=state.inbox[command.attemptId];const journal=state.commandJournal[command.commandId];
      if(entry?.state!=="invoking" || journal?.state!=="invoking" || journal.canonicalAttemptId!==command.attemptId)throw new AgentError("COMMAND_STATE_CONFLICT","删除执行记录已改变");
      const timestamp=nowIso();const response={nativeThreadId:command.precondition.nativeThreadId,deletedNativeThreadIds:ids};
      if (command.type !== "thread.delete" || ids.length < 1 || ids.length > 50 || new Set(ids).size !== ids.length || !ids.includes(String(command.precondition.nativeThreadId))) throw new AgentError("DELETE_RECEIPT_INVALID", "Native deletion receipt does not match its command");
      for (const id of ids) {
        state.nativeDeletionTombstones[id] = timestamp;
        delete state.managedThreads[id]; delete state.discoveredThreads[id];
        const binding = state.nativeThreadBindings[id];
        if (binding) { binding.managed = false; binding.managementRevision += 1; }
        this.requireDatabase().prepare("DELETE FROM history_item_receipts WHERE native_thread_id=?").run(id);
        for (const event of state.outbox) if (event.nativeThreadId === id) { event.payload = {}; event.payloadState = "suppressed"; }
      }
      for(const item of [entry,journal]) {item.state="applied";item.response=response;item.updatedAt=timestamp;}
      if(state.projectReservations[command.projectId]?.commandId===command.commandId)delete state.projectReservations[command.projectId];
      return response;
    });
  }

  async releaseManagedThread(nativeThreadId: string, event: EventInput, command: FleetCommand): Promise<Record<string, unknown>> {
    return this.update((state) => {
      const thread = state.managedThreads[nativeThreadId];
      if (!thread) throw new AgentError("THREAD_NOT_MANAGED", "thread is not managed by AgentFleet");
      if (thread.activeTurnId !== undefined) {
        throw new AgentError("THREAD_BUSY", "an active turn must finish before releasing the thread");
      }
      if (Object.values(state.approvals).some((approval) => approval.nativeThreadId === nativeThreadId && approval.state === "pending")) {
        throw new AgentError("THREAD_BUSY", "pending approvals must finish before releasing the thread");
      }
      const binding = state.nativeThreadBindings[nativeThreadId];
      if (!binding) throw new AgentError("SESSION_BINDING_UNKNOWN", "native thread has no durable identity binding");
      const entry = state.inbox[command.attemptId];
      const journal = state.commandJournal[command.commandId];
      if (entry?.state !== "invoking" || journal?.state !== "invoking") {
        throw new AgentError("COMMAND_STATE_CONFLICT", "release command is no longer invoking");
      }
      binding.managed = false;
      binding.managementRevision += 1;
      binding.contentEpoch = thread.contentEpoch;
      const timestamp = nowIso();
      state.discoveredThreads[nativeThreadId] = {
        nativeThreadId,
        externalId: binding.logicalSessionId,
        executionSegmentExternalId: binding.executionSegmentId,
        projectId: thread.projectId,
        title: thread.title ?? binding.title ?? `Codex thread ${nativeThreadId.slice(0, 8)}`,
        ...(thread.titleSource ? { titleSource: thread.titleSource } : {}),
        archived: false,
        availability: "available",
        executionState: "idle",
        historyCompleteness: "partial",
        historyMode: thread.historyMode ?? "legacy",
        codexProfileId: binding.codexProfileId,
        managementRevision: binding.managementRevision,
        ...(thread.sessionCwd === undefined ? {} : { sessionCwd: thread.sessionCwd }),
        firstSeenAt: thread.createdAt,
        lastSeenAt: timestamp,
        lastReconciledAt: timestamp,
      };
      const response = { nativeThreadId, released: true, hostThreadPreserved: true, managementRevision: binding.managementRevision,
        ...(event.payload.writerReleased === true ? { writerReleased: true } : {}) };
      // This transaction is the release linearization point. Its event, native
      // binding and terminal command journal either all commit or all roll back.
      appendEventToState(state, { ...event, payload: { ...event.payload, managementRevision: binding.managementRevision, codexProfileId: binding.codexProfileId } });
      for (const item of [entry, journal]) {
        item.state = "applied";
        item.response = response;
        item.updatedAt = timestamp;
      }
      if (state.projectReservations[thread.projectId]?.commandId === command.commandId) delete state.projectReservations[thread.projectId];
      delete state.managedThreads[nativeThreadId];
      return response;
    });
  }

  async reconcileDiscoveredThreads(
    projectId: string,
    observed: Array<Omit<DiscoveredThread, "firstSeenAt" | "lastSeenAt" | "lastReconciledAt">>,
    appServerEpoch: string,
  ): Promise<boolean> {
    return this.update((state) => {
      const before = canonicalJson(
        Object.values(state.discoveredThreads)
          .filter((thread) => thread.projectId === projectId)
          .map(({ firstSeenAt: _firstSeenAt, lastSeenAt: _lastSeenAt, lastReconciledAt: _lastReconciledAt, ...thread }) => thread)
          .sort((left, right) => left.nativeThreadId.localeCompare(right.nativeThreadId)),
      );
      const timestamp = nowIso();
      state.projectDiscovery[projectId] = {
        projectId,
        appServerEpoch,
        state: "healthy",
        lastAttemptAt: timestamp,
        lastSuccessfulAt: timestamp,
      };
      const seen = new Set(observed.map((thread) => thread.nativeThreadId));
      for (const thread of Object.values(state.discoveredThreads)) {
        if (thread.projectId !== projectId || seen.has(thread.nativeThreadId)) continue;
        thread.availability = "unavailable";
        thread.executionState = "unknown";
        thread.historyCompleteness = "unknown";
        thread.lastReconciledAt = timestamp;
      }
      for (const thread of observed) {
        if (state.nativeDeletionTombstones[thread.nativeThreadId]) continue;
        if (state.managedThreads[thread.nativeThreadId]) {
          const managed = state.managedThreads[thread.nativeThreadId]!;
          if (thread.titleSource === "name" || !managed.title) { managed.title = thread.title; managed.titleSource = thread.titleSource ?? "preview"; }
          delete state.discoveredThreads[thread.nativeThreadId];
          continue;
        }
        const existing = state.discoveredThreads[thread.nativeThreadId];
        const binding = bindDiscovery(state, thread);
        state.discoveredThreads[thread.nativeThreadId] = {
          ...structuredClone(thread),
          externalId: binding.logicalSessionId,
          executionSegmentExternalId: binding.executionSegmentId,
          managementRevision: binding.managementRevision,
          codexProfileId: binding.codexProfileId,
          firstSeenAt: existing?.firstSeenAt ?? timestamp,
          lastSeenAt: timestamp,
          lastReconciledAt: timestamp,
        };
      }
      const after = canonicalJson(
        Object.values(state.discoveredThreads)
          .filter((thread) => thread.projectId === projectId)
          .map(({ firstSeenAt: _firstSeenAt, lastSeenAt: _lastSeenAt, lastReconciledAt: _lastReconciledAt, ...thread }) => thread)
          .sort((left, right) => left.nativeThreadId.localeCompare(right.nativeThreadId)),
      );
      return before !== after;
    });
  }

  async reconcileDiscoveredCatalog(
    discoveredProjects: ProjectRecord[],
    observed: Array<Omit<DiscoveredThread, "firstSeenAt" | "lastSeenAt" | "lastReconciledAt">>,
    appServerEpoch: string,
    scan: { complete: boolean; seenNativeThreadIds?: readonly string[]; metadataRevisions?: Record<string, number> } = { complete: true },
  ): Promise<"catalog" | "usage" | "unchanged"> {
    return this.update((state) => {
      const snapshotForChange = () => canonicalJson({
        titles: Object.values(state.managedThreads).map(thread => ({ id: thread.nativeThreadId, title: thread.title, source: thread.titleSource, archived: thread.archived })),
        projects: state.projects.map((project) => ({
          id: project.id,
          alias: project.alias,
          root: project.root,
          device: project.device,
          inode: project.inode,
          identityVersion: project.identityVersion,
          source: project.source ?? "explicit",
        })).sort((left, right) => left.id.localeCompare(right.id)),
        threads: Object.values(state.discoveredThreads).map(({
          nativeUsage: _nativeUsage,
          firstSeenAt: _firstSeenAt,
          lastSeenAt: _lastSeenAt,
          lastReconciledAt: _lastReconciledAt,
          ...thread
        }) => thread).sort((left, right) => left.nativeThreadId.localeCompare(right.nativeThreadId)),
      });
      const before = snapshotForChange();
      let usageChanged = false;
      const timestamp = nowIso();

      for (const project of discoveredProjects) {
        const existing = state.projects.find((entry) => entry.root === project.root && (entry.provider ?? "codex") === (project.provider ?? "codex"));
        if (existing) {
          if (existing.device !== project.device || existing.inode !== project.inode) {
            existing.device = project.device;
            existing.inode = project.inode;
            existing.identityVersion += 1;
          }
          if ((existing.source ?? "explicit") === "session_discovery") existing.alias = project.alias;
          continue;
        }
        if (state.projects.length >= MAX_PROJECTS) {
          throw new AgentError("PROJECT_LIMIT_REACHED", `at most ${MAX_PROJECTS} projects can be discovered`);
        }
        state.projects.push(structuredClone(project));
      }

      for (const project of state.projects) {
        state.projectDiscovery[project.id] = {
          projectId: project.id,
          appServerEpoch,
          state: scan.complete ? "healthy" : "unavailable",
          lastAttemptAt: timestamp,
          ...(scan.complete ? { lastSuccessfulAt: timestamp } : {}),
        };
      }

      const seen = new Set(scan.seenNativeThreadIds ?? observed.map((thread) => thread.nativeThreadId));
      for (const thread of Object.values(state.discoveredThreads)) {
        if (!scan.complete || seen.has(thread.nativeThreadId)) continue;
        thread.availability = "unavailable";
        thread.executionState = "unknown";
        thread.historyCompleteness = "unknown";
        thread.lastReconciledAt = timestamp;
      }
      for (const thread of observed) {
        if (state.nativeDeletionTombstones[thread.nativeThreadId]) continue;
        if (state.managedThreads[thread.nativeThreadId]) {
          const managed = state.managedThreads[thread.nativeThreadId]!;
          // A delayed scan cannot undo an operation that completed after the
          // read started, nor import metadata from a moved session directory.
          const current = scan.metadataRevisions === undefined || scan.metadataRevisions[thread.nativeThreadId] === (managed.metadataRevision ?? 0);
          const sameTarget = managed.projectId === thread.projectId && (managed.sessionCwd ?? state.projects.find(project => project.id === managed.projectId)?.root) === (thread.sessionCwd ?? state.projects.find(project => project.id === thread.projectId)?.root);
          if (current && sameTarget && !managed.activeTurnId && !state.projectReservations[managed.projectId]) {
            const beforeMetadata = canonicalJson({ title: managed.title, source: managed.titleSource, archived: managed.archived });
            if (thread.titleSource === "name" || !managed.title) { managed.title = thread.title; managed.titleSource = thread.titleSource ?? "preview"; }
            managed.archived = thread.archived;
            if (beforeMetadata !== canonicalJson({ title: managed.title, source: managed.titleSource, archived: managed.archived })) managed.metadataRevision = (managed.metadataRevision ?? 0) + 1;
          }
          if (current && sameTarget && thread.nativeUsage) {
            if (canonicalJson(managed.nativeUsage ?? null) !== canonicalJson(thread.nativeUsage)) usageChanged = true;
            managed.nativeUsage = structuredClone(thread.nativeUsage);
          }
          delete state.discoveredThreads[thread.nativeThreadId];
          continue;
        }
        const existing = state.discoveredThreads[thread.nativeThreadId];
        if (canonicalJson(existing?.nativeUsage ?? null) !== canonicalJson(thread.nativeUsage ?? null)) usageChanged = true;
        const binding = bindDiscovery(state, thread);
        state.discoveredThreads[thread.nativeThreadId] = {
          ...structuredClone(thread),
          externalId: binding.logicalSessionId,
          executionSegmentExternalId: binding.executionSegmentId,
          managementRevision: binding.managementRevision,
          codexProfileId: binding.codexProfileId,
          firstSeenAt: existing?.firstSeenAt ?? timestamp,
          lastSeenAt: timestamp,
          lastReconciledAt: timestamp,
        };
      }
      if (before !== snapshotForChange()) return "catalog";
      return usageChanged ? "usage" : "unchanged";
    });
  }

  async markAllDiscoveryUnavailable(appServerEpoch: string): Promise<boolean> {
    return this.update((state) => {
      const timestamp = nowIso();
      let changed = false;
      for (const project of state.projects) {
        const previous = state.projectDiscovery[project.id];
        if (previous?.state !== "unavailable" || previous.appServerEpoch !== appServerEpoch) changed = true;
        state.projectDiscovery[project.id] = {
          projectId: project.id,
          appServerEpoch,
          state: "unavailable",
          lastAttemptAt: timestamp,
          ...(previous?.lastSuccessfulAt === undefined ? {} : { lastSuccessfulAt: previous.lastSuccessfulAt }),
        };
      }
      // Keep last-known catalog visible on transient scan failures. Project
      // discovery remains unavailable, so this cannot enable remote writes.
      return changed;
    });
  }

  async markDiscoveryUnavailable(projectId: string, appServerEpoch: string): Promise<boolean> {
    return this.update((state) => {
      const previousDiscovery = state.projectDiscovery[projectId];
      let changed = false;
      const timestamp = nowIso();
      state.projectDiscovery[projectId] = {
        projectId,
        appServerEpoch,
        state: "unavailable",
        lastAttemptAt: timestamp,
        ...(previousDiscovery?.lastSuccessfulAt === undefined
          ? {}
          : { lastSuccessfulAt: previousDiscovery.lastSuccessfulAt }),
      };
      for (const thread of Object.values(state.discoveredThreads)) {
        if (thread.projectId !== projectId) continue;
        if (thread.availability !== "unavailable" || thread.executionState !== "unknown") changed = true;
        thread.availability = "unavailable";
        thread.executionState = "unknown";
        thread.historyCompleteness = "unknown";
        thread.lastReconciledAt = timestamp;
      }
      return changed;
    });
  }

  async updateManagedThread(
    threadId: string,
    mutator: (thread: ManagedThread) => void,
  ): Promise<ManagedThread> {
    return this.update((state) => {
      const thread = state.managedThreads[threadId];
      if (!thread) throw new AgentError("THREAD_NOT_MANAGED", "thread was not created and owned by AgentFleet");
      mutator(thread);
      syncThreadBinding(state, thread);
      return structuredClone(thread);
    });
  }
}
