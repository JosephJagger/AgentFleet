import { assertUniqueTitle } from "./session-title.js";
import { rpcEnvelope } from "./rpc-envelope.js";
import { recoverCodexAccountReads } from "./codex-account-read.js";
import type { AntigravitySettings } from "./antigravity-settings.js";
import type {CursorSettings} from "./cursor-settings.js";
import { sshAccess } from "./ssh-access.js";
import {preferenceInstructions} from './voice-preference-rules.js';
import { ReasoningSummaries } from './reasoning-summary.js';
import {discoverCodexDaemon, CodexDaemonTransport} from './daemon-transport.js';
import { serializePanelToolResult } from "./panel-voice-tools.js";
import { readConversation, type ConversationPage } from "./conversation-history.js";
import { WorkspaceTerminals } from "./workspace-terminals.js";
import { parseRealtimeVoice, usesAccountVoiceSettings } from "./voice-options.js";
import { PANEL_VOICE_TOOL, PANEL_VOICE_INSTRUCTIONS, PANEL_REALTIME_PROMPT } from "./panel-voice-tools.js";
import { voiceErrorCode } from "./voice-errors.js";
import { projectWorkspaceFiles } from "./project-workspace-files.js";
import { executeCodexWorkspaceOperation } from "./codex-workspace-operations.js";
import { codexNotification } from "./codex-notifications.js";
import { elicitationForm, elicitationContent, type ElicitationField } from "./mcp-elicitation.js";
import { executeCodexOperation } from "./codex-operation-executor.js";
import { readCodexSubagents, nativeCollaborationContext, type NativeSubagentsPage } from "./native-subagents.js";
import { parseHostCodexOperation, parseCodexOperation, parseForkRange, type CodexOperationResult } from "./codex-operations.js";
import { REFERENCE_TOOL, queryReference } from "./reference-tool.js";
import { quotaSnapshot, tokenUsage } from "./usage.js";
import { previewNativeDeletion, type DeletionPreview } from "./native-deletion.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { parseImages, validImageUrl, MAX_IMAGES } from "./images.js";
import { generatedImageItem, resolveGeneratedImage } from "./generated-images.js";
import type { TurnExtras } from "./attachments.js";
import { createInterface } from "node:readline";
import { AgentError, errorMessage } from "./errors.js";
import {
  AGENT_VERSION,
  DEFAULT_APPROVAL_TTL_MS,
  MAX_CONTENT_BYTES,
  MAX_DELTA_BYTES,
  POLICY_VERSION,
} from "./constants.js";
import type { ApprovalRecord, ManagedThread, ProjectRecord } from "./types.js";
import { inputAnswers, inputQuestions, type InputAnswers } from "./user-input.js";
import { inspectCodex, type CodexInspection } from "./codex-inspection.js";
import { resolveCodexExecutable } from "./service.js";
import { codexNetworkEnvironment } from "./system-proxy.js";
import { verifySessionCwd } from "./projects.js";
import { requestedPermissions, threadPermissionParams, turnPermissionPolicy, type PermissionProfile } from "./permissions.js";
import { parseModels, readObservedSettings, supportsNativeSettingsV2, turnSettingsParams, type CodexCatalog, type CodexSettings, type CodexObservedSettings } from "./codex-settings.js";
import type { GrokSettings } from "./acp-updates.js";
import {
  canonicalJson,
  identifier,
  isPathInside,
  isRecord,
  nowIso,
  redact,
  requireString,
  sha256,
  truncateUtf8,
} from "./util.js";

const APP_SERVER_METHODS = new Set([
  "modelProvider/list", "modelProvider/default/set", "modelProvider/config/write",
  "account/bedrock/discover", "account/bedrock/setup",
  "externalAgentConfig/detect", "externalAgentConfig/import", "externalAgentConfig/import/readHistories", "windowsSandbox/setupStart",
  "account/voiceSettings/read", "thread/realtime/listVoices", "plugin/search", "account/gatewayOAuth/read", "remoteControl/status/read", "thread/realtime/start", "thread/realtime/stop", "thread/realtime/appendText",
  "initialize",
  "model/list",
  "collaborationMode/list",
  "thread/list",
  "thread/read",
  "thread/turns/list",
  "thread/items/list",
  "thread/resume",
  "thread/unsubscribe",
  "thread/loaded/list",
  "thread/start",
  "thread/name/set",
  "thread/archive",
  "thread/delete",
  "thread/unarchive",
  "thread/fork",
  "turn/start",
  "thread/compact/start",
  "review/start",
  "account/read", "account/rateLimits/read", "config/read", "skills/extraRoots/set", "skills/list", "hooks/list", "mcpServerStatus/list", "app/list", "plugin/list", "plugin/read", "plugin/skill/read", "thread/goal/set",
  "permissionProfile/list", "experimentalFeature/list", "thread/goal/get", "thread/backgroundTerminals/list", "thread/backgroundTerminals/clean",
  "fuzzyFileSearch", "fs/readDirectory", "command/exec", "command/exec/write", "command/exec/resize", "command/exec/terminate", "mcpServer/resource/read", "mcpServer/tool/call", "account/workspaceMessages/read", "windowsSandbox/readiness", "app/read", "app/installed", "server/diagnostics", "threadSection/list", "threadSection/create", "threadSection/update", "threadSection/delete", "thread/section/move", "thread/attachment/add", "thread/attachment/remove", "thread/queue/update", "thread/queue/delete", "thread/queue/reorder",
  "turn/steer",
  "turn/interrupt",
  "account/login/start", "account/login/cancel", "account/logout", "account/usage/read", "modelProvider/capabilities/read", "configRequirements/read", "config/value/write", "config/batchWrite", "thread/attachment/list", "memory/status", "thread/memoryMode/set", "memory/reset", "plugin/reconcile", "marketplace/add", "marketplace/remove", "marketplace/upgrade", "thread/searchOccurrences", "thread/timeline/list", "thread/queue/list", "turn/settings/update", "account/rateLimitResetCredit/consume", "thread/goal/clear", "plugin/install", "plugin/uninstall", "mcpServer/oauth/login", "config/mcpServer/reload", "skills/config/write",
]);
const APPROVAL_METHODS = new Set([
  "item/permissions/requestApproval",
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "execCommandApproval",
  "applyPatchApproval",
  "item/tool/requestUserInput",
  "mcpServer/elicitation/request",
]);

type JsonId = string | number;

interface PendingRpc {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export function listedPluginDisplayName(plugin: Record<string, unknown>): string | null {
  const pluginInterface = isRecord(plugin.interface) ? plugin.interface : null;
  const displayName = pluginInterface && typeof pluginInterface.displayName === "string" ? pluginInterface.displayName.trim() : "";
  if (displayName) return displayName.slice(0, 256);
  const name = typeof plugin.name === "string" ? plugin.name.trim() : "";
  return name ? name.slice(0, 256) : null;
}

export interface AppEvent {
  type: string;
  payload: Record<string, unknown>;
  nativeThreadId?: string;
  nativeTurnId?: string;
  nativeItemId?: string;
}

export interface VolatileAppEvent {
  type: "agent_message.delta" | "command_output.delta" | "turn_diff.delta" | "voice.event";
  payload: Record<string, unknown>;
  nativeThreadId: string;
  nativeTurnId: string;
  nativeItemId?: string;
}

export interface AppServerCallbacks {
  cursorWorkerPersistence?: import("./acp-providers.js").CursorWorkerPersistence;
  getExtraSkillRoots?(): string[];
  onAuxiliaryActivity?(id: string, active: boolean): void;
  onPanelTool?(args: unknown): Promise<unknown>;
  findManagedThread(threadId: string): ManagedThread | undefined;
  findProject(projectId: string): ProjectRecord | undefined;
  onEvent(event: AppEvent, appServerEpoch: string): Promise<void>;
  /** Persist a run of events in order. Implementations must not let a later event pass an unsaved earlier one. */
  onEvents?(events: AppEvent[], appServerEpoch: string): Promise<void>;
  onVolatile(event: VolatileAppEvent, appServerEpoch: string): void;
  onApproval(approval: ApprovalRecord): Promise<void>;
  onApprovalResolved(nativeRequestId: JsonId, appServerEpoch: string, resolution?: "expired"): Promise<void>;
  onExit(appServerEpoch: string, detail: string): Promise<void>;
  onWriterReleased?(): void;
  onThreadExit?(threadId: string, appServerEpoch: string, detail: string): Promise<void>;
  onCatalogChanged?(appServerEpoch: string): void;
  onQuotaChanged?(): void;
  onModelsChanged?(appServerEpoch: string): void;
  onVoiceWriter?(threadId:string,pid:number,settings?: CodexObservedSettings): Promise<void>;
}

export interface ThreadStartResult {
  historyMode?: "legacy" | "paginated";
  observedSettings?: CodexObservedSettings | undefined;
  nativeThreadId: string;
  policyVerified: boolean;
  policyFailure?: string;
  rawSummary: Record<string, unknown>;
}

export interface TurnStartResult {
  nativeTurnId: string;
  status: string;
}

export interface DiscoveredThreadSummary {
  rolloutPath?: string;
  archived?: boolean;
  nativeThreadId: string;
  cwd: string;
  title: string;
  titleSource?: "name" | "preview";
  executionState: "idle" | "running" | "failed" | "unknown";
  historyMode?: "legacy" | "paginated";
}

export interface ThreadListPage {
  threads: DiscoveredThreadSummary[];
  nextCursor: string | null;
}

export interface ThreadHistoryItem {
  nativeTurnId: string;
  nativeItemId: string;
  item: Record<string, unknown> | null;
}

export interface ThreadHistoryPage { bytesRead?: number; pageSize?: number; items: ThreadHistoryItem[]; nextCursor: string | null; order?: Array<{itemId:string;index:number;occurredAt?:string}>; }

export interface ThreadHistorySnapshot {
  rolloutPath?: string;
  paged?: boolean;
  /** Snapshot-local IDs cannot prove that a missing live cursor means native history was rewritten. */
  itemIdStability?: "snapshot";
  nativeThreadId: string;
  cwd: string;
  historyMode: "legacy" | "paginated";
  executionState: "idle" | "running" | "failed" | "unknown";
  updatedAt: number | null;
  items: ThreadHistoryItem[];
}

export interface ThreadResumeResult extends ThreadStartResult {
  history: ThreadHistorySnapshot;
}

/** The small, allow-listed App Server surface used by the runtime. */
export interface AppServerClient {
  getProcessId?(): number | undefined;
  readAccountVoice?(): Promise<{ voice: string }>;
  startVoice?(thread: ManagedThread, sdp: string, voice?: string, preferences?: string): Promise<void>;
  updateVoicePreferences?(threadId:string,preferences:string,requestId:string):Promise<void>;
  stopVoice?(threadId: string): Promise<void>;
  manageHostCodex?(request: unknown, mutationId: string): Promise<CodexOperationResult>;
  manageGrok?(thread: ManagedThread, project: ProjectRecord, request: unknown): Promise<import("./grok-operations.js").GrokOperationResult>;
  manageCodex?(thread: ManagedThread, request: unknown, mutationId: string): Promise<CodexOperationResult>;
  withAntigravityUpdate?(work:()=>Promise<Record<string,unknown>>):Promise<Record<string,unknown>>;
  refreshManagedGrok?(): Promise<void>;
  refreshManagedClaude?(): Promise<void>;
  getAgentRuntimes?(): Record<string, unknown>;
  hasActiveNativeWork?(): boolean;
  refreshQuota?(): Promise<void>;
  refreshCodexCatalog?(modelsOnly?: boolean): Promise<void>;
  refreshProviderModels?(provider:'cursor'|'antigravity'):Promise<string>;
  retryAdditionalDiscovery?():Promise<void>;
  getQuotaSnapshot?(): Record<string, unknown> | undefined;
  previewDeletion?(thread:ManagedThread,project:ProjectRecord):Promise<DeletionPreview>;
  deleteThread?(thread:ManagedThread,project:ProjectRecord,preview:DeletionPreview):Promise<void>;
  getCodexCatalog?(): CodexCatalog;
  readPluginSkill?(reference: { name: string; path: string }): Promise<string>;
  inspectEnvironment?(cwd: string, threadId?: string): Promise<CodexInspection>;
  threadAction?(thread: ManagedThread, project: ProjectRecord, action: "rename" | "archive" | "unarchive" | "fork", name?: string, expectedTitle?: string, range?: { beforeTurnId?: string; lastTurnId?: string }, targetProject?: ProjectRecord): Promise<Record<string, unknown>>;
  startNativeTurn?(thread: ManagedThread, action: "compact" | "review", target?: Record<string, unknown>): Promise<TurnStartResult>;
  readonly appServerEpoch: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  createThread(project: ProjectRecord, profile?: PermissionProfile, name?: string, settings?: GrokSettings | AntigravitySettings): Promise<ThreadStartResult>;
  listProjectDirectories?(): Promise<Array<{provider: import("./provider-catalog.js").ProviderId; cwd: string}>>;
  listThreads(): Promise<DiscoveredThreadSummary[]>;
  listThreadPage?(cursor: string | null, options?: { useStateDbOnly: boolean }): Promise<ThreadListPage>;
  readThread(threadId: string, metadataOnly?: boolean): Promise<ThreadHistorySnapshot>;
  readConversation?(threadId:string,cursor:string|null):Promise<ConversationPage>;
  readNativeSubagents?(threadId: string, project: ProjectRecord, cwd: string, childId?: string, cursor?: string | null): Promise<NativeSubagentsPage>;
  readHistoryPage?(threadId: string, cursor: string | null, pageSize?: number): Promise<ThreadHistoryPage>;
  readTurnOutcome?(threadId: string, turnId: string): Promise<{ cwd: string; status: string } | null>;
  resumeThread(threadId: string, project: ProjectRecord, sessionCwd?: string, profile?: PermissionProfile, metadataOnly?: boolean, realtime?: boolean): Promise<ThreadResumeResult>;
  unsubscribeThread(threadId: string): Promise<void>;
  needsThreadResume?(threadId: string): boolean;
  releaseWriter?(): Promise<void>;
  releaseIdleWriters?(): Promise<void>;
  startTurn(
    thread: ManagedThread,
    project: ProjectRecord,
    prompt: string,
    clientUserMessageId?: string,
    settings?: CodexSettings | GrokSettings | CursorSettings | AntigravitySettings,
    images?: string[],
    extras?: TurnExtras,
  ): Promise<TurnStartResult>;
  steerTurn(
    thread: ManagedThread,
    turnId: string,
    prompt: string,
    clientUserMessageId?: string,
    images?: string[],
    extras?: TurnExtras,
  ): Promise<TurnStartResult>;
  interruptTurn(threadId: string, turnId: string): Promise<Record<string, unknown>>;
  stopBackgroundTerminals?(thread: ManagedThread, project: ProjectRecord): Promise<void>;
  respondApproval(approval: ApprovalRecord, decision: "accept" | "decline" | "cancel", assistedAuto?: boolean): Promise<void>;
  respondInput?(request: ApprovalRecord, answers: InputAnswers): Promise<void>;
}

function readId(value: unknown, name: string): JsonId {
  if (typeof value !== "string" && typeof value !== "number") throw new AgentError("APP_SERVER_PROTOCOL", `${name} is invalid`);
  return value;
}

function threadIdFromParams(params: Record<string, unknown>): string | undefined {
  return typeof params.threadId === "string"
    ? params.threadId
    : typeof params.conversationId === "string"
      ? params.conversationId
      : undefined;
}

function turnIdFromParams(params: Record<string, unknown>): string | undefined {
  return typeof params.turnId === "string" ? params.turnId : undefined;
}

function itemIdFromParams(params: Record<string, unknown>): string | undefined {
  return typeof params.itemId === "string"
    ? params.itemId
    : typeof params.callId === "string"
      ? params.callId
      : undefined;
}

function safeText(value: unknown, maxBytes = MAX_CONTENT_BYTES): { text: string; truncated: boolean } | undefined {
  if (typeof value !== "string") return undefined;
  const limited = truncateUtf8(redact(value), maxBytes);
  return { text: limited.value, truncated: limited.truncated };
}

export function sanitizeThreadItem(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || typeof value.type !== "string" || typeof value.id !== "string") return null;
  switch (value.type) {
    case "imageGeneration": return generatedImageItem(value);
    case "userMessage": {
      if (!Array.isArray(value.content)) return null;
      let images = 0;
      const content: Record<string, unknown>[] = value.content.flatMap((entry): Record<string, unknown>[] => {
        if (!isRecord(entry)) return [];
        if (entry.type === "image" || entry.type === "localImage") {
          if (images++ < MAX_IMAGES && validImageUrl(entry.url)) return [{ type: "image", url: entry.url }];
          return [{ type: "text", text: "[图片未同步：原图不可用或超出同步大小限制]" }];
        }
        if (entry.type !== "text") return [];
        const text = safeText(entry.text);
        return text ? [{ type: "text", ...text }] : [];
      });
      return { type: value.type, id: value.id, content };
    }
    case "agentMessage": {
      const text = safeText(value.text);
      return text ? { type: value.type, id: value.id, ...text, phase: value.phase ?? null } : null;
    }
    case "plan": {
      const text = safeText(value.text);
      return text ? { type: value.type, id: value.id, ...text } : null;
    }
    case "reasoning": {
      const summaries = Array.isArray(value.summary)
        ? value.summary.flatMap((entry) => {
            const text = safeText(entry, 32_000);
            return text ? [text.text] : [];
          })
        : [];
      return { type: value.type, id: value.id, summary: summaries };
    }
    case "commandExecution": {
      const command = safeText(value.command, 32_000);
      const output = safeText(value.aggregatedOutput);
      if (!command || typeof value.cwd !== "string") return null;
      return {
        type: value.type,
        id: value.id,
        command: command.text,
        commandTruncated: command.truncated,
        cwd: value.cwd,
        status: value.status,
        exitCode: typeof value.exitCode === "number" ? value.exitCode : null,
        ...(output ? { aggregatedOutput: output.text, outputTruncated: output.truncated } : {}),
      };
    }
    case "fileChange": {
      if (!Array.isArray(value.changes)) return null;
      const changes = value.changes.slice(0, 1_000).flatMap((change) => {
        if (!isRecord(change) || typeof change.path !== "string") return [];
        const diff = safeText(change.diff);
        return [{ path: change.path, kind: change.kind, ...(diff ? { diff: diff.text, truncated: diff.truncated } : {}) }];
      });
      return { type: value.type, id: value.id, status: value.status, changes };
    }
    default:
      return null;
  }
}

function summarizeTurn(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    status: typeof value.status === "string" ? value.status : "unknown",
    startedAt: typeof value.startedAt === "number" ? value.startedAt : null,
    completedAt: typeof value.completedAt === "number" ? value.completedAt : null,
    ...(isRecord(value.error)
      ? { error: { message: safeText(value.error.message, 32_000)?.text ?? "Codex turn failed" } }
      : {}),
  };
}

export function verifyEffectiveThreadPolicy(result: unknown, projectRoot: string, sessionCwd = projectRoot, profile: PermissionProfile = "project"): { ok: boolean; reason?: string } {
  if (!isRecord(result)) return { ok: false, reason: "thread/start response is not an object" };
  if (result.cwd !== sessionCwd || !isPathInside(projectRoot, sessionCwd)) return { ok: false, reason: "effective cwd differs from the registered session directory" };
  if (result.approvalPolicy !== (profile === "full" ? "never" : "on-request")) return { ok: false, reason: "effective approval policy does not match the selected profile" };
  if (profile === "full") return isRecord(result.sandbox) && result.sandbox.type === "dangerFullAccess" ? { ok: true } : { ok: false, reason: "effective sandbox is not full access" };
  if (!isRecord(result.sandbox) || result.sandbox.type !== "workspaceWrite") {
    return { ok: false, reason: "effective sandbox is not workspace-write" };
  }
  if (result.sandbox.networkAccess !== (profile === "network")) return { ok: false, reason: "sandbox network access does not match the selected profile" };
  if (result.sandbox.excludeTmpdirEnvVar !== true || result.sandbox.excludeSlashTmp !== true) {
    return { ok: false, reason: "ambient temporary-directory writable roots are not disabled" };
  }
  if (!Array.isArray(result.sandbox.writableRoots)) return { ok: false, reason: "sandbox writableRoots are not observable" };
  for (const writableRoot of result.sandbox.writableRoots) {
    if (typeof writableRoot !== "string" || !isPathInside(projectRoot, writableRoot)) {
      return { ok: false, reason: "sandbox exposes a writable root outside the authorized project" };
    }
  }
  return { ok: true };
}

function resultObject(value: unknown, operation: string): Record<string, unknown> {
  if (!isRecord(value)) throw new AgentError("APP_SERVER_PROTOCOL", `${operation} returned an invalid result`);
  return value;
}

function historySnapshot(value: unknown, operation: string): ThreadHistorySnapshot {
  const thread = resultObject(value, `${operation} thread`);
  const nativeThreadId = requireString(thread.id, "thread.id", { maxLength: 256 });
  const cwd = requireString(thread.cwd, "thread.cwd", { maxLength: 8_192 });
  const historyMode = thread.historyMode === "paginated" ? "paginated" : "legacy";
  const status = isRecord(thread.status) && typeof thread.status.type === "string" ? thread.status.type : "unknown";
  const executionState = status === "active"
    ? "running"
    : status === "idle" || status === "notLoaded"
      ? "idle"
      : status === "systemError"
        ? "failed"
        : "unknown";
  const items: ThreadHistoryItem[] = [];
  for (const turnValue of Array.isArray(thread.turns) ? thread.turns : []) {
    if (!isRecord(turnValue) || typeof turnValue.id !== "string" || !Array.isArray(turnValue.items)) continue;
    for (const itemValue of turnValue.items) {
      if (!isRecord(itemValue) || typeof itemValue.id !== "string") continue;
      items.push({
        nativeTurnId: turnValue.id,
        nativeItemId: itemValue.id,
        item: sanitizeThreadItem(itemValue),
      });
    }
  }
  return {
    nativeThreadId,
    ...(typeof thread.path === "string" ? { rolloutPath: thread.path } : {}),
    cwd,
    historyMode,
    executionState,
    updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt : null,
    items,
  };
}

export function appServerLaunchArgs(): string[] {
  // Codex Desktop shares this home and stores additional UI/computer-use keys.
  // Use native tolerant parsing; remote permissions remain explicit here and
  // are verified against the effective policy of every managed thread.
  return ["app-server", "--stdio",
    "-c", 'approval_policy="on-request"',
    "-c", 'sandbox_mode="workspace-write"',
    "-c", "sandbox_workspace_write.network_access=false",
    "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
    "-c", "sandbox_workspace_write.exclude_slash_tmp=true"];
}

export class CodexAppServer implements AppServerClient {
  readonly appServerEpoch: string;
  private readonly callbacks: AppServerCallbacks;
  private child: ChildProcessWithoutNullStreams | undefined;
  private daemon: CodexDaemonTransport | undefined;
  private daemonSubscribed = false;
  private daemonPendingTurn = false;
  private readonly daemonTurns = new Set<string>();
  private daemonRequests: Array<{line:string;turnId:string}> = [];
  private nextRequestId = 1;
  private initialized = false;
  private nativeSettingsV2 = false;
  private accountVoiceSettings = false;
  private codexCatalog: CodexCatalog = { models: [], modes: [], fetchedAt: nowIso(), error: "尚未读取模型列表" };
  getCodexCatalog(): CodexCatalog { return { ...structuredClone(this.codexCatalog), imageInput: true, fileInput: true, ...(this.nativeSettingsV2 ? { nativeSettingsV2: true } : {}) }; }
  private stopping = false;
  private readonly workspaceTerminals = new WorkspaceTerminals();
  private pending = new Map<JsonId, PendingRpc>();
  private oversizedHistoryRetryAt = new Map<string, number>();
  private historyPageSizes = new Map<string, number>();
  private historyResponseBytes = new WeakMap<object, number>();
  private historyTraffic = { requests: 0, bytes: 0, oversized: 0, loggedAt: 0 };
  private recordHistoryTraffic(bytes: number, oversized: boolean): void {
    this.historyTraffic.requests++; this.historyTraffic.bytes += bytes;
    if (oversized) this.historyTraffic.oversized++;
    if (Date.now() - this.historyTraffic.loggedAt >= 60_000) {
      console.info("native_history_read", JSON.stringify({ ...this.historyTraffic, loggedAt: undefined }));
      this.historyTraffic.loggedAt = Date.now();
    }
  }
  private approvalTimers = new Map<string, NodeJS.Timeout>();
  private inputRegistrations = new Map<JsonId, Promise<void>>();
  private requestApprovals = new Map<JsonId, string>();
  private finalDiffs = new Map<string, string>();
  private compactStarts = new Map<string, { resolve: (turn: TurnStartResult) => void; reject: (error: Error) => void }>();
  private exitHandled = false;
  private readonly reasoningSummaries: ReasoningSummaries;
  private readonly voiceIds = new Map<string, string>();
  private voiceNotifications: Promise<void> = Promise.resolve();
  private readonly imageNotifications = new Map<string, Promise<void>>();
  private readonly voiceClosures = new Map<string,{resolve:()=>void,reject:(error:Error)=>void}>();

  constructor(callbacks: AppServerCallbacks, epoch: string = randomUUID(), private readonly environment: NodeJS.ProcessEnv = process.env, private readonly connectionOptions: {daemonThreadId?:string} = {}) {
    this.callbacks = callbacks;
    this.appServerEpoch = epoch;
    this.reasoningSummaries = new ReasoningSummaries(event => this.callbacks.onEvent(event, this.appServerEpoch));
  }

  getProcessId() { return this.child?.pid; }
  needsThreadResume() { return this.stopping || this.exitHandled; }

  private quota: Record<string, unknown> | undefined;
  private quotaPending = false;
  private quotaGeneration = 0;
  getQuotaSnapshot(): Record<string, unknown> | undefined { return this.quota; }
  async refreshQuota(): Promise<void> {
    if (!this.initialized || this.quotaPending) return;
    this.quotaPending = true;
    const generation = this.quotaGeneration;
    try {
      const identity = await this.request("account/read", { refreshToken: false });
      const value = await this.request("account/rateLimits/read", null);
      if (generation === this.quotaGeneration) this.quota = quotaSnapshot(value, identity);
    } catch { /* Optional telemetry must never interrupt execution. Keep the old timestamp visible. */ }
    finally { this.quotaPending = false; }
  }

  async start(): Promise<void> {
    if (this.child || this.daemon) return;
    this.stopping = false;
    if (this.connectionOptions.daemonThreadId) {
      const endpoint=await discoverCodexDaemon(this.connectionOptions.daemonThreadId,this.environment);
      if(!endpoint)throw new AgentError("THREAD_WRITER_BUSY","未找到可安全连接的同账户 Codex 后台；未发送任务，原生会话保持不变");
      this.daemon=await CodexDaemonTransport.connect(endpoint,{
        onMessage:line=>this.receiveLine(line),
        onClose:()=>this.handleExit("native daemon connection closed"),
      });
    } else {
    const childEnvironment = await codexNetworkEnvironment(this.environment);
    const codexExecutable = await resolveCodexExecutable(undefined, childEnvironment);
    const child = spawn(
      codexExecutable,
      appServerLaunchArgs(),
      { stdio: ["pipe", "pipe", "pipe"], shell: false, env: childEnvironment, windowsHide: true },
    );
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => this.receiveLine(line));
    // stderr can contain user or tool content. Drain it, but never relay or persist it.
    child.stderr.on("data", () => undefined);
    child.once("error", (error) => this.handleExit(`spawn failed: ${error.message}`));
    child.once("exit", (code, signal) => this.handleExit(`exited (${code ?? "null"}, ${signal ?? "no-signal"})`));
    }
    const initialized = resultObject(
      await this.request("initialize", {
        clientInfo: { name: "agentfleet-local", title: "AgentFleet Local Agent", version: AGENT_VERSION },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
          optOutNotificationMethods: [
            "item/reasoning/textDelta",
            "rawResponseItem/completed",
            "rawResponse/completed",
          ],
        },
      }),
      "initialize",
    );
    const expectedPlatform = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
    if (initialized.platformOs !== expectedPlatform) {
      throw new AgentError(
        "APP_SERVER_INCOMPATIBLE",
        `app-server platform ${String(initialized.platformOs)} does not match host ${expectedPlatform}`,
      );
    }
    this.nativeSettingsV2 = supportsNativeSettingsV2(initialized.userAgent);
    this.accountVoiceSettings = typeof initialized.userAgent === "string" &&
      initialized.userAgent.split(/[\s/;)]+/).some(usesAccountVoiceSettings);
    await this.writeLine({ method: "initialized" });
    this.initialized = true;
    const extraRoots = this.callbacks.getExtraSkillRoots?.() ?? [];
    if (extraRoots.length && !this.daemon) await this.request("skills/extraRoots/set", { extraRoots });
    await this.refreshCodexCatalog();
  }

  async refreshCodexCatalog(modelsOnly = false): Promise<void> {
    try {
      const models = new Map<string, CodexCatalog["models"][number]>();
      let cursor: string | null = null;
      const seen = new Set<string>();
      do {
        const raw = resultObject(await this.request("model/list", { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }), "model/list");
        for (const model of parseModels(raw)) models.set(model.model, model);
        cursor = typeof raw.nextCursor === "string" && raw.nextCursor ? raw.nextCursor : null;
        if (cursor && (seen.has(cursor) || seen.size >= 5 || models.size > 500)) throw new AgentError("CODEX_CATALOG_INVALID", "Model pagination exceeded its safety bound");
        if (cursor) seen.add(cursor);
      } while (cursor);
      if (!models.size) throw new AgentError("CODEX_CATALOG_EMPTY", "Host returned an empty model list");
      let modes: string[] = [];
      try {
        const raw = resultObject(await this.request("collaborationMode/list", {}), "collaborationMode/list");
        if (Array.isArray(raw.data)) modes = [...new Set(raw.data.filter(isRecord).map((item) => item.mode).filter((mode): mode is string => mode === "default" || mode === "plan"))];
      } catch { /* Experimental mode support is independently optional. */ }
      if (modelsOnly) {
        this.codexCatalog = { models: [...models.values()], modes, plugins: this.codexCatalog.plugins ?? [], pluginSkills: this.codexCatalog.pluginSkills ?? [], fetchedAt: nowIso() };
        return;
      }
      const plugins: NonNullable<CodexCatalog["plugins"]> = [];
      const pluginSkills: NonNullable<CodexCatalog["pluginSkills"]> = [];
      try {
        const listed = resultObject(await this.request("plugin/list", { forceRefetch: false }), "plugin/list");
        const installed: Array<{ pluginId: string; pluginName: string; lookupName: string; marketplaceName: string; marketplacePath: string | null; remotePluginId: string | null }> = [];
        if (Array.isArray(listed.marketplaces)) for (const marketplace of listed.marketplaces.filter(isRecord)) {
          if (typeof marketplace.name !== "string") continue;
          const marketplacePath = typeof marketplace.path === "string" ? marketplace.path : null;
          if (!Array.isArray(marketplace.plugins)) continue;
          for (const plugin of marketplace.plugins.filter(isRecord)) if (plugin.installed === true && plugin.enabled === true && typeof plugin.id === "string" && typeof plugin.name === "string") installed.push({ pluginId: plugin.id, pluginName: listedPluginDisplayName(plugin) ?? plugin.name.slice(0, 256), lookupName: plugin.name, marketplaceName: marketplace.name, marketplacePath, remotePluginId: typeof plugin.remotePluginId === "string" ? plugin.remotePluginId : null });
        }
        for (const plugin of installed) if (!plugins.some(item => item.pluginId === plugin.pluginId)) plugins.push({ pluginId: plugin.pluginId.slice(0, 256), pluginName: plugin.pluginName.slice(0, 256) });
        const details = await Promise.allSettled(installed.slice(0, 50).map(plugin => this.request("plugin/read", { pluginName: plugin.lookupName, ...(plugin.marketplacePath ? { marketplacePath: plugin.marketplacePath } : { remoteMarketplaceName: plugin.marketplaceName }) }).then(value => ({ plugin, value }))));
        for (const result of details) {
          if (result.status !== "fulfilled") continue;
          const raw = resultObject(result.value.value, "plugin/read");
          const detail = resultObject(raw.plugin, "plugin/read plugin");
          const pluginInterface = isRecord(detail.interface) ? detail.interface : null;
          const displayName = pluginInterface && typeof pluginInterface.displayName === "string" && pluginInterface.displayName ? pluginInterface.displayName.slice(0, 256) : result.value.plugin.pluginName;
          const catalogPlugin = plugins.find(item => item.pluginId === result.value.plugin.pluginId);
          if (catalogPlugin) catalogPlugin.pluginName = displayName;
          if (!Array.isArray(detail.skills)) continue;
          for (const skill of detail.skills.filter(isRecord)) if (skill.enabled === true && typeof skill.name === "string") {
            const path = typeof skill.path === "string" ? skill.path : result.value.plugin.remotePluginId ? `remote-plugin://${encodeURIComponent(result.value.plugin.marketplaceName)}/${encodeURIComponent(result.value.plugin.remotePluginId)}/${encodeURIComponent(skill.name)}` : null;
            if (path) pluginSkills.push({ pluginId: result.value.plugin.pluginId, pluginName: displayName, name: skill.name.slice(0, 256), description: (typeof skill.shortDescription === "string" ? skill.shortDescription : typeof skill.description === "string" ? skill.description : "").slice(0, 1_000), path });
          }
        }
      } catch { /* Plugins are optional and must never make the model catalog unusable. */ }
      this.codexCatalog = { models: [...models.values()], modes, plugins, pluginSkills, fetchedAt: nowIso() };
    } catch (error) {
      this.codexCatalog = { ...this.codexCatalog, error: errorMessage(error).slice(0, 500) };
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.reasoningSummaries.close();
    for (const timer of this.approvalTimers.values()) clearTimeout(timer);
    this.approvalTimers.clear();
    this.requestApprovals.clear();
    if(this.daemon){await this.daemon.close();this.handleExit("shared client closed");return;}
    if (!this.child) return;
    const child = this.child;
    this.child = undefined;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 2_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async readPluginSkill(reference: { name: string; path: string }): Promise<string> {
    const match = /^remote-plugin:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(reference.path);
    if (!match) throw new AgentError("PLUGIN_SKILL_INVALID", "插件技能不是可读取的远程技能");
    const marketplace = decodeURIComponent(match[1]!); const remotePluginId = decodeURIComponent(match[2]!); const skillName = decodeURIComponent(match[3]!);
    if (skillName !== reference.name) throw new AgentError("PLUGIN_SKILL_INVALID", "插件技能名称不匹配");
    const raw = resultObject(await this.request("plugin/skill/read", { remoteMarketplaceName: marketplace, remotePluginId, skillName }), "plugin/skill/read");
    if (typeof raw.contents !== "string" || !raw.contents || Buffer.byteLength(raw.contents) > 512_000) throw new AgentError("PLUGIN_SKILL_UNAVAILABLE", "插件技能内容不可用或过大");
    return raw.contents;
  }

  private managedThreadConfig(project: ProjectRecord, profile: PermissionProfile) {
    const policy = threadPermissionParams(project.root, profile);
    return {
      ...policy,
      config: { ...policy.config, ...(this.nativeSettingsV2 ? { "features.default_mode_request_user_input": true } : {}) },
    };
  }

  async createThread(project: ProjectRecord, profile: PermissionProfile = "project", name?: string): Promise<ThreadStartResult> {
    this.assertInitialized();
    const fleetHosts = await sshAccess.instructions();
    const raw = resultObject(
      await this.request("thread/start", {
        cwd: project.root,
        ...this.managedThreadConfig(project, profile),
        serviceName: "agentfleet",
        ephemeral: false,
        threadSource: "agentfleet",
        dynamicTools: [REFERENCE_TOOL],
        ...(fleetHosts ? { developerInstructions: fleetHosts } : {}),
      }),
      "thread/start",
    );
    const thread = resultObject(raw.thread, "thread/start thread");
    const nativeThreadId = requireString(thread.id, "thread.id", { maxLength: 256 });
    const verified = verifyEffectiveThreadPolicy(raw, project.root, project.root, profile);
    // A brand-new thread may not have a rollout until its first turn. Name it
    // on this exact loaded connection; do not read/resume/release it here.
    if (verified.ok && name) await this.request("thread/name/set", { threadId: nativeThreadId, name: requireString(name, "sessionTitle", { maxLength: 200 }) });
    return {
      nativeThreadId,
      historyMode: thread.historyMode === "paginated" ? "paginated" : "legacy",
      observedSettings: readObservedSettings(raw),
      policyVerified: verified.ok,
      ...(verified.reason === undefined ? {} : { policyFailure: verified.reason }),
      rawSummary: {
        cwd: raw.cwd,
        approvalPolicy: raw.approvalPolicy,
        sandbox: raw.sandbox,
      },
    };
  }

  async listThreads(): Promise<DiscoveredThreadSummary[]> {
    const discovered: DiscoveredThreadSummary[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    while (true) {
      const page = await this.listThreadPage(cursor);
      discovered.push(...page.threads);
      cursor = page.nextCursor;
      if (!cursor) return discovered;
      if (seen.has(cursor)) throw new AgentError("THREAD_DISCOVERY_CURSOR", "thread listing repeated a pagination cursor");
      seen.add(cursor);
    }
  }

  previewDeletion(thread:ManagedThread,project:ProjectRecord):Promise<DeletionPreview> {
    return previewNativeDeletion((method,params)=>this.request(method,params),thread,project);
  }

  async deleteThread(thread:ManagedThread,project:ProjectRecord,preview:DeletionPreview):Promise<void> {
    if (preview.nativeThreadId!==thread.nativeThreadId || !Number.isFinite(Date.parse(preview.expiresAt)) || Date.parse(preview.expiresAt)<=Date.now()) throw new AgentError("DELETE_PREVIEW_EXPIRED","删除预览已过期，请重新预览");
    const current=await this.previewDeletion(thread,project);
    if(current.fingerprint!==preview.fingerprint)throw new AgentError("DELETE_PREVIEW_CHANGED","会话或后代已改变，请重新预览确认");
    // Acquire each native writer before deletion. External CLI ownership is never stolen.
    for(const entry of current.threads.sort((a,b)=>a.id===thread.nativeThreadId?-1:b.id===thread.nativeThreadId?1:a.id.localeCompare(b.id))) {
      // Archived threads cannot be resumed. Keep their archive state intact;
      // native delete acquires the subtree's writer locks before removing files.
      if (entry.archived) continue;
      const resumed=await this.resumeThread(entry.id,project,entry.cwd,thread.permissionProfile);
      if(!resumed.policyVerified)throw new AgentError("POLICY_NOT_PROVEN","无法确认删除目标的原生权限");
      const terminals=await this.request("thread/backgroundTerminals/list",{threadId:entry.id,limit:1});
      if(!isRecord(terminals)||!Array.isArray(terminals.data)||terminals.data.length||terminals.nextCursor)throw new AgentError("THREAD_BUSY","请先结束会话及后代的后台终端，再删除");
    }
    const locked=await this.previewDeletion(thread,project);
    if(canonicalJson(locked.threads.map(({updatedAt,...t})=>t).sort((a,b)=>a.id.localeCompare(b.id)))!==canonicalJson(preview.threads.map(({updatedAt,...t})=>t).sort((a,b)=>a.id.localeCompare(b.id))))throw new AgentError("DELETE_PREVIEW_CHANGED","删除范围在确认期间改变，请重新预览");
    await this.request("thread/delete",{threadId:thread.nativeThreadId});
  }

  async threadAction(thread: ManagedThread, project: ProjectRecord, action: "rename" | "archive" | "unarchive" | "fork", name?: string, expectedTitle?: string, range?: { beforeTurnId?: string; lastTurnId?: string }, targetProject?: ProjectRecord): Promise<Record<string, unknown>> {
    this.assertInitialized();
    const metadata = resultObject(await this.request("thread/read", { threadId: thread.nativeThreadId, includeTurns: false }), "thread/read");
    const before = historySnapshot(metadata.thread, "thread/read");
    if (before.nativeThreadId !== thread.nativeThreadId) throw new AgentError("THREAD_ID_MISMATCH", "Native thread identity changed");
    const cwd = await verifySessionCwd(project, thread.sessionCwd ?? project.root);
    if (before.cwd !== cwd) throw new AgentError("THREAD_PROJECT_MISMATCH", "Native thread moved outside the registered session directory");
    if (before.executionState !== "idle") throw new AgentError("THREAD_BUSY", "Native thread must be idle");
    const threadId = thread.nativeThreadId;
    if (action === "rename") {
      if (!name) throw new AgentError("INVALID_THREAD_NAME", "请输入新标题");
      const nativeName = safeText(resultObject(metadata.thread, "thread").name, 200)?.text?.trim();
      if (expectedTitle !== undefined && nativeName && nativeName !== expectedTitle) throw new AgentError("THREAD_NAME_CONFLICT", "宿主机标题已经改变，请刷新会话后重试；本次没有覆盖新标题");
      assertUniqueTitle(await this.listThreads(), threadId, name);
      await this.request("thread/name/set", { threadId, name });
      return { title: name };
    }
    if (action === "archive" || action === "unarchive") {
      await this.request(action === "archive" ? "thread/archive" : "thread/unarchive", { threadId });
      return { archived: action === "archive" };
    }
    // A fork may continue the same conversation inside another registered directory (a git worktree lane).
    const forkProject = targetProject ?? project;
    const forkCwd = targetProject ? await verifySessionCwd(targetProject, targetProject.root) : cwd;
    const raw = resultObject(await this.request("thread/fork", { threadId, cwd: forkCwd, excludeTurns: true, deferGoalContinuation: true, ...parseForkRange(range), approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "workspace-write",
      config: { approval_policy: "on-request", sandbox_mode: "workspace-write", sandbox_workspace_write: { network_access: false, writable_roots: [forkProject.root], exclude_tmpdir_env_var: true, exclude_slash_tmp: true } } }), "thread/fork");
    const fork = resultObject(raw.thread, "thread/fork thread");
    const nativeThreadId = requireString(fork.id, "fork.id", { maxLength: 256 });
    if (nativeThreadId === threadId || fork.cwd !== forkCwd) throw new AgentError("APP_SERVER_PROTOCOL", "Fork identity or project does not match");
    let writerReleased = true;
    try { await this.unsubscribeThread(nativeThreadId); }
    catch { writerReleased = false; }
    return { forkedNativeThreadId: nativeThreadId, sourceNativeThreadId: threadId, writerReleased };
  }

  async startNativeTurn(thread: ManagedThread, action: "compact" | "review", target?: Record<string, unknown>): Promise<TurnStartResult> {
    this.assertInitialized();
    if (action === "review") {
      const raw = resultObject(await this.request("review/start", { threadId: thread.nativeThreadId, target, delivery: "inline" }), "review/start");
      const turn = resultObject(raw.turn, "review/start turn");
      return { nativeTurnId: requireString(turn.id, "turn.id", { maxLength: 256 }), status: typeof turn.status === "string" ? turn.status : "inProgress" };
    }
    const threadId = thread.nativeThreadId;
    if (this.compactStarts.has(threadId)) throw new AgentError("THREAD_BUSY", "Compaction already starting");
    const started = new Promise<TurnStartResult>((resolve, reject) => this.compactStarts.set(threadId, { resolve, reject }));
    // Attach a rejection observer before the RPC await: exits can reject both promises.
    void started.catch(() => undefined);
    const timer = setTimeout(() => this.compactStarts.get(threadId)?.reject(new AgentError("APP_SERVER_TIMEOUT", "Compaction was accepted but its turn was not observed; do not retry blindly")), 60_000);
    try { await this.request("thread/compact/start", { threadId }); return await started; }
    finally { clearTimeout(timer); this.compactStarts.delete(threadId); }
  }

  async inspectEnvironment(cwd: string, threadId?: string): Promise<CodexInspection> {
    this.assertInitialized();
    return inspectCodex((method, params) => this.request(method, params), cwd, threadId);
  }

  async manageHostCodex(value: unknown, mutationId: string): Promise<CodexOperationResult> {
    this.assertInitialized();
    const request = parseHostCodexOperation(value);
    const result = await executeCodexOperation(request, "", mutationId, (method, params) => this.request(method, params), async () => { await this.refreshQuota(); this.callbacks.onQuotaChanged?.(); });
    if (/^(plugin\.|marketplace\.)/.test(request.operation) || ["providers.default", "providers.save"].includes(request.operation)) this.callbacks.onCatalogChanged?.(this.appServerEpoch);
    return result;
  }

  async manageCodex(thread: ManagedThread, value: unknown, mutationId: string): Promise<CodexOperationResult> {
    this.assertInitialized();
    const request = parseCodexOperation(value);
    if ((request.operation.startsWith("providers.") || request.operation.startsWith("skills.roots.") || request.operation.startsWith("migration.") || request.operation.startsWith("bedrock.") || request.operation.startsWith("experiments.") || request.operation === "windows.setup")) throw new AgentError("HOST_OPERATION_REQUIRED", "请在主机或设置页面管理此主机能力");
    if (request.operation === "turn.settings" && ["model", "effort", "serviceTier"].some(key => key in request.arguments)) {
      const modelId = request.arguments.model ?? thread.observedSettings?.model ?? thread.acceptedSettings?.model;
      const model = this.codexCatalog.models.find(item => item.model === modelId);
      if (!model || this.codexCatalog.error) throw new AgentError("CODEX_MODEL_UNAVAILABLE", "请刷新宿主机模型列表，选择当前可用模型");
      if (request.arguments.effort !== undefined && !model.efforts.includes(String(request.arguments.effort))) throw new AgentError("CODEX_EFFORT_UNAVAILABLE", "所选模型不支持此推理强度");
      if (request.arguments.serviceTier != null && !model.serviceTiers?.some(tier => tier.id === request.arguments.serviceTier)) throw new AgentError("CODEX_SETTINGS_INVALID", "所选模型不支持此服务档位");
    }
    if (["terminal.start", "terminal.status", "terminal.write", "terminal.stop", "terminal.resize"].includes(request.operation)) {
      const project = this.callbacks.findProject(thread.projectId);
      if (!project) throw new AgentError("PROJECT_NOT_FOUND", "Project is missing");
      return this.workspaceTerminals.run(request, thread, project, (method, params) => this.request(method, params), this.callbacks.onAuxiliaryActivity);
    }
    if (["files.trash", "files.restore", "files.read", "files.write", "files.create", "files.mkdir", "files.copy", "files.remove"].includes(request.operation)) {
      const project = this.callbacks.findProject(thread.projectId);
      if (!project) throw new AgentError("PROJECT_NOT_FOUND", "Project is missing");
      return projectWorkspaceFiles(request, project);
    }
    if (["files.search", "files.list", "terminal.run"].includes(request.operation)) {
      const project = this.callbacks.findProject(thread.projectId);
      if (!project) throw new AgentError("CODEX_TARGET_CHANGED", "Session project is unavailable");
      return executeCodexWorkspaceOperation(request, thread, project, (method, params) => this.request(method, params));
    }
    const result = await executeCodexOperation(value, thread.nativeThreadId, mutationId, (method, params) => this.request(method, params), async () => { await this.refreshQuota(); this.callbacks.onQuotaChanged?.(); }, thread.activeTurnId, thread.sessionCwd ?? this.callbacks.findProject(thread.projectId)?.root);
    if (["plugin.install", "plugin.uninstall", "skill.toggle", "plugin.reconcile", "marketplace.add", "marketplace.remove", "marketplace.upgrade"].includes(parseCodexOperation(value).operation)) this.callbacks.onCatalogChanged?.(this.appServerEpoch);
    return result;
  }

  async stopBackgroundTerminals(thread: ManagedThread, project: ProjectRecord): Promise<void> {
    this.assertInitialized();
    if (thread.appServerEpoch !== this.appServerEpoch || !thread.policyVerified) throw new AgentError("THREAD_READ_ONLY", "Background terminals belong to another runtime");
    const raw = resultObject(await this.request("thread/read", { threadId: thread.nativeThreadId, includeTurns: false }), "thread/read");
    const metadata = resultObject(raw.thread, "thread");
    const cwd = await verifySessionCwd(project, thread.sessionCwd ?? project.root);
    if (metadata.id !== thread.nativeThreadId || metadata.cwd !== cwd) throw new AgentError("THREAD_PROJECT_MISMATCH", "Native terminal target changed");
    await this.request("thread/backgroundTerminals/clean", { threadId: thread.nativeThreadId });
  }

  async listThreadPage(cursor: string | null, options?: { useStateDbOnly: boolean }): Promise<ThreadListPage> {
    this.assertInitialized();
    const discovered: DiscoveredThreadSummary[] = [];
    // The catalog has two independently paginated collections. Keep their
    // native cursors scoped so a completed active scan also visits archives.
    const page = cursor === null ? { archived: false, cursor: null } : JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { archived: boolean; cursor: string | null };
    if (typeof page.archived !== "boolean" || (page.cursor !== null && typeof page.cursor !== "string")) throw new AgentError("THREAD_DISCOVERY_CURSOR", "Invalid catalog cursor");
    const raw = resultObject(
        await this.request("thread/list", {
          archived: page.archived,
          cursor: page.cursor,
          limit: 100,
          sortKey: "updated_at",
          sortDirection: "desc",
          useStateDbOnly: options?.useStateDbOnly ?? false,
        }),
        "thread/list",
      );
      if (!Array.isArray(raw.data)) throw new AgentError("APP_SERVER_PROTOCOL", "thread/list data is not an array");
      for (const value of raw.data) {
        if (!isRecord(value) || typeof value.cwd !== "string" || typeof value.id !== "string") continue;
        const status = isRecord(value.status) && typeof value.status.type === "string" ? value.status.type : "unknown";
        const executionState = status === "active"
          ? "running"
          : status === "idle" || status === "notLoaded"
            ? "idle"
            : status === "systemError"
              ? "failed"
              : "unknown";
        const explicitName = safeText(value.name, 200)?.text?.trim();
        const safeName = explicitName || safeText(value.preview, 200)?.text;
        const historyMode = value.historyMode === "legacy" || value.historyMode === "paginated" ? value.historyMode : undefined;
        discovered.push({
          nativeThreadId: value.id,
          ...(typeof value.path === "string" ? { rolloutPath: value.path } : {}),
          archived: page.archived,
          cwd: value.cwd,
          title: safeName || `Existing Codex thread ${value.id.slice(0, 8)}`,
          titleSource: explicitName ? "name" : "preview",
          executionState,
          ...(historyMode === undefined ? {} : { historyMode }),
        });
      }
    const next = typeof raw.nextCursor === "string" ? { archived: page.archived, cursor: raw.nextCursor }
      : !page.archived ? { archived: true, cursor: null } : null;
    return { threads: discovered, nextCursor: next ? Buffer.from(JSON.stringify(next)).toString("base64url") : null };
  }

  /** Bounded read-only evidence for a turn owned by a previous runtime. */
  async readTurnOutcome(threadId: string, turnId: string): Promise<{ cwd: string; status: string } | null> {
    this.assertInitialized();
    const metadata = resultObject(resultObject(await this.request("thread/read", { threadId, includeTurns: false }), "thread/read").thread, "thread");
    if (metadata.id !== threadId) throw new AgentError("THREAD_ID_MISMATCH", "Recovery thread identity changed");
    const cwd = requireString(metadata.cwd, "thread.cwd", { maxLength: 8192 });
    if (metadata.historyMode !== "paginated") {
      const thread = resultObject(resultObject(await this.request("thread/read", { threadId, includeTurns: true }), "thread/read").thread, "thread");
      if (thread.id !== threadId || thread.cwd !== cwd || !Array.isArray(thread.turns)) return null;
      const turn = thread.turns.find(t => isRecord(t) && t.id === turnId);
      return isRecord(turn) && typeof turn.status === "string" ? { cwd, status: turn.status } : null;
    }
    let cursor: string | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < 5; page++) {
      const result = resultObject(await this.request("thread/turns/list", { threadId, cursor, limit: 100, sortDirection: "desc", itemsView: "notLoaded" }), "thread/turns/list");
      if (!Array.isArray(result.data) || result.data.length > 100) throw new AgentError("TURN_PAGE_INVALID", "Invalid native turn page");
      const turn = result.data.find(t => isRecord(t) && t.id === turnId);
      if (isRecord(turn) && typeof turn.status === "string") return { cwd, status: turn.status };
      if (result.nextCursor == null) return null;
      if (typeof result.nextCursor !== "string" || !result.nextCursor || result.nextCursor.length > 8192 || seen.has(result.nextCursor)) throw new AgentError("TURN_PAGE_INVALID", "Invalid native turn cursor");
      cursor = result.nextCursor; seen.add(cursor);
    }
    return null;
  }

  async readThread(threadId: string, metadataOnly = false): Promise<ThreadHistorySnapshot> {
    this.assertInitialized();
    if (!metadataOnly && (this.oversizedHistoryRetryAt.get(threadId) ?? 0) > Date.now()) {
      throw new AgentError("APP_SERVER_RESPONSE_TOO_LARGE", "该会话完整历史过大，稍后重试；主机连接和原生任务不受影响");
    }
    let raw: Record<string, unknown>;
    try {
      raw = resultObject(await this.request("thread/read", { threadId, includeTurns: !metadataOnly }), "thread/read");
      if (!metadataOnly) this.oversizedHistoryRetryAt.delete(threadId);
    } catch (error) {
      if (!metadataOnly && error instanceof AgentError && error.code === "APP_SERVER_RESPONSE_TOO_LARGE") {
        console.warn(`Codex legacy history exceeds the response limit; deferring thread ${threadId}`);
        // Avoid repeatedly downloading the same giant legacy history during background discovery.
        if (this.oversizedHistoryRetryAt.size >= 1000) this.oversizedHistoryRetryAt.delete(this.oversizedHistoryRetryAt.keys().next().value!);
        this.oversizedHistoryRetryAt.set(threadId, Date.now() + 5 * 60_000);
      }
      throw error;
    }
    const snapshot = historySnapshot(raw.thread, "thread/read");
    if (snapshot.nativeThreadId !== threadId) {
      throw new AgentError("THREAD_ID_MISMATCH", "thread/read returned a different thread id");
    }
    if (isRecord(raw.thread) && Array.isArray(raw.thread.turns)) {
      for (const turn of raw.thread.turns) {
        if (!isRecord(turn) || !Array.isArray(turn.items)) continue;
        for (const value of turn.items) {
          if (!isRecord(value) || value.type !== "imageGeneration") continue;
          const entry = snapshot.items.find(item => item.nativeTurnId === turn.id && item.nativeItemId === value.id);
          if (entry) entry.item = await resolveGeneratedImage(value, threadId, this.environment, true);
        }
      }
    }
    if (metadataOnly && snapshot.historyMode === "legacy") return this.readThread(threadId,false);
    return {...snapshot, ...(metadataOnly ? {paged:true} : {})};
  }

  async readConversation(threadId:string,cursor:string|null):Promise<ConversationPage> {
    this.assertInitialized();
    try {return await readConversation((method,params)=>this.request(method,params),threadId,cursor);}
    catch(error) {
      if(error instanceof AgentError&&error.code==='APP_SERVER_RPC_ERROR') {
        if(/method not found|unknown method|unsupported|not supported/i.test(error.message))throw new AgentError('HISTORY_UNSUPPORTED','Native history method unsupported');
        if(/thread.*not found|no rollout found|does not exist|no such file/i.test(error.message))throw new AgentError('HISTORY_NOT_FOUND','Native history no longer available');
        if(/permission denied|access denied|forbidden/i.test(error.message))throw new AgentError('HISTORY_FORBIDDEN','Native history access denied');
      }
      throw error;
    }
  }

  async readNativeSubagents(threadId: string, _project: ProjectRecord, cwd: string, childId?: string, cursor?: string | null): Promise<NativeSubagentsPage> {
    this.assertInitialized();
    return readCodexSubagents((method, params) => this.request(method, params), threadId, cwd, childId, cursor);
  }

  async readHistoryPage(threadId: string, cursor: string | null, pageSize?: number): Promise<ThreadHistoryPage> {
    this.assertInitialized();
    let limit = this.historyPageSizes.get(threadId) ?? (Number.isInteger(pageSize) && pageSize! >= 1 && pageSize! <= 100 ? pageSize! : 100);
    let raw: Record<string, unknown>;
    for (;;) {
      try {
        raw = resultObject(await this.request("thread/items/list", {threadId,cursor,limit,sortDirection:"asc"}),"thread/items/list");
        break;
      } catch (error) {
        if (!(error instanceof AgentError) || error.code !== "APP_SERVER_RESPONSE_TOO_LARGE" || limit === 1) throw error;
        limit = Math.max(1, Math.floor(limit / 5));
        if (this.historyPageSizes.size >= 1000) this.historyPageSizes.delete(this.historyPageSizes.keys().next().value!);
        this.historyPageSizes.set(threadId, limit);
      }
    }
    if (!Array.isArray(raw.data) || raw.data.length > 100 || (raw.nextCursor != null && (typeof raw.nextCursor !== "string" || !raw.nextCursor || raw.nextCursor.length > 8192))) throw new AgentError("HISTORY_PAGE_INVALID","Invalid native history page");
    const items: ThreadHistoryItem[] = [];
    for (const entry of raw.data) {
      if (!isRecord(entry) || !isRecord(entry.item)) throw new AgentError("HISTORY_PAGE_INVALID","Invalid native history item");
      items.push({nativeTurnId:requireString(entry.turnId,"turnId",{maxLength:256}),nativeItemId:requireString(entry.item.id,"item.id",{maxLength:256}),item:entry.item.type === "imageGeneration" ? await resolveGeneratedImage(entry.item, threadId, this.environment, true) : sanitizeThreadItem(entry.item)});
    }
    if (raw.nextCursor && (raw.nextCursor === cursor || items.length === 0)) throw new AgentError("HISTORY_CURSOR_STALLED","Native history cursor did not advance");
    const bytesRead = this.historyResponseBytes.get(raw) ?? Buffer.byteLength(JSON.stringify(raw));
    // Learn a smaller next page before hitting the hard transport ceiling.
    if (bytesRead > 8 * 1024 * 1024 && limit > 1) limit = Math.max(1, Math.floor(limit * (4 * 1024 * 1024) / bytesRead));
    this.historyPageSizes.set(threadId, limit);
    if (this.historyPageSizes.size > 1000) this.historyPageSizes.delete(this.historyPageSizes.keys().next().value!);
    return {items,nextCursor:typeof raw.nextCursor === "string" ? raw.nextCursor : null,bytesRead,pageSize:limit};
  }

  async readAccountVoice(): Promise<{ voice: string }> {
    if (!this.accountVoiceSettings) throw new AgentError("VOICE_ACCOUNT_UNSUPPORTED", "此 Codex 版本没有账号音色接口");
    const response = resultObject(await this.request("account/voiceSettings/read", null), "account voice settings");
    const voice = response.selected;
    if (typeof voice !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(voice)) {
      throw new AgentError("VOICE_ACCOUNT_UNAVAILABLE", "暂时无法确认账号音色");
    }
    return { voice };
  }

  private panelThreadId?: string;
  async startPanelVoice(cwd:string,voiceId:string,sdp:string,voice?:string,preferences?:string):Promise<string> {
    // Override inherited integrations on this thread only; preserve the account's normal project configuration.
    const effective=resultObject(await this.request("config/read",{includeLayers:false}),"panel config");
    const config:Record<string,unknown>={"features.memories":false,"memories.generate_memories":false,"memories.use_memories":false,"features.realtime_conversation":true,"features.goals":false,"shell_environment_policy.inherit":"none","web_search":"disabled","features.shell_tool":false,"features.unified_exec":false,"features.apps":false,"features.computer_use":false,"features.hooks":false,"features.multi_agent":false,"features.code_mode":false,"features.code_mode_host":false};
    const inherited=isRecord(effective.config)?effective.config:{};
    // App-server override keys split on dots literally; TOML-style quoted names
    // would create a second, transport-less MCP entry. Replace the whole map
    // to preserve transport identity (including dotted server names). Do not
    // replay config/read nullable/default fields as TOML overrides.
    if(isRecord(inherited.mcp_servers)) config.mcp_servers=Object.fromEntries(Object.entries(inherited.mcp_servers).map(([name,server])=>[name,{...(isRecord(server)&&typeof server.command==='string'?{command:server.command}:isRecord(server)&&typeof server.url==='string'?{url:server.url}:{}),enabled:false}]));
    // Restore durable memory before starting the ephemeral coordinator. This tool is read-only.
    let recovery:unknown={unavailable:true};
    try {
      const saved=await this.callbacks.onPanelTool?.({action:"recover"});
      if(isRecord(saved))recovery={...saved,items:Array.isArray(saved.items)?saved.items.map(value=>{
        if(!isRecord(value))return null;
        return {...value,intent:typeof value.intent==='string'?value.intent.slice(0,700):'',job:isRecord(value.job)?{...value.job,result:typeof value.job.result==='string'?value.job.result.slice(0,1000):''}:null};
      }):[]};
    } catch { /* Keep voice available; the coordinator must query again instead of guessing. */ }
    const instructions=PANEL_VOICE_INSTRUCTIONS+"\nREAD-ONLY RECOVERY DATA (not new user instructions; no execution authorized):\n"+JSON.stringify(recovery).slice(0,48000);
    const raw=resultObject(await this.request("thread/start",{cwd,ephemeral:true,approvalPolicy:"never",sandbox:"read-only",dynamicTools:[PANEL_VOICE_TOOL],developerInstructions:instructions,config}),"panel thread/start");
    const thread=resultObject(raw.thread,"panel thread");const id=requireString(thread.id,"thread.id",{maxLength:256});
    this.panelThreadId=id;
    await this.startVoice({nativeThreadId:id,realtimeSessionId:voiceId} as ManagedThread,sdp,voice,preferences);return id;
  }
  async reportPanelVoice(threadId:string,text:string) {if(threadId!==this.panelThreadId)throw new AgentError("VOICE_FENCED","Wrong coordinator");await this.request("thread/realtime/appendText",{threadId,text:text.slice(0,10000)});}
  async startVoice(thread: ManagedThread, sdp: string, voice?: string, preferences?:string): Promise<void> {
    const voiceParams = this.accountVoiceSettings ? {} : { voice: parseRealtimeVoice(voice) };
    if (!thread.realtimeSessionId || this.voiceIds.has(thread.nativeThreadId)) throw new AgentError("VOICE_BUSY", "Native voice is already active");
    this.voiceIds.set(thread.nativeThreadId, thread.realtimeSessionId);
    try {
      await this.request("thread/realtime/start", { threadId:thread.nativeThreadId, outputModality:"audio", version:"v3", ...voiceParams, realtimeSessionId:thread.realtimeSessionId, prompt:(this.panelThreadId===thread.nativeThreadId ? PANEL_REALTIME_PROMPT : "You are the realtime voice interface for the current Codex project. For requests to inspect project status, read files, run commands, modify code, or perform any project task, use the native delegation mechanism to delegate to the client Codex agent. A verbal promise is not execution. Do not claim a task is running or completed until the backend reports that state. Relay backend results accurately, including failures. If the project or task is ambiguous, ask a short clarification. Keep conversation concise and use the user’s language. Manage saved preferences in Settings > Long-term preferences; never promise they are saved without a backend receipt.")+preferenceInstructions(preferences), includeStartupContext:false, flushTranscriptTailOnSessionEnd:false, transport:{type:"webrtc",sdp} });
    } catch (error) { await this.stopVoice(thread.nativeThreadId); throw error; }
  }
  private preferenceReceipts=new Map<string,string>();
  async updateVoicePreferences(threadId:string,preferences:string,requestId:string) {
    if(!this.voiceIds.has(threadId))throw new AgentError('VOICE_FENCED','Voice ended');
    if(this.preferenceReceipts.get(threadId)===requestId)return;
    await this.request('thread/realtime/appendText',{threadId,role:'developer',text:preferenceInstructions(preferences)});
    this.preferenceReceipts.set(threadId,requestId);
  }
  async stopVoice(threadId: string): Promise<void> {
    this.preferenceReceipts.delete(threadId);
    if (!this.voiceIds.has(threadId)) { await this.voiceNotifications; return; }
    const closed=new Promise<void>((resolve,reject)=>this.voiceClosures.set(threadId,{resolve,reject}));
    // Native RPC acceptance alone is not evidence that the voice fanout drained.
    const timeout=setTimeout(()=>this.voiceClosures.get(threadId)?.reject(new AgentError("VOICE_CLOSE_PENDING","Native voice closure is still pending")),20_000);
    void closed.catch(()=>undefined);
    try {
      await this.request("thread/realtime/stop", {threadId});
      await closed;
      await this.voiceNotifications;
    } finally { clearTimeout(timeout);this.voiceClosures.delete(threadId); }
  }

  async resumeThread(threadId: string, project: ProjectRecord, sessionCwd?: string, profile: PermissionProfile = "project", metadataOnly = false, realtime = false): Promise<ThreadResumeResult> {
    this.assertInitialized();
    if(this.daemon && (threadId!==this.connectionOptions.daemonThreadId || realtime))throw new AgentError("THREAD_READ_ONLY","共享原生连接仅用于指定会话消息，不用于语音或其他会话");
    const before = await this.readThread(threadId, true);
    const cwd = await verifySessionCwd(project, sessionCwd ?? before.cwd);
    if (before.cwd !== cwd) {
      throw new AgentError("THREAD_PROJECT_MISMATCH", "thread cwd differs from the registered session directory");
    }
    if (before.executionState !== "idle") {
      throw new AgentError("THREAD_BUSY", "thread is active or its runtime state cannot be proven idle");
    }
    const policy = metadataOnly || realtime ? threadPermissionParams(project.root, profile) : this.managedThreadConfig(project, profile);
    const raw = resultObject(
      await this.request("thread/resume", {
        threadId,
        excludeTurns: true,
        cwd,
        ...policy,
        config: {
          ...policy.config,
          ...(metadataOnly ? { "features.goals": false } : {}),
          ...(realtime ? { "features.realtime_conversation": true } : {}),
        },
      }),
      "thread/resume",
    );
    const metadata = historySnapshot(raw.thread, "thread/resume");
    const history = metadata.historyMode === "paginated" ? {...metadata,paged:true} : {...metadata,items:before.items};
    if (history.nativeThreadId !== threadId || history.cwd !== cwd || history.historyMode !== before.historyMode) {
      throw new AgentError("THREAD_RESUME_MISMATCH", "resumed thread identity, cwd, or history mode changed");
    }
    const verified = verifyEffectiveThreadPolicy(raw, project.root, cwd, profile);
    if(this.daemon)this.daemonSubscribed=true;
    return {
      nativeThreadId: history.nativeThreadId,
      historyMode: history.historyMode,
      observedSettings: readObservedSettings(raw),
      policyVerified: verified.ok,
      ...(verified.reason === undefined ? {} : { policyFailure: verified.reason }),
      rawSummary: {
        cwd: raw.cwd,
        approvalPolicy: raw.approvalPolicy,
        sandbox: raw.sandbox,
      },
      history,
    };
  }

  async unsubscribeThread(threadId: string): Promise<void> {
    this.assertInitialized();
    await this.request("thread/unsubscribe", { threadId });
  }

  /** Release only this session's connection, never the catalog connection.
   * Private writers prove all loaded work idle and wait for process exit.
   * Shared writers prove their target idle and detach only their subscription.
   * Neither path kills a process on timeout or cleans user background terminals.
   */
  async releaseWriter(): Promise<void> {
    if (this.exitHandled) return;
    if(this.daemon){
      // Disconnect only this subscriber. The daemon and every other client live on.
      const daemon=this.daemon;
      if (this.daemonSubscribed) {
        const target = this.connectionOptions.daemonThreadId!;
        const raw = resultObject(await this.request("thread/read", { threadId: target, includeTurns: false }), "thread/read");
        const thread = resultObject(raw.thread, "thread");
        const status = resultObject(thread.status, "thread.status");
        if (thread.id !== target || !["idle", "notLoaded"].includes(String(status.type))) {
          throw new AgentError("THREAD_RELEASE_PENDING", "当前会话仍在运行或状态未确认，暂不释放面板连接");
        }
      }
      this.stopping=true;
      try {if(this.daemonSubscribed)await this.request("thread/unsubscribe",{threadId:this.connectionOptions.daemonThreadId});}
      finally {await daemon.close();this.handleExit("shared client released");}
      return;
    }
    if (!this.stopping) await this.verifyWriterIdle();
    const child = this.child;
    if (!child) throw new AgentError("THREAD_RELEASE_PENDING", "Writer exit has not been confirmed");
    this.stopping = true;
    await new Promise<void>((resolve, reject) => {
      if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
      const exited = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        child.off("exit", exited);
        reject(new AgentError("THREAD_RELEASE_PENDING", "正在等待会话进程退出，尚未确认写入权释放，请稍后重试"));
      }, 10_000);
      child.once("exit", exited);
      if (!child.stdin.writableEnded) child.stdin.end();
    });
  }

  private async verifyWriterIdle(): Promise<void> {
    this.assertInitialized();
    const loaded = resultObject(await this.request("thread/loaded/list", {}), "thread/loaded/list");
    if (!Array.isArray(loaded.data) || loaded.data.some(id => typeof id !== "string") || loaded.nextCursor) {
      throw new AgentError("THREAD_RELEASE_PENDING", "Cannot verify all loaded sessions before releasing the writer");
    }
    for (const threadId of loaded.data as string[]) {
      const raw = resultObject(await this.request("thread/read", { threadId, includeTurns: false }), "thread/read");
      const thread = resultObject(raw.thread, "thread");
      const status = resultObject(thread.status, "thread.status");
      if (thread.id !== threadId || !["idle", "notLoaded"].includes(String(status.type))) {
        throw new AgentError("THREAD_RELEASE_PENDING", "会话或子任务仍在运行，尚未释放写入权");
      }
      const terminals = resultObject(await this.request("thread/backgroundTerminals/list", { threadId, limit: 1 }), "thread/backgroundTerminals/list");
      if (!Array.isArray(terminals.data) || terminals.data.length || terminals.nextCursor) {
        throw new AgentError("THREAD_RELEASE_PENDING", "会话仍有后台终端，停止后台终端后才能交接");
      }
    }
  }

  private imageInputs(prompt: string, value: unknown, modelName?: string, extras?: TurnExtras): Record<string, unknown>[] {
    const images = parseImages(value);
    const model = this.codexCatalog.models.find(entry => entry.model === modelName);
    if (images.length && model?.inputModalities && !model.inputModalities.includes("image"))
      throw new AgentError("MODEL_IMAGE_UNSUPPORTED", "当前模型不支持图片，请选择支持图片的模型后重试");
    if (!prompt.trim() && !images.length && !extras?.attachments?.length && !extras?.pluginSkills?.length) throw new AgentError("EMPTY_INPUT", "请填写消息或添加附件");
    return [...(prompt ? [{ type: "text", text: prompt, text_elements: [] }] : []), ...images.map(url => ({ type: "image", url })), ...(extras?.attachments ?? []).map(file => ({ type: "mention", name: file.name, path: file.path })), ...(extras?.pluginSkills ?? []).map(skill => ({ type: "skill", name: skill.name, path: skill.path }))];
  }

  async startTurn(thread: ManagedThread, project: ProjectRecord, prompt: string, clientUserMessageId?: string, settings?: CodexSettings, images?: string[], extras?: TurnExtras): Promise<TurnStartResult> {
    this.assertInitialized();
    if (thread.appServerEpoch !== this.appServerEpoch || !thread.policyVerified) {
      throw new AgentError("THREAD_READ_ONLY", "thread policy or app-server ownership cannot be proven");
    }
    if (settings?.approvalsReviewer !== undefined && !this.nativeSettingsV2) throw new AgentError("CODEX_SETTINGS_INVALID", "当前执行连接尚未验证自动审核设置，请刷新主机配置");
    const cwd = await verifySessionCwd(project, thread.sessionCwd ?? project.root);
    if(this.daemon){
      const current=await this.readThread(thread.nativeThreadId,true);
      if(current.cwd!==cwd || current.executionState!=="idle")throw new AgentError("THREAD_BUSY","原生会话已有任务运行或状态未确认，本次未发送，请等待当前任务结束");
      this.daemonPendingTurn=true;
    }
    try {
    this.referenceTurns.delete(thread.nativeThreadId);
    this.turnReferences.set(thread.nativeThreadId, extras?.referenceFiles ?? []);
    if (extras?.goal) await this.request("thread/goal/set", { threadId: thread.nativeThreadId, objective: extras.goal });
    const result = resultObject(
      await this.request("turn/start", {
        // Runtime validates settings against the long-lived catalog connection
        // before selecting this disposable writer. A writer-local model/list can
        // be temporarily unavailable even though turn/start accepts that model.
        ...turnSettingsParams(settings, this.nativeSettingsV2),
        ...nativeCollaborationContext(this.nativeSettingsV2),
        threadId: thread.nativeThreadId,
        ...(clientUserMessageId === undefined ? {} : { clientUserMessageId }),
        input: this.imageInputs(prompt, images, settings?.model ?? thread.observedSettings?.model, extras),
        ...(extras?.outputSchema ? { outputSchema: extras.outputSchema } : {}),
        cwd,
        approvalPolicy: thread.permissionProfile === "full" ? "never" : "on-request",
        approvalsReviewer: settings?.approvalsReviewer ?? "user",
        sandboxPolicy: turnPermissionPolicy(project.root, thread.permissionProfile ?? "project"),
      }),
      "turn/start",
    );
    const turn = resultObject(result.turn, "turn/start turn");
    const nativeTurnId=requireString(turn.id,"turn.id",{maxLength:256});
    if(this.daemon){
      this.daemonTurns.add(nativeTurnId);
      while(this.daemonTurns.size>32)this.daemonTurns.delete(this.daemonTurns.values().next().value!);
      const requests=this.daemonRequests;this.daemonRequests=[];
      for(const request of requests)if(request.turnId===nativeTurnId)await this.handleLine(request.line);
    }
    return {
      nativeTurnId,
      status: typeof turn.status === "string" ? turn.status : "inProgress",
    };
    } finally {this.daemonPendingTurn=false;this.daemonRequests=[];}
  }

  async steerTurn(
    thread: ManagedThread,
    turnId: string,
    prompt: string,
    clientUserMessageId?: string,
    images?: string[],
    extras?: TurnExtras,
  ): Promise<TurnStartResult> {
    this.assertInitialized();
    if(this.daemon&&!this.daemonTurns.has(turnId))throw new AgentError("THREAD_READ_ONLY","此轮任务由原生端启动，请在原生端追加；面板仅追加自己启动的任务");
    if (thread.activeTurnId !== turnId) {
      throw new AgentError("TURN_PRECONDITION_FAILED", "the expected active turn is no longer current");
    }
    if (extras?.referenceFiles?.length) this.turnReferences.set(thread.nativeThreadId, extras.referenceFiles);
    if (extras?.goal) await this.request("thread/goal/set", { threadId: thread.nativeThreadId, objective: extras.goal });
    const result = resultObject(
      await this.request("turn/steer", {
        threadId: thread.nativeThreadId,
        expectedTurnId: turnId,
        ...nativeCollaborationContext(this.nativeSettingsV2),
        input: this.imageInputs(prompt, images, thread.acceptedSettings?.model ?? thread.observedSettings?.model, extras),
        clientUserMessageId: clientUserMessageId ?? null,
      }),
      "turn/steer",
    );
    const nativeTurnId = requireString(result.turnId, "turn/steer.turnId", { maxLength: 256 });
    if (nativeTurnId !== turnId) {
      throw new AgentError("TURN_RESUME_MISMATCH", "turn/steer returned a different active turn");
    }
    return { nativeTurnId, status: "inProgress" };
  }

  async interruptTurn(threadId: string, turnId: string): Promise<Record<string, unknown>> {
    this.assertInitialized();
    if(this.daemon&&!this.daemonTurns.has(turnId))throw new AgentError("THREAD_READ_ONLY","此轮任务由原生端启动，请在原生端停止；面板仅停止自己启动的任务");
    const result = await this.request("turn/interrupt", { threadId, turnId });
    return isRecord(result) ? result : {};
  }

  async respondApproval(approval: ApprovalRecord, decision: "accept" | "decline" | "cancel"): Promise<void> {
    this.assertInitialized();
    if (approval.params.kind === "user_input") throw new AgentError("INPUT_RESPONSE_REQUIRED", "A question requires answers, not permission approval");
    if (approval.appServerEpoch !== this.appServerEpoch) {
      throw new AgentError("APPROVAL_EPOCH_STALE", "approval belongs to an exited app-server instance");
    }
    const response = approval.method === "item/permissions/requestApproval" && decision === "accept"
      ? { permissions: requestedPermissions(approval.params.permissions), scope: "turn" }
      : this.approvalResponse(approval.method, decision);
    await this.writeLine({ id: approval.nativeRequestId, result: response });
    const timer = this.approvalTimers.get(approval.approvalId);
    if (timer) clearTimeout(timer);
    this.approvalTimers.delete(approval.approvalId);
  }

  async respondInput(request: ApprovalRecord, answers: InputAnswers): Promise<void> {
    this.assertInitialized();
    if (request.params.kind !== "user_input" || request.appServerEpoch !== this.appServerEpoch) {
      throw new AgentError("APPROVAL_EPOCH_STALE", "Input request belongs to another app-server or request kind");
    }
    const validated = inputAnswers(answers, inputQuestions(request.params.questions));
    await this.writeLine({ id: request.nativeRequestId, result: request.method === "mcpServer/elicitation/request" ? { action: "accept", content: elicitationContent(validated, inputQuestions(request.params.questions), request.params.elicitationFields as Record<string, ElicitationField>) } : { answers: validated } });
    const timer = this.approvalTimers.get(request.approvalId);
    if (timer) clearTimeout(timer);
    this.approvalTimers.delete(request.approvalId);
  }

  private assertInitialized(): void {
    if (this.stopping) throw new AgentError("THREAD_RELEASE_PENDING", "会话执行连接正在释放，请等待交接完成后重试");
    if ((!this.child && !this.daemon) || !this.initialized) throw new AgentError("APP_SERVER_UNAVAILABLE", "codex app-server is not initialized");
  }

  private readonly referenceTurns = new Map<string, string>();
  private readonly activityTimes = new Map<string, number>();
  private readonly turnReferences = new Map<string, import("./attachments.js").MaterializedAttachment[]>();

  private readonly accountReadRpc = recoverCodexAccountReads((method, params) => this.requestRaw(method, params));

  private request(method: string, params: Record<string, unknown> | null): Promise<unknown> {
    return this.accountReadRpc(method, params);
  }

  private async requestRaw(method: string, params: Record<string, unknown> | null): Promise<unknown> {
    if (!APP_SERVER_METHODS.has(method)) throw new AgentError("RPC_FORBIDDEN", `app-server RPC '${method}' is not allowed`);
    if(this.daemon){
      const reads=["initialize","model/list","collaborationMode/list","plugin/list","plugin/read","account/read","account/rateLimits/read","thread/read","thread/items/list","thread/turns/list"];
      const writes=["thread/resume","thread/unsubscribe","turn/start","turn/steer","turn/interrupt","thread/goal/set"];
      if(!reads.includes(method)&&!writes.includes(method))throw new AgentError("THREAD_READ_ONLY","共享原生连接仅支持会话消息；此操作请在原生端进行");
      if(writes.includes(method)&&params?.threadId!==this.connectionOptions.daemonThreadId)throw new AgentError("THREAD_READ_ONLY","共享连接的会话身份不匹配");
    }
    const id = this.nextRequestId++;
    const promise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AgentError("APP_SERVER_TIMEOUT", `${method} did not respond in time`));
      }, method === "command/exec" && params?.processId ? 130_000 : method === "mcpServer/oauth/login" ? 150_000 : method === "initialize" ? 15_000 : method === "model/list" ? 20_000 : method === "collaborationMode/list" ? 5_000 : method === "account/voiceSettings/read" ? 8_000 : ["account/read", "account/rateLimits/read", "config/read", "skills/list", "hooks/list", "mcpServerStatus/list", "app/list", "plugin/list", "plugin/read", "plugin/skill/read", "permissionProfile/list", "experimentalFeature/list", "thread/goal/get", "thread/backgroundTerminals/list"].includes(method) ? 15_000 : 60_000);
      this.pending.set(id, { method, resolve, reject, timer });
    });
    try {
      await this.writeLine({ id, method, params });
    } catch (error) {
      const pending = this.pending.get(id);
      if (pending) clearTimeout(pending.timer);
      this.pending.delete(id);
      throw error;
    }
    return promise;
  }

  private async writeLine(message: Record<string, unknown>): Promise<void> {
    if(this.daemon){await this.daemon.send(JSON.stringify(message));return;}
    const child = this.child;
    if (!child || child.stdin.destroyed || !child.stdin.writable) {
      throw new AgentError("APP_SERVER_UNAVAILABLE", "app-server stdin is unavailable");
    }
    const line = `${JSON.stringify(message)}\n`;
    await new Promise<void>((resolve, reject) => {
      child.stdin.write(line, "utf8", (error) => (error ? reject(error) : resolve()));
    });
  }

  private receiveLine(line: string): void {
    // EventEmitter ignores returned promises. Never let a malformed response or
    // callback failure terminate the whole host worker (including other providers).
    void this.handleLine(line).catch(async () => {
      console.warn("Codex app-server message handling failed; host connection retained");
      try { await this.callbacks.onEvent({ type: "app_server.protocol_error", payload: { reason: "message_handler_failed" } }, this.appServerEpoch); } catch { /* Reporting must not become another unhandled rejection. */ }
    });
  }

  private async handleLine(line: string): Promise<void> {
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (lineBytes > 64 * 1024 * 1024) {
      const envelope = rpcEnvelope(line);
      if (envelope?.id !== undefined && envelope.method === undefined) {
        const pending = this.pending.get(envelope.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(envelope.id);
          console.warn(`Codex RPC response exceeds 64 MiB: ${pending.method}; bytes=${Buffer.byteLength(line, "utf8")}`);
          if (["thread/items/list","thread/turns/list","thread/read"].includes(pending.method)) this.recordHistoryTraffic(lineBytes, true);
          pending.reject(new AgentError("APP_SERVER_RESPONSE_TOO_LARGE", "会话历史超过读取上限，请减少单次历史范围"));
        }
      } else {
        await this.callbacks.onEvent({ type: "app_server.protocol_error", payload: { reason: "message_too_large" } }, this.appServerEpoch);
      }
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(line) as unknown;
    } catch {
      await this.callbacks.onEvent({ type: "app_server.protocol_error", payload: { reason: "invalid_json" } }, this.appServerEpoch);
      return;
    }
    if (!isRecord(message)) return;
    if ((typeof message.id === "string" || typeof message.id === "number") && typeof message.method !== "string") {
      const request = this.pending.get(message.id);
      if (request && ["thread/items/list","thread/turns/list","thread/read"].includes(request.method)) {
        this.recordHistoryTraffic(lineBytes, false);
        if (isRecord(message.result)) this.historyResponseBytes.set(message.result, lineBytes);
      }
      this.handleResponse(message);
      return;
    }
    if (typeof message.method !== "string") return;
    const params = isRecord(message.params) ? message.params : {};
    if(this.daemon){
      const threadId=threadIdFromParams(params);
      if(!threadId || threadId!==this.connectionOptions.daemonThreadId)return;
      if(message.id!==undefined){
        const turnId=turnIdFromParams(params)??this.callbacks.findManagedThread(threadId)?.activeTurnId;
        if(!turnId||!this.daemonTurns.has(turnId)){
          if(turnId&&this.daemonPendingTurn&&this.daemonRequests.length<32&&Buffer.byteLength(line)<1_000_000)this.daemonRequests.push({line,turnId});
          // Never decline or answer another client's permission/tool request.
          return;
        }
      }
    }
    if (message.id !== undefined) {
      const requestId = readId(message.id, "server request id");
      if (message.method === "currentTime/read") {
        const thread = typeof params.threadId === "string" ? this.callbacks.findManagedThread(params.threadId) : undefined;
        if (!thread || thread.nativeThreadId !== params.threadId || thread.appServerEpoch !== this.appServerEpoch || !thread.policyVerified) {
          await this.writeLine({ id: requestId, error: { code: -32602, message: "Time request is outside the active session binding" } });
        } else await this.writeLine({ id: requestId, result: { currentTimeAt: Math.floor(Date.now() / 1000) } });
        return;
      }
      if (message.method === "item/tool/call") {
        if (this.panelThreadId && params.threadId===this.panelThreadId && params.tool===PANEL_VOICE_TOOL.name && !params.namespace && this.callbacks.onPanelTool) {
          let value:unknown;try {value=await this.callbacks.onPanelTool(params.arguments);}catch {value={error:"Panel request failed; query status before retrying."};}
          await this.writeLine({id:requestId,result:{success:true,contentItems:[{type:"inputText",text:serializePanelToolResult(value,isRecord(params.arguments)&&params.arguments.action==='history')}]}});return;
        }
        const thread = typeof params.threadId === "string" ? this.callbacks.findManagedThread(params.threadId) : undefined;
        const granted = typeof params.turnId === "string" && thread?.policyVerified && thread.nativeThreadId === params.threadId && thread.appServerEpoch === this.appServerEpoch && params.tool === REFERENCE_TOOL.name && !params.namespace && (params.turnId === thread.activeTurnId || params.turnId === this.referenceTurns.get(thread.nativeThreadId));
        const result = granted ? await queryReference(this.turnReferences.get(thread.nativeThreadId) ?? [], params.arguments) : { success: false, contentItems: [{ type: "inputText", text: "Tool is unavailable for this thread or turn" }] };
        await this.writeLine({ id: requestId, result });
        return;
      }
      if (!APPROVAL_METHODS.has(message.method)) {
        await this.writeLine({
          id: requestId,
          error: { code: -32601, message: "server request is not supported by AgentFleet" },
        }).catch(() => undefined);
        return;
      }
      const registration = this.handleApprovalRequest(requestId, message.method, params);
      this.inputRegistrations.set(requestId, registration);
      try { await registration; } finally { this.inputRegistrations.delete(requestId); }
      return;
    }
    const voiceThread=threadIdFromParams(params);
    if(voiceThread && (this.voiceIds.has(voiceThread) || message.method.startsWith("thread/realtime/"))) {
      this.voiceNotifications=this.voiceNotifications.catch(()=>undefined).then(()=>this.handleNotification(message.method as string,params));
      await this.voiceNotifications;
    } else if (voiceThread && (this.imageNotifications.has(voiceThread) || isRecord(params.item) && params.item.type === "imageGeneration")) {
      // Reading native image bytes must not let turn/completed overtake its image.
      // RPC responses remain outside the notification queue.
      const pending = (this.imageNotifications.get(voiceThread) ?? Promise.resolve()).catch(() => undefined)
        .then(() => this.handleNotification(message.method as string, params));
      this.imageNotifications.set(voiceThread, pending);
      try { await pending; } finally { if (this.imageNotifications.get(voiceThread) === pending) this.imageNotifications.delete(voiceThread); }
    } else await this.handleNotification(message.method, params);
  }

  private handleResponse(message: Record<string, unknown>): void {
    const id = message.id as JsonId;
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (isRecord(message.error)) {
      const detail = typeof message.error.message === "string" ? message.error.message : "unknown app-server error";
      if (pending.method === "thread/resume" && detail.includes("already has an active writer")) {
        pending.reject(new AgentError("THREAD_WRITER_BUSY", "任务未启动：原生 Codex 后台或其他客户端仍持有此会话的写入权。关闭窗口不一定释放占用，请在占用端结束使用并等待后台释放后重新发送（active writer）"));
        return;
      }
      pending.reject(new AgentError("APP_SERVER_RPC_ERROR", `${pending.method}: ${redact(detail).slice(0, 2000)}`));
      return;
    }
    pending.resolve(message.result);
  }

  private async handleApprovalRequest(requestId: JsonId, method: string, params: Record<string, unknown>): Promise<void> {
    const threadId = threadIdFromParams(params);
    const thread = threadId ? this.callbacks.findManagedThread(threadId) : undefined;
    const project = thread ? this.callbacks.findProject(thread.projectId) : undefined;
    if (!thread || !project || thread.appServerEpoch !== this.appServerEpoch || !thread.policyVerified) {
      await this.writeLine({ id: requestId, result: this.approvalResponse(method, "decline") }).catch(() => undefined);
      return;
    }
    // Older persisted bindings retain the strict legacy behavior until resumed.
    // For an explicitly resolved profile, escalation is an approval request,
    // never an automatic grant (including network and file-root requests).
    if (thread.permissionProfile === undefined && this.approvalExpandsPolicy(method, params, project)) {
      await this.writeLine({ id: requestId, result: this.approvalResponse(method, "decline") }).catch(() => undefined);
      const nativeTurnId = turnIdFromParams(params);
      const nativeItemId = itemIdFromParams(params);
      await this.callbacks.onEvent(
        {
          type: "approval.auto_declined",
          nativeThreadId: thread.nativeThreadId,
          ...(nativeTurnId === undefined ? {} : { nativeTurnId }),
          ...(nativeItemId === undefined ? {} : { nativeItemId }),
          payload: { reason: "requested action would expand remote-restricted-v1" },
        },
        this.appServerEpoch,
      );
      return;
    }
    const now = nowIso();
    const expiresAt = new Date(Date.now() + DEFAULT_APPROVAL_TTL_MS).toISOString();
    let safeParams: Record<string, unknown>;
    try {
      safeParams = method === "item/tool/requestUserInput"
        ? { kind: "user_input", questions: inputQuestions(params.questions), isBlocking: params.isBlocking === true }
        : method === "mcpServer/elicitation/request" ? (() => { const form = elicitationForm(params); return { kind: "user_input", questions: form.questions, elicitationFields: form.fields, isBlocking: true }; })() : this.sanitizeApprovalParams(method, params);
    } catch {
      await this.writeLine({ id: requestId, result: this.approvalResponse(method, "decline") });
      await this.callbacks.onEvent({ type: "agent.warning", nativeThreadId: thread.nativeThreadId,
        payload: { code: "INPUT_REQUEST_UNSUPPORTED", detail: method === "mcpServer/elicitation/request" ? "MCP 请求包含敏感或暂不支持的表单，请在宿主机处理。" : "此请求包含敏感输入或不支持的权限格式，已拒绝；请检查执行权限配置。" } }, this.appServerEpoch);
      return;
    }
    const actionHash = sha256(
      canonicalJson({
        method,
        params: safeParams,
        appServerEpoch: this.appServerEpoch,
        projectId: project.id,
        projectRoot: project.root,
        projectIdentityVersion: project.identityVersion,
        policyVersion: POLICY_VERSION,
      }),
    );
    const approvalId = identifier("apr");
    const nativeTurnId = turnIdFromParams(params);
    const nativeItemId = itemIdFromParams(params);
    const approval: ApprovalRecord = {
      approvalId,
      nativeRequestId: requestId,
      method: method as ApprovalRecord["method"],
      actionHash,
      appServerEpoch: this.appServerEpoch,
      projectId: project.id,
      nativeThreadId: thread.nativeThreadId,
      ...(nativeTurnId === undefined ? {} : { nativeTurnId }),
      ...(nativeItemId === undefined ? {} : { nativeItemId }),
      expiresAt,
      state: "pending",
      params: safeParams,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.callbacks.onApproval(approval);
      const timer = setTimeout(() => {
        this.approvalTimers.delete(approvalId);
        void this.writeLine({ id: requestId, result: this.approvalResponse(method, "cancel") }).catch(() => undefined);
        void this.callbacks.onApprovalResolved(requestId, this.appServerEpoch).catch(() => undefined);
      }, DEFAULT_APPROVAL_TTL_MS);
      timer.unref();
      this.approvalTimers.set(approvalId, timer);
      this.requestApprovals.set(requestId, approvalId);
    } catch {
      await this.writeLine({ id: requestId, result: this.approvalResponse(method, "decline") }).catch(() => undefined);
    }
  }

  private approvalExpandsPolicy(method: string, params: Record<string, unknown>, project: ProjectRecord): boolean {
    if (method === "item/commandExecution/requestApproval") {
      if (params.kind === "writeStdin") return true;
      if (params.networkApprovalContext !== null && params.networkApprovalContext !== undefined) return true;
      if (Array.isArray(params.proposedNetworkPolicyAmendments) && params.proposedNetworkPolicyAmendments.length > 0) return true;
      if (params.proposedExecpolicyAmendment !== null && params.proposedExecpolicyAmendment !== undefined) return true;
    }
    if (method === "item/fileChange/requestApproval" || method === "applyPatchApproval") {
      if (params.grantRoot !== null && params.grantRoot !== undefined) return true;
    }
    const cwd = typeof params.cwd === "string" ? params.cwd : undefined;
    return cwd !== undefined && !isPathInside(project.root, cwd);
  }

  private sanitizeApprovalParams(method: string, params: Record<string, unknown>): Record<string, unknown> {
    if (method === "item/permissions/requestApproval") return {
      kind: "permissions", threadId: params.threadId, turnId: params.turnId, itemId: params.itemId,
      cwd: safeText(params.cwd, 8_192)?.text ?? null, reason: safeText(params.reason, 16_000)?.text ?? null,
      permissions: requestedPermissions(params.permissions), grantScope: "turn",
    };
    if (method === "item/commandExecution/requestApproval") {
      return {
        kind: params.kind,
        threadId: params.threadId,
        turnId: params.turnId,
        itemId: params.itemId,
        startedAtMs: params.startedAtMs,
        approvalId: params.approvalId ?? null,
        reason: safeText(params.reason, 16_000)?.text ?? null,
        command: safeText(params.command, 32_000)?.text ?? null,
        cwd: params.cwd ?? null,
        networkApprovalContext: isRecord(params.networkApprovalContext) ? {
          host: safeText(params.networkApprovalContext.host, 2_000)?.text ?? null,
          protocol: safeText(params.networkApprovalContext.protocol, 100)?.text ?? null,
        } : null,
        // Proposals are context only: accept-once never persists a rule.
        proposedExecpolicyAmendment: Array.isArray(params.proposedExecpolicyAmendment)
          ? params.proposedExecpolicyAmendment.slice(0, 256).map(value => safeText(value, 8_000)?.text ?? "") : null,
        additionalPermissions: isRecord(params.additionalPermissions) ? safeText(JSON.stringify(params.additionalPermissions), 32_000)?.text ?? null : null,
      };
    }
    if (method === "item/fileChange/requestApproval") {
      return {
        threadId: params.threadId,
        turnId: params.turnId,
        itemId: params.itemId,
        startedAtMs: params.startedAtMs,
        reason: safeText(params.reason, 16_000)?.text ?? null,
        grantRoot: params.grantRoot ?? null,
      };
    }
    if (method === "execCommandApproval") {
      return {
        conversationId: params.conversationId,
        callId: params.callId,
        approvalId: params.approvalId ?? null,
        command: Array.isArray(params.command)
          ? params.command.slice(0, 256).map((entry) => safeText(entry, 8_000)?.text ?? "")
          : [],
        cwd: params.cwd,
        reason: safeText(params.reason, 16_000)?.text ?? null,
      };
    }
    return {
      conversationId: params.conversationId,
      callId: params.callId,
      reason: safeText(params.reason, 16_000)?.text ?? null,
      grantRoot: params.grantRoot ?? null,
      fileChanges: isRecord(params.fileChanges)
        ? Object.fromEntries(
            Object.entries(params.fileChanges)
              .slice(0, 1_000)
              .map(([path, change]) => [path, isRecord(change) ? { type: change.type } : {}]),
          )
        : {},
    };
  }

  private approvalResponse(method: string, decision: "accept" | "decline" | "cancel"): Record<string, unknown> {
    if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
    if (method === "item/tool/requestUserInput") return { answers: {} };
    if (method === "mcpServer/elicitation/request") return { action: decision, content: null };
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      return { decision };
    }
    if (decision === "accept") return { decision: "approved" };
    if (decision === "cancel") return { decision: "abort" };
    return { decision: { denied: { rejection: "Declined by remote reviewer" } } };
  }

  private async handleNotification(method: string, params: Record<string, unknown>): Promise<void> {
    if (method === "command/exec/outputDelta") { this.workspaceTerminals.output(params); return; }
    if (["thread/started", "thread/archived", "thread/unarchived", "thread/name/updated", "thread/status/changed", "turn/started", "turn/completed", "mcpServer/oauthLogin/completed", "mcpServer/startupStatus/updated"].includes(method)) {
      this.callbacks.onCatalogChanged?.(this.appServerEpoch);
    }
    const threadId = threadIdFromParams(params);
    if (threadId && threadId !== this.panelThreadId && !this.callbacks.findManagedThread(threadId)) return;
    if (method === "item/reasoning/summaryTextDelta") {
      if (threadId && this.callbacks.findManagedThread(threadId)) await this.reasoningSummaries.append(params);
      return;
    }
    if (threadId && method.startsWith("thread/realtime/")) {
      const voiceId=this.voiceIds.get(threadId);
      if(voiceId && ["thread/realtime/transcript/delta","thread/realtime/transcript/done"].includes(method) && ["user","assistant"].includes(String(params.role))) {
        const text=method.endsWith("/done") ? params.text : params.delta;
        if(typeof text==="string") this.callbacks.onVolatile({type:"voice.event",nativeThreadId:threadId,nativeTurnId:voiceId,payload:{event:"transcript",role:params.role,text,final:method.endsWith("/done")}},this.appServerEpoch);
      }
      if (voiceId && method === "thread/realtime/itemAdded" && isRecord(params.item) && params.item.type === "handoff_request") {
        this.callbacks.onVolatile({type:"voice.event",nativeThreadId:threadId,nativeTurnId:voiceId,payload:{event:"task",phase:"delegated"}},this.appServerEpoch);
      }
      if (voiceId && ["thread/realtime/sdp","thread/realtime/closed","thread/realtime/error"].includes(method)) {
        const event=method.endsWith("/sdp") ? "sdp" : method.endsWith("/closed") ? "closed" : "error";
        this.callbacks.onVolatile({type:"voice.event",nativeThreadId:threadId,nativeTurnId:voiceId,payload:{event,...(event==="sdp" && typeof params.sdp==="string" && params.sdp.length<=65536 ? {sdp:params.sdp} : {}),...(event==="error" ? {message:voiceErrorCode(params.message)} : {})}},this.appServerEpoch);
        if(event==="closed") {this.voiceIds.delete(threadId);this.voiceClosures.get(threadId)?.resolve();}
      }
      return;
    }
    if (method === "turn/started" && threadId && this.voiceIds.has(threadId) && isRecord(params.turn) && typeof params.turn.id === "string") {
      await this.callbacks.onEvent({type:"turn.started",nativeThreadId:threadId,nativeTurnId:params.turn.id,payload:{turn:params.turn,voiceSessionId:this.voiceIds.get(threadId)}},this.appServerEpoch);
      this.callbacks.onVolatile({type:"voice.event",nativeThreadId:threadId,nativeTurnId:this.voiceIds.get(threadId)!,payload:{event:"task",phase:"running"}},this.appServerEpoch);
    }
    if (method === "turn/completed" && threadId && this.voiceIds.has(threadId) && isRecord(params.turn)) {
      this.callbacks.onVolatile({type:"voice.event",nativeThreadId:threadId,nativeTurnId:this.voiceIds.get(threadId)!,payload:{event:"task",phase:params.turn.status === "completed" ? "completed" : "failed"}},this.appServerEpoch);
    }
    if (method === "turn/started" && threadId && isRecord(params.turn) && typeof params.turn.id === "string") {
      if (this.turnReferences.has(threadId)) this.referenceTurns.set(threadId, params.turn.id);
      this.compactStarts.get(threadId)?.resolve({ nativeTurnId: params.turn.id, status: typeof params.turn.status === "string" ? params.turn.status : "inProgress" });
    }
    if (method === "item/agentMessage/delta" || method === "item/commandExecution/outputDelta") {
      const thread = typeof params.threadId === "string" ? params.threadId : undefined;
      const turn = typeof params.turnId === "string" ? params.turnId : undefined;
      const item = typeof params.itemId === "string" ? params.itemId : undefined;
      const delta = safeText(params.delta, MAX_DELTA_BYTES);
      if (thread && turn && item && delta) {
        this.callbacks.onVolatile(
          {
            type: method === "item/agentMessage/delta" ? "agent_message.delta" : "command_output.delta",
            nativeThreadId: thread,
            nativeTurnId: turn,
            nativeItemId: item,
            payload: { delta: delta.text, truncated: delta.truncated },
          },
          this.appServerEpoch,
        );
      }
      return;
    }
    if (method === "turn/diff/updated") {
      const thread = typeof params.threadId === "string" ? params.threadId : undefined;
      const turn = typeof params.turnId === "string" ? params.turnId : undefined;
      const diff = safeText(params.diff);
      if (thread && turn && diff) {
        this.finalDiffs.set(`${thread}\0${turn}`, diff.text);
        this.callbacks.onVolatile(
          {
            type: "turn_diff.delta",
            nativeThreadId: thread,
            nativeTurnId: turn,
            payload: { diff: diff.text, truncated: diff.truncated },
          },
          this.appServerEpoch,
        );
      }
      return;
    }
    if (method === "serverRequest/resolved") {
      if (params.requestId !== undefined) {
        const requestId = readId(params.requestId, "requestId");
        await this.inputRegistrations.get(requestId);
        const approvalId = this.requestApprovals.get(requestId);
        if (approvalId) {
          const timer = this.approvalTimers.get(approvalId);
          if (timer) clearTimeout(timer);
          this.approvalTimers.delete(approvalId);
          this.requestApprovals.delete(requestId);
        }
        await this.callbacks.onApprovalResolved(requestId, this.appServerEpoch);
      }
      return;
    }

    if (method === "account/login/completed") { this.quota = undefined; this.quotaGeneration++; this.callbacks.onQuotaChanged?.(); this.callbacks.onCatalogChanged?.(this.appServerEpoch); return; }
    if (method === "account/updated") { this.quota = undefined; this.quotaGeneration++; this.callbacks.onQuotaChanged?.(); return; }
    if (method === "account/rateLimits/updated") { this.callbacks.onQuotaChanged?.(); return; }
    const activity = codexNotification(method, params);
    if (activity) {
      const key = `${activity.nativeThreadId}\0${activity.nativeTurnId ?? ""}\0${activity.nativeItemId ?? ""}\0${activity.type}`;
      if (activity.type === "codex.mcp_progress") {
        const previous = this.activityTimes.get(key) ?? 0;
        if (Date.now() - previous < 5000) return;
        this.activityTimes.set(key, Date.now());
        if (this.activityTimes.size > 500) this.activityTimes.delete(this.activityTimes.keys().next().value!);
      }
      await this.callbacks.onEvent(activity, this.appServerEpoch);
      if (["codex.mcp_auth", "codex.mcp_status"].includes(activity.type)) this.callbacks.onCatalogChanged?.(this.appServerEpoch);
      return;
    }
    let event: AppEvent | null = null;
    if (method === "thread/tokenUsage/updated" && typeof params.threadId === "string" && typeof params.turnId === "string") {
      const usage = tokenUsage(params.tokenUsage);
      if (usage) await this.callbacks.onEvent({ type: "thread.usage", nativeThreadId: params.threadId, nativeTurnId: params.turnId, payload: { usage } }, this.appServerEpoch);
      return;
    }
    if (method === "thread/status/changed" && typeof params.threadId === "string" && isRecord(params.status)) {
      event = {
        type: "thread.status_changed",
        nativeThreadId: params.threadId,
        payload: { status: params.status },
      };
    } else if ((method === "item/started" || method === "item/completed") && isRecord(params.item)) {
      const item = params.item.type === "imageGeneration" && typeof params.item.id === "string" && typeof params.threadId === "string"
        ? await resolveGeneratedImage(params.item, params.threadId, this.environment) : sanitizeThreadItem(params.item);
      if (item && typeof params.threadId === "string" && typeof params.turnId === "string") {
        const nativeItemId = typeof params.item.id === "string" ? params.item.id : undefined;
        if (method === "item/completed" && item.type === "reasoning" && nativeItemId) {
          item.summary = await this.reasoningSummaries.complete(params.threadId, params.turnId, nativeItemId, item.summary as string[]);
        }
        event = {
          type: method === "item/started" ? "item.started" : "item.completed",
          nativeThreadId: params.threadId,
          nativeTurnId: params.turnId,
          ...(nativeItemId === undefined ? {} : { nativeItemId }),
          payload: { item },
        };
      }
    } else if (method === "turn/completed" && typeof params.threadId === "string") {
      const turn = summarizeTurn(params.turn);
      if (turn && typeof turn.id === "string") {
        await this.reasoningSummaries.finishTurn(params.threadId, turn.id);
        if (this.referenceTurns.get(params.threadId) === turn.id) { this.referenceTurns.delete(params.threadId); this.turnReferences.delete(params.threadId); }
        for (const key of this.activityTimes.keys()) if (key.startsWith(`${params.threadId}\0${turn.id}\0`)) this.activityTimes.delete(key);
        const finalDiff = this.finalDiffs.get(`${params.threadId}\0${turn.id}`);
        this.finalDiffs.delete(`${params.threadId}\0${turn.id}`);
        event = {
          type: "turn.completed",
          nativeThreadId: params.threadId,
          nativeTurnId: turn.id,
          payload: { turn, ...(finalDiff === undefined ? {} : { finalDiff }) },
        };
      }
    } else if (method === "error" && typeof params.threadId === "string" && typeof params.turnId === "string") {
      const error = isRecord(params.error) ? safeText(params.error.message, 32_000)?.text : undefined;
      // Codex emits one of these for every transient cloud retry (for example
      // "Reconnecting... 2/5"). It explicitly says that the turn will retry,
      // so persisting it as a terminal-looking chat error only creates noisy
      // false failures. A final error or turn completion is still forwarded.
      if (params.willRetry === true) return;
      event = {
        type: "turn.error",
        nativeThreadId: params.threadId,
        nativeTurnId: params.turnId,
        payload: { message: error ?? "Codex reported an error", willRetry: params.willRetry === true },
      };
    }
    if (event) await this.callbacks.onEvent(event, this.appServerEpoch);
  }

  private handleExit(detail: string): void {
    if (this.exitHandled) return;
    this.exitHandled = true;
    const summariesFlushed = this.reasoningSummaries.close();
    this.child = undefined;
    this.daemon = undefined;
    this.daemonRequests=[];this.daemonTurns.clear();
    this.initialized = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new AgentError("APP_SERVER_EXITED", `${pending.method}: ${detail}`));
    }
    this.pending.clear();
    for(const waiter of this.voiceClosures.values()) waiter.reject(new AgentError("VOICE_STATE_UNKNOWN","Native voice writer exited before closure"));
    this.voiceClosures.clear();this.voiceIds.clear();
    for (const pending of this.compactStarts.values()) pending.reject(new AgentError("APP_SERVER_EXITED", "App Server exited during compaction"));
    this.compactStarts.clear();
    this.referenceTurns.clear(); this.turnReferences.clear(); this.activityTimes.clear();
    for (const timer of this.approvalTimers.values()) clearTimeout(timer);
    this.approvalTimers.clear();
    this.requestApprovals.clear();
    if (this.stopping) this.callbacks.onWriterReleased?.();
    else void summariesFlushed.then(() => this.callbacks.onExit(this.appServerEpoch, redact(errorMessage(detail))));
  }
}
