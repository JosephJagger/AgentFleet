import { CSRF_STORAGE_KEY, requestPanelBootstrap, initialHistoryLimit, type PanelBootstrap } from "./panel-bootstrap";
import { requestPanelCode, type ArchiveKind, type ArchiveAction, type ArchivePreview, type ArchivePage } from "./panel-archives";
import type { SessionSearchPage } from '../components/GlobalSessionSearch';
import { parseManagedUpdate,parseManagedEligibility, type ManagedChannel } from './managed-provider';
export type VideoObject = { key:string; bytes:number; etag:string; modifiedAt:string|null; canDelete:boolean };
export type VideoStoragePage = { configured:boolean; label?:string; quotaBytes?:number; items:VideoObject[]; nextCursor:string|null };
import { parseProviderRuntimeState } from "./provider-runtime-policy";
import { isProviderId, type ProviderId } from "./provider-catalog";
import { agentName } from "./agent-provider";
import { isGeneratedImage, isStreamedGeneratedImage, isStoredEventImage } from "./generated-images";
export type VoiceDirectoryPage={generatedAt:string;hostTotal:number;hostsTruncated:boolean;hosts:{id:string;name:string;heartbeatAt:string|null}[];total:number;nextCursor:string|null;sessions:{id:string;title:string;provider:string;host:string;project:string;managed:boolean;executionState:string;freshness:string;hostHeartbeatAt:string|null;sessionUpdatedAt:string}[]};
export type LongTermPreference={id:string;body:string;conditions:string;enabled:boolean;expiresAt:string|null;revision:number};
export type LongTermPreferenceList={revision:number;items:LongTermPreference[];bytes:number;budget:number};
export type VoicePreferences = { voice: string; revision: number; voices: string[] };
import type { CompletionPreferences, WritingPreferencesState } from "./completion-preferences";
import type { TokenCounts, UsageSummary } from "./usage";
import type { WritingAISettings, WritingMemoryState } from "./writing-assistance";
import type { NLPSuggestion } from "./writing-nlp";
import { t, type Locale } from "../i18n";
import type { SessionReferenceIdentity, SessionReferenceJob } from "./session-references";
import type {
  Approval,
  ClientSessionInfo,
  ControlLease,
  Dashboard,
  Enrollment,
  EnrollmentStatus,
  FleetSession,
  Machine,
  Project,
  SessionDetail,
  SessionProgress,
  TimelineEvent,
  QueuedTurn,
  CommandReceipt,
  Page,
  DiscoveryProgress,
  HostOperation,
  MaintenanceType,
} from "./types";
import { ApiError } from "./types";
import { isInlineImage } from "./image-drafts";

let csrfToken = "";
try { csrfToken = localStorage.getItem(CSRF_STORAGE_KEY) ?? ""; } catch { /* Cookie login still works without browser storage. */ }
let csrfSessionId = "";
function rememberCsrf(value: string) {
  csrfToken = value;
  try {
    if (value) localStorage.setItem(CSRF_STORAGE_KEY, value);
    else localStorage.removeItem(CSRF_STORAGE_KEY);
  } catch { /* Retain the token in memory when storage is blocked. */ }
}
let dashboardCache: Dashboard | undefined;
let panelGeneration = 0;
function requirePanelGeneration(generation: number) {
  if (generation !== panelGeneration) throw new ApiError(t("登录状态已变化，请确认当前账号后重试。"), 409, "AUTH_SESSION_CHANGED");
}
let retryReceiptRouteAt = 0;
const networkReachableListeners = new Set<() => void>();
function notifyNetworkReachable() {
  for (const listener of networkReachableListeners) listener();
}

type JsonObject = Record<string, unknown>;

function record(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function integer(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : fallback;
}

function boolean(value: unknown): boolean {
  return value === true;
}

function timeoutSignal(signal: AbortSignal | undefined, milliseconds: number): AbortSignal {
  const timeout = AbortSignal.timeout(milliseconds);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  if (signal.aborted) return signal;
  const controller = new AbortController();
  for (const source of [signal, timeout]) {
    source.addEventListener("abort", () => controller.abort(source.reason), { once: true, signal: controller.signal });
  }
  return controller.signal;
}

type ValidatedRead<T> = { tag: string; body: T };
type Revalidation<T> = { prior?: ValidatedRead<T>; remember?: (entry: ValidatedRead<T>) => void };
async function request<T>(path: string, init: RequestInit = {}, recoverCsrf = true, validation?: Revalidation<T>): Promise<T> {
  const generation = panelGeneration;
  const method = (init.method ?? "GET").toUpperCase();
  const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
  const requestSessionId = csrfSessionId;
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  const validator = validation?.prior;
  if (validator) headers.set("If-None-Match", validator.tag);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (mutation && csrfToken) {
    headers.set("x-csrf-token", csrfToken);
  }

  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers,
  });
  if (response.status === 304 && validator && response.headers.get("etag") === validator.tag) {
    requirePanelGeneration(generation);
    notifyNetworkReachable();
    return validator.body;
  }
  let decoded: unknown;
  try {
    const text = await response.text();
    if (text.length === 0) throw new Error("empty response body");
    decoded = JSON.parse(text) as unknown;
  } catch {
    if (response.ok) {
      throw new ApiError(t("控制面返回了不完整的响应，请重试"), 502, "INVALID_RESPONSE");
    }
    throw new ApiError(t("请求未完成"), response.status, "INVALID_ERROR_RESPONSE");
  }
  if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new ApiError(t("控制面返回了无效响应，请重试"), 502, "INVALID_RESPONSE");
  }
  const body = decoded as JsonObject;
  requirePanelGeneration(generation);

  if (!response.ok) {
    const error = record(body.error);
    if (recoverCsrf && mutation && response.status === 403 && error.code === "CSRF_INVALID") {
      // This exact failure is emitted before the mutation handler runs. Retry only
      // once, with the original body/mutation ID and the same authenticated session.
      const status = await request<JsonObject>("/api/auth/status", { cache: "no-store", signal: init.signal }, false);
      if (status.authenticated !== true) throw new ApiError(t("登录已失效，请重新登录"), 401, "AUTH_REQUIRED");
      if (!requestSessionId || requestSessionId !== status.clientSessionId) {
        throw new ApiError(t("登录状态已变化，请确认当前账号后重试。"), 409, "AUTH_SESSION_CHANGED");
      }
      if (typeof status.csrfToken === "string" && status.csrfToken) return request<T>(path, init, false);
    }
    throw new ApiError(
      string(error.message, string(body.message, t("请求未完成"))),
      response.status,
      string(error.code, string(body.code)) || undefined,
      Number(response.headers.get("retry-after")) || undefined,
    );
  }
  if (typeof body.csrfToken === "string") {
    rememberCsrf(body.csrfToken);
  }
  if (["/api/auth/status", "/api/auth/login", "/api/auth/verify-code", "/api/auth/register", "/api/auth/password/login"].includes(path)) {
    if (typeof body.clientSessionId === "string") csrfSessionId = body.clientSessionId;
    if (body.authenticated === false) { csrfSessionId = ""; rememberCsrf(""); }
  }
  const tag = validation?.remember && response.headers.get("etag");
  if (tag) validation?.remember?.({ tag, body: body as T });
  notifyNetworkReachable();
  return body as T;
}

function mapProject(rawValue: unknown): Project {
  const raw = record(rawValue);
  return {
    id: string(raw.projectId),
    provider: isProviderId(raw.provider) ? raw.provider : "codex",
    machineId: string(raw.machineId),
    alias: string(raw.alias, t("未命名项目")),
    pathHint: string(raw.canonicalRoot, string(raw.repoRoot, t("路径未上报"))),
    gitBranch: typeof raw.branch === "string" ? raw.branch : null,
    gitDirty: typeof raw.dirty === "boolean" ? raw.dirty : null,
    repoRoot: typeof raw.repoRoot === "string" ? raw.repoRoot : null,
    parentProjectId: typeof raw.parentProjectId === "string" ? raw.parentProjectId : null,
    activity: raw.activity ? { running: integer(record(raw.activity).running), waiting: integer(record(raw.activity).waiting), uncertain: integer(record(raw.activity).uncertain) } : undefined,
    worktreeBase: typeof raw.worktreeBase === "string" ? raw.worktreeBase : null,
    identityVersion: integer(raw.leaseVersion),
    syncContent: raw.syncContent !== false,
    retentionDays: ([1, 3, 7, 14, 30].includes(integer(raw.retentionDays)) ? integer(raw.retentionDays) : 7) as Project["retentionDays"],
  };
}

export function mapMachineReachability(rawReachability: unknown, unreachableReason: unknown): Machine["reachability"] {
  if (rawReachability === "online") return "live";
  if (rawReachability === "connecting") return unreachableReason === "reconciliation_pending" ? "reconciling" : "connecting";
  if (rawReachability === "reconnecting") {
    return unreachableReason === "reconciliation_pending" ? "reconciling" : "reconnecting";
  }
  return "unreachable";
}

function mapMachine(rawValue: unknown, projects: Project[]): Machine {
  const raw = record(rawValue);
  const securityDegraded = raw.securityState === "degraded_read_only";
  const rawCompatibility = string(raw.compatibility, "unknown");
  const compatibility = securityDegraded
    ? "degraded_read_only"
    : rawCompatibility === "compatible" || rawCompatibility === "incompatible"
      ? rawCompatibility
      : "unknown";
  const reachability = mapMachineReachability(raw.reachability, raw.unreachableReason);
  const capacity = ["idle", "busy", "saturated"].includes(string(raw.capacity))
    ? string(raw.capacity) as Machine["capacity"]
    : "unknown";
  const credentialProtectionLevel = raw.credentialProtectionLevel === "os_keychain"
    ? "os_protected"
    : raw.credentialProtectionLevel === "file_restricted" || raw.credentialProtectionLevel === "software_protected"
      ? "software_protected"
      : "unknown";

  return {
    id: string(raw.machineId),
    discovery: mapDiscovery(raw.discovery),
    agentRuntimes: record(record(raw.discovery).agentRuntimes) as Machine["agentRuntimes"],
    maintenance: raw.maintenance && typeof raw.maintenance === "object" ? raw.maintenance as Machine["maintenance"] : null,
    maintenanceCapabilities: list(raw.maintenanceCapabilities).filter((item): item is string => typeof item === "string"),
    codexProfile: Object.keys(record(raw.codexProfile)).length ? record(raw.codexProfile) : undefined,
    codexCatalog: raw.codexCatalog as Machine["codexCatalog"],
    updateStatus: Object.keys(record(raw.updateStatus)).length ? record(raw.updateStatus) : undefined,
    name: string(raw.name, t("未命名主机")),
    hostname: string(raw.hostname, string(raw.name, t("未上报主机名"))),
    displayAlias: typeof raw.displayAlias === "string" ? raw.displayAlias : null,
    platform: string(raw.platform) || undefined,
    os: [string(raw.platform), string(raw.platformRelease)].filter(Boolean).join(" ") || t("未上报系统"),
    arch: string(raw.architecture, "unknown"),
    identity: raw.identityState === "revoked" ? "revoked" : "paired",
    reachability,
    compatibility,
    compatibilityReason: typeof raw.compatibilityReason === "string" ? raw.compatibilityReason : null,
    capacity,
    unreachableReason: typeof raw.unreachableReason === "string" ? "unknown" : null,
    credentialProtectionLevel,
    agentVersion: string(raw.agentVersion, "unknown"),
    codexVersion: string(raw.codexVersion, "unknown"),
    schemaHash: typeof raw.schemaHash === "string" ? raw.schemaHash : null,
    lastSeenAt: typeof raw.lastHeartbeatAt === "string" ? raw.lastHeartbeatAt : null,
    projects: projects.filter((project) => project.machineId === string(raw.machineId)),
  };
}

function mapDiscovery(rawValue: unknown): DiscoveryProgress | undefined {
  const raw = record(rawValue);
  if (!["scanning", "ready", "error"].includes(string(raw.state))) return undefined;
  return { ...(Array.isArray(raw.projectRegistrationProviders) ? { projectRegistrationProviders: raw.projectRegistrationProviders.filter(isProviderId) } : {}), managedEligibilitySupport:raw.managedEligibilitySupport===true,managedEligibility:Object.fromEntries(['claude','grok'].flatMap(id=>{const value=parseManagedEligibility(record(raw.managedEligibility)[id]);return value?[[id,value]]:[];})),managedProviderSupport:raw.managedProviderSupport===true,managedGrokVersion:string(raw.managedGrokVersion)||undefined,managedGrokPrevious:string(raw.managedGrokPrevious)||undefined,managedUpdates:Object.fromEntries(['claude','grok'].flatMap(id=>{const value=parseManagedUpdate(record(raw.managedUpdates)[id]);return value&&value.provider===id?[[id,value]]:[];})), providerRuntimePolicy: parseProviderRuntimeState(raw.providerRuntimePolicy), scanId: string(raw.scanId) || undefined, state: raw.state as DiscoveryProgress["state"], discoveredProjects: integer(raw.discoveredProjects), discoveredSessions: integer(raw.discoveredSessions), scannedPages: integer(raw.scannedPages), scannedCount: integer(raw.scannedCount), lastSuccessfulAt: string(raw.lastSuccessfulAt) || null, error: string(raw.error) || null, errorCode: string(raw.errorCode) || null,
    skippedCount: integer(raw.skippedCount),
    readiness: ["ready", "checking", "read_only", "action_required"].includes(string(raw.readiness)) ? raw.readiness as DiscoveryProgress["readiness"] : undefined,
    backgroundSync: raw.backgroundSync === true,
    syncMode: raw.syncMode === "events" || raw.syncMode === "fallback" ? raw.syncMode : undefined,
    reconcileIntervalSeconds: integer(raw.reconcileIntervalSeconds),
    checks: list(raw.checks).flatMap(item => {
      const value = record(item);
      if (!["passed", "failed", "checking", "skipped"].includes(string(value.state)) || !string(value.id)) return [];
      return [{ id: string(value.id), state: value.state as NonNullable<DiscoveryProgress["checks"]>[number]["state"], code: string(value.code), message: string(value.message), checkedAt: string(value.checkedAt),
        action: ["connection.repair", "catalog.refresh", "agent.update", "runtime.reconnect", "diagnostics.collect"].includes(string(value.action)) ? value.action as MaintenanceType : undefined }];
    }),
  };
}

function mapLease(rawValue: unknown, clientSessionId: string): ControlLease | null {
  if (!rawValue) return null;
  const raw = record(rawValue);
  const id = string(raw.leaseId);
  if (!id) return null;
  const holderClientSessionId = string(raw.holderClientSessionId);
  return {
    id,
    logicalSessionId: string(raw.logicalSessionId),
    holderClientSessionId,
    holderLabel: raw.isMine === true || holderClientSessionId === clientSessionId ? t("当前账号") : t("其他账号"),
    version: integer(raw.version),
    expiresAt: string(raw.expiresAt),
    isMine: typeof raw.isMine === "boolean" ? raw.isMine : holderClientSessionId === clientSessionId,
  };
}

function currentTurnState(executionState: string): FleetSession["state"]["currentTurn"] {
  if (executionState === "running" || executionState === "awaiting_approval") return "in_progress";
  if (executionState === "completed") return "completed";
  if (executionState === "interrupted") return "interrupted";
  if (executionState === "failed") return "failed";
  if (executionState === "idle") return "none";
  return "unknown";
}

export function versionAtLeast(value: string | undefined, minimum: string): boolean {
  if (!value) return false;
  const parse = (version: string) => version.split(".").slice(0, 3).map((part) => Number.parseInt(part, 10));
  const current = parse(value);
  const required = parse(minimum);
  if (current.length !== 3 || required.length !== 3 || current.some((part) => !Number.isSafeInteger(part)) || required.some((part) => !Number.isSafeInteger(part))) return false;
  for (let index = 0; index < 3; index += 1) {
    if (current[index]! > required[index]!) return true;
    if (current[index]! < required[index]!) return false;
  }
  return true;
}

function expandSessionCatalog(row:unknown, catalogs:unknown): JsonObject {
  const item = record(row);
  if (typeof item.catalogIndex !== "number" || !Array.isArray(catalogs)) return item;
  return { ...record(catalogs[item.catalogIndex]), ...item };
}

function mapSession(
  rawValue: unknown,
  machines: Machine[],
  projects: Project[],
  clientSessionId: string,
): FleetSession {
  const raw = record(rawValue);
  const machineId = string(raw.machineId);
  const projectId = string(raw.projectId);
  const machine = machines.find((item) => item.id === machineId);
  const project = projects.find((item) => item.id === projectId);
  const executionState = string(raw.executionState, "unknown");
  const reachability = raw.reachability === "live"
    ? "live"
    : raw.reachability === "reconciling"
      ? "reconciling"
      : "unreachable";
  const historyCompleteness = string(raw.historyCompleteness, "unknown");
  const historyMode = raw.historyMode === "legacy" || raw.historyMode === "paginated" ? raw.historyMode : "unknown";
  const managed = boolean(raw.managed);
  const actions = raw.actions && typeof raw.actions === "object" ? raw.actions as FleetSession["actions"] : undefined;
  const outcomeNeedsRecovery = actions?.start?.reasonCode === "PROJECT_OUTCOME_UNKNOWN";
  const history = historyCompleteness === "complete"
    ? "complete"
    : historyCompleteness === "partial"
      ? "partial"
      : "metadata_only";

  return {
    weeklyTokens: typeof raw.weeklyTokens === "number" && Number.isSafeInteger(raw.weeklyTokens) && raw.weeklyTokens >= 0 ? raw.weeklyTokens : null,
    weeklyBoundaryIncomplete: raw.weeklyBoundaryIncomplete === true,
    recordedTokens: typeof raw.recordedTokens === "number" && Number.isSafeInteger(raw.recordedTokens) && raw.recordedTokens >= 0 ? raw.recordedTokens : null,
    id: string(raw.logicalSessionId),
    favoriteKind: raw.favoriteKind === "main" || raw.favoriteKind === "worktree" ? raw.favoriteKind : null,
    provider: isProviderId(raw.provider) ? raw.provider : "codex",
    claudePermissionModes: Array.isArray(raw.claudePermissionModes) ? raw.claudePermissionModes as string[] : [],
    claudeModels: Array.isArray(raw.claudeModels) ? raw.claudeModels as FleetSession["claudeModels"] : [],
    runtimeSettings: raw.runtimeSettings as FleetSession["runtimeSettings"],
    title: string(raw.title, t("未命名会话")),
    machineId,
    machineName: machine?.name ?? t("未知主机"),
    projectId,
    projectAlias: project?.alias ?? string(raw.projectAlias, t("未知项目")),
    projectPath: typeof raw.canonicalRoot === "string" ? raw.canonicalRoot : project?.pathHint,
    projectRepoRoot: typeof raw.repoRoot === "string" ? raw.repoRoot : project?.repoRoot,
    projectBranch: typeof raw.projectBranch === "string" ? raw.projectBranch : project?.gitBranch,
    projectRootAlias: typeof raw.projectRootAlias === "string" ? raw.projectRootAlias : null,
    nativeThreadId: typeof raw.nativeThreadId === "string" ? raw.nativeThreadId : null,
    historyMode,
    state: {
      ownership: managed ? "agentfleet_owned" : historyMode !== "unknown" ? "claimable" : "external_owned",
      threadRuntime: executionState === "unknown"
        ? "unknown"
        : executionState === "running" || executionState === "awaiting_approval"
          ? "active"
          : "idle",
      currentTurn: currentTurnState(executionState),
      waitReason: executionState === "awaiting_approval" ? "approval" : "none",
      reachability,
      history,
      // Discovery may not know native activity yet. Only managed work or an
      // explicit pending-result reservation belongs in the recovery flow.
      unknownFreeze: (managed && executionState === "unknown") || outcomeNeedsRecovery,
    },
    lastActivityAt: string(raw.updatedAt, new Date(0).toISOString()),
    lastTurnEndedAt: typeof raw.lastTurnEndedAt === "string" ? raw.lastTurnEndedAt : null,
    lastMessageAt: typeof raw.lastMessageAt === "string" ? raw.lastMessageAt : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    sessionSeq: integer(raw.latestSessionSeq),
    projectionEpoch: integer(raw.projectionEpoch, 1),
    contentEpoch: integer(raw.contentEpoch, 1),
    executionSegmentId: string(raw.executionSegmentId),
    threadControlVersion: integer(raw.threadControlVersion),
    turnControlVersion: integer(raw.turnControlVersion),
    projectLeaseVersion: integer(raw.projectLeaseVersion),
    controlLeaseVersion: integer(raw.controlLeaseVersion),
    imageInputSupported: raw.imageInputSupported === true,
    fileInputSupported: raw.fileInputSupported === true,
    plugins: Array.isArray(raw.plugins) ? raw.plugins as FleetSession["plugins"] : [],
    pluginSkills: Array.isArray(raw.pluginSkills) ? raw.pluginSkills as FleetSession["pluginSkills"] : [],
    collaborationModes: Array.isArray(raw.collaborationModes) ? raw.collaborationModes.filter(value => value === "default" || value === "plan") as string[] : [],
    cloudImageRevision: integer(raw.cloudImageRevision),
    queueVersion: integer(raw.queueVersion),
    activeTurnId: typeof raw.activeTurnId === "string" ? raw.activeTurnId : null,
    controlLease: mapLease(raw.controlLease, clientSessionId),
    ...(actions ? { actions } : {}),
  };
}

export function mapCommandReceipt(rawValue: unknown): CommandReceipt {
  const raw = record(rawValue);
  const error = record(raw.error);
  return {
    id: string(raw.commandId), type: string(raw.type), state: string(raw.state, "unknown"),
    clientMutationId: string(raw.clientMutationId) || undefined,
    nativeTurnId: string(record(raw.result).nativeTurnId) || undefined,
    payloadDeleted: raw.payloadState === "deleted" || undefined,
    outcome: typeof raw.outcome === "string" ? raw.outcome : undefined,
    createdAt: string(raw.createdAt), updatedAt: string(raw.updatedAt) || undefined,
    message: string(error.message, string(raw.message)) || null,
    errorCode: string(error.code) || undefined,
    prompt: raw.payloadState === "deleted" ? null : string(record(raw.payload).prompt) || null,
    deletionPreview: raw.payloadState !== "deleted" && raw.type === "thread.delete.preview" ? record(raw.result).deletionPreview as CommandReceipt["deletionPreview"] : undefined,
    writerReleased: raw.type === "thread.release" && record(raw.result).writerReleased === true,
    grokResult: raw.payloadState !== "deleted" && raw.type === "grok.manage" ? record(raw.result).grokResult as CommandReceipt["grokResult"] : undefined,
    codexResult: raw.payloadState !== "deleted" && raw.type === "codex.manage" ? record(raw.result).codexResult as CommandReceipt["codexResult"] : undefined,
    inspection: raw.payloadState !== "deleted" && raw.type === "codex.inspect" ? record(raw.result).inspection as CommandReceipt["inspection"] : undefined,
  };
}

function mapHostOperation(value: unknown): HostOperation {
  const raw = record(value);
  return { id: string(raw.operationId), type: string(raw.type) as MaintenanceType,
    ...(typeof raw.waitMs === "number" && raw.waitMs > 0 ? { waitMs: Math.min(raw.waitMs, 5_000) } : {}),
    state: string(raw.state, "unknown") as HostOperation["state"], createdAt: string(raw.createdAt), updatedAt: string(raw.updatedAt), expiresAt: string(raw.expiresAt) || undefined, result: raw.result ? record(raw.result) : null, error: raw.error ? { code: string(record(raw.error).code), message: string(record(raw.error).message) } : null };
}

function toolResultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(toolResultText).filter(Boolean).join("\n");
  const row = record(value);
  if (typeof row.text === "string") return row.text;
  if (typeof row.content === "string") return row.content;
  if (row.content !== undefined && row.content !== value) return toolResultText(row.content);
  return "";
}

function eventBody(type: string, item: JsonObject, payload: JsonObject): string | null {
  if (type === "approval.resolved" && payload.resolution === "expired") return t("等待审批超过 10 分钟，待批准操作已取消。此前已完成的操作不会回滚。");
  if (string(record(record(payload.turn).error).code) === "APPROVAL_EXPIRED") return t("审批等待超时，本轮未确认完成。请检查实际结果后再继续，系统不会自动重发任务。");
  if (item.type === "imageGeneration") return list(item.content).map(record).filter(entry => entry.type === "text").map(entry => string(entry.text)).filter(Boolean).join("\n") || null;
  if (item.type === "userMessage") {
    const body = list(item.content)
      .map((entry) => string(record(entry).text))
      .filter(Boolean)
      .join("\n");
    return body || null;
  }
  if (item.type === "agentMessage" || item.type === "plan") return string(item.text) || null;
  if (item.type === "reasoning") return list(item.summary).map((entry) => string(entry)).filter(Boolean).join("\n") || string(item.text) || null;
  if (type === "turn.failed" && string(record(record(payload.turn).error).code).startsWith("ANTIGRAVITY_")) return t(string(payload.message)) || null;
  if (typeof payload.message === "string") return payload.message;
  if (type === "agent.warning" && typeof payload.detail === "string") return payload.detail || null;
  return null;
}

function eventTitle(type: string, item: JsonObject, payload: JsonObject): string {
  if (type === "command.result" && payload.operation === "approval.decide_once" && payload.assistedAuto === true && payload.delivered === true) return t("面板已自动允许本次操作");
  if (type === "approval.resolved" && payload.resolution === "expired") return t("审批已超时");
  if (string(record(record(payload.turn).error).code) === "APPROVAL_EXPIRED") return t("本轮因审批超时结束");
  if (type === "turn.completed" && record(payload.turn).status === "interrupted") return t("Turn 已取消");
  if (type === "turn.completed" && record(payload.turn).status === "failed") return t("Turn 失败");
  if (item.type === "imageGeneration") return t("图片生成");
  if (item.type === "userMessage") return t("你");
  if (item.type === "agentMessage") return "Codex";
  if (item.type === "plan") return t("计划");
  if (item.type === "reasoning") return t("推理摘要");
  if (item.type === "commandExecution") return t("命令执行");
  if (item.type === "mcpToolCall") {
    if (string(record(item.arguments).command)) return `${t("命令执行")}${item.tool && item.tool !== "tool result" ? ` · ${string(item.tool)}` : ""}`;
    return (item.tool === "tool result" ? t("工具输出") : string(item.tool)) || t("工具调用");
  }
  if (item.type === "fileChange") return t("文件变更");
  const titles: Record<string, string> = {
    "thread.started": t("受管 Thread 已创建"),
    "turn.started": t("Turn 开始"),
    "turn.completed": t("本轮结束"),
    "turn.failed": t("Turn 失败"),
    "turn.interrupted": t("Turn 已取消"),
    "turn.error": t("任务错误"),
    "turn.diff.final": t("最终变更"),
    "approval.requested": t("等待一次性审批"),
    "approval.resolved": t("审批请求已结束"),
    "command.result": t("远端命令结果"),
    "agent.warning": t("Agent 警告"),
    "codex.model_rerouted": t("原生模型已切换"), "codex.mcp_progress": t("MCP 工具进度"), "codex.hook_status": t("Hook 状态"), "codex.auth_recovery": t("原生认证恢复"), "codex.mcp_auth": t("MCP 授权状态"), "codex.mcp_status": t("MCP 连接状态"),
  };
  return titles[type] ?? type;
}

function diffSummary(diff: string): TimelineEvent["diff"] {
  if (!diff) return null;
  const lines = diff.split("\n");
  return {
    additions: lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length,
    deletions: lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length,
    files: new Set(lines.filter((line) => line.startsWith("diff --git "))).size || 1,
  };
}

function codexStatus(type: string, payload: JsonObject): Pick<TimelineEvent, "title" | "body" | "routineCodexStatus" | "mcpStartupFailure"> | undefined {
  if (type === "thread.status_changed") {
    const {type: state, activeFlags} = record(payload.status);
    const flags = list(activeFlags);
    const title = t("会话状态");
    if (state === "systemError") return {title, body: t("会话出错")};
    if (state === "active" && flags.length) {
      const labels: string[] = [];
      if (flags.includes("waitingOnApproval")) labels.push(t("等待一次性审批"));
      if (flags.includes("waitingOnUserInput")) labels.push(t("等待回答"));
      return {title, body: labels.join(" · ") || t("状态待确认")};
    }
    const body = state === "active" ? t("执行中") : state === "idle" ? t("空闲") : state === "notLoaded" ? t("会话未加载") : null;
    return {title, body, routineCodexStatus: Boolean(body) || !state};
  }
  if (type !== "codex.mcp_status") return;
  const legacy = string(payload.message).match(/^(.+) · (starting|ready|failed|cancelled)$/);
  const name = string(payload.serverName) || legacy?.[1] || null;
  const status = string(payload.status) || legacy?.[2];
  if (status === "failed") {
    const reauth = payload.failureReason === "reauthenticationRequired";
    const category = reauth ? "reauthenticationRequired" : string(payload.failureCategory);
    const reason = category === "timeout" ? t("MCP 启动超时")
      : category === "authentication" ? t("MCP 认证失败")
      : category === "permissionDenied" ? t("MCP 启动权限不足")
      : category === "notFound" ? t("MCP 命令或文件找不到")
      : category === "connectionRefused" ? t("MCP 连接被拒绝")
      : category === "connectionClosed" ? t("MCP 进程或连接提前关闭")
      : category === "handshake" ? t("MCP 握手失败")
      : category === "other" ? t("MCP 原生报错，请查看宿主机日志")
      : t("原生未上报");
    return {
      title: reauth ? t("MCP 需要重新授权") : t("MCP 连接失败"),
      body: name && !reauth ? `${name} · ${reason}` : name,
      ...(name ? { mcpStartupFailure: { serverName: name, category } } : {}),
    };
  }
  if (status === "cancelled") return {title: t("MCP 连接已取消"), body: name};
  const label = status === "starting" ? t("正在连接") : status === "ready" ? t("已连接") : null;
  return {title: t("MCP 连接状态"), body: [name, label].filter(Boolean).join(" · ") || null, routineCodexStatus: Boolean(label) || !status};
}

export function mapEvent(rawValue: unknown): TimelineEvent {
  const raw = record(rawValue);
  const payload = record(raw.payload);
  const item = record(payload.item);
  const type = string(raw.type, "unknown");
  const commandDetail = record(payload.detail);
  const commandError = type === "command.result"
    ? record(commandDetail.error ?? (typeof commandDetail.code === "string" ? commandDetail : undefined))
    : {};
  const commandFailure = typeof commandError.code === "string" && typeof commandError.message === "string";
  const ownershipFailure = commandFailure && ["THREAD_WRITER_BUSY", "PROVIDER_NATIVE_BUSY", "PROVIDER_OWNERSHIP_UNKNOWN"].includes(String(commandError.code));
  const commandFailureBody = ownershipFailure
    ? `${t("任务未启动")}：${commandError.code === "THREAD_WRITER_BUSY"
      ? t("原生 Codex 后台或其他客户端仍持有此会话的写入权。关闭窗口不一定释放占用，请在占用端结束使用并等待后台释放后重新发送。")
      : commandError.code === "PROVIDER_NATIVE_BUSY"
        ? t("主机检测到该智能体的其他原生进程，请先确认并释放占用，再重新发送。")
        : t("无法确认主机上的原生进程归属，本次未发送任务，请检查主机后重试。")} (${commandError.code})`
    : commandFailure ? `${commandError.message} (${commandError.code})` : null;
  const itemType = string(item.type);
  const generatedUrl = `/api/sessions/${string(raw.logicalSessionId)}/files?generatedEvent=${string(raw.eventId)}`;
  const streamedImage = itemType === "imageGeneration" && item.status === "completed" && item.imageState === "streamed" && isStreamedGeneratedImage(generatedUrl) ? generatedUrl : undefined;
  const actor = itemType === "userMessage"
    ? "user"
    : ["agentMessage", "plan", "reasoning", "imageGeneration"].includes(itemType)
      ? "agent"
      : "system";
  const diffText = string(payload.diff, string(payload.finalDiff));
  const usageCounts = (value: unknown): TokenCounts | undefined => {
    const source = record(value);
    const counts = {
      inputTokens: source.inputTokens,
      outputTokens: source.outputTokens,
      cachedInputTokens: source.cachedInputTokens,
      reasoningOutputTokens: source.reasoningOutputTokens,
      totalTokens: source.totalTokens,
    };
    if (!Object.values(counts).every((count) => Number.isSafeInteger(count) && Number(count) >= 0)) return undefined;
    const normalized = Object.fromEntries(Object.entries(counts).map(([key, count]) => [key, Number(count)])) as unknown as TokenCounts;
    if (normalized.cachedInputTokens > normalized.inputTokens) return undefined;
    return normalized;
  };
  const reportedUsageTotal = usageCounts(record(payload.usage).total);
  const reportedUsageLast = usageCounts(record(payload.usage).last);
  const usageKeys: (keyof TokenCounts)[] = ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens", "totalTokens"];
  const nativeUsage = type === "thread.usage" && reportedUsageTotal && reportedUsageLast
    && usageKeys.every((key) => reportedUsageLast[key] <= reportedUsageTotal[key])
    ? { total: reportedUsageTotal, last: reportedUsageLast }
    : undefined;
  return {
    id: string(raw.eventId, `${integer(raw.sessionSeq)}-${type}`),
    commandId: type === "command.result" || type === "turn.started" ? string(payload.commandId) || undefined : undefined,
    ...(type === "turn.completed" && Array.isArray(payload.pendingCommandIds) ? {pendingCommandIds:payload.pendingCommandIds.filter((id):id is string=>typeof id==="string")} : {}),
    ...(payload.backgroundResultReceipt === true ? {backgroundResultReceipt:true} : {}),
    nativeThreadId: string(raw.nativeThreadId) || undefined,
    nativeTurnId: string(raw.nativeTurnId) || undefined,
    nativeItemId: string(raw.nativeItemId, string(item.id)) || undefined,
    executionSegmentId: string(raw.executionSegmentId) || undefined,
    sessionSeq: integer(raw.sessionSeq),
    type,
    occurredAt: string(raw.occurredAt, new Date().toISOString()),
    actor,
    itemType: itemType || undefined,
    ...(item.source === "workspace_snapshot" ? {changeSource:"workspace_snapshot",changeLimited:item.limited===true,changeSupported:item.supported===true}:{}),
    title: commandFailure ? t("请求未执行成功") : eventTitle(type, item, payload),
    ...(type === "thread.history.order" ? {historyOrder:list(payload.items).map(record).filter(x=>typeof x.itemId === "string" && Number.isSafeInteger(x.index)).map(x=>({itemId:String(x.itemId),index:Number(x.index),...(typeof x.occurredAt === "string" ? {occurredAt:x.occurredAt} : {})}))} : {}),
    images: raw.payloadState === "deleted" || raw.payloadState === "suppressed" ? [] : streamedImage ? [streamedImage] : list(item.content).map(record).filter(entry => entry.type === "image" && (itemType === "imageGeneration" ? isGeneratedImage(entry.url) : (isInlineImage(entry.url) || isStoredEventImage(entry.url)))).slice(0, 4).map(entry => entry.url as string),
    body: commandFailureBody ?? eventBody(type, item, payload),
    payloadState: raw.payloadState === "deleted" || raw.payloadState === "suppressed" ? raw.payloadState : "present",
    status: commandFailure ? (payload.state === "unknown" ? "unknown" : "failed") : string(item.status, string(record(payload.turn).status)) || null,
    command: itemType === "commandExecution" ? string(item.command) || null : itemType === "mcpToolCall" ? string(record(item.arguments).command) || (item.tool === "tool result" ? null : string(item.tool)) || null : null,
    output: itemType === "commandExecution" ? string(item.aggregatedOutput) || null : itemType === "mcpToolCall" ? toolResultText(item.result) || null : null,
    diff: diffSummary(diffText),
    fileChanges: itemType === "fileChange" ? list(item.changes).map(record).map(change=>({path:string(change.path),diff:string(change.diff)})) : undefined,
    nativeUsage,
    ...codexStatus(type, raw.payloadState === "deleted" || raw.payloadState === "suppressed" ? {} : payload),
  };
}

function commandText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((item) => string(item)).filter(Boolean).join(" ") || null;
  return null;
}

function approvalPaths(action: JsonObject): string[] {
  const direct = list(action.paths).map((value) => string(value)).filter(Boolean);
  const changes = list(action.changes).map((value) => string(record(value).path)).filter(Boolean);
  const fileChanges = Array.isArray(action.fileChanges)
    ? action.fileChanges.map((value) => string(record(value).path)).filter(Boolean)
    : Object.keys(record(action.fileChanges));
  return [...new Set([...direct, ...changes, ...fileChanges, ...(typeof action.grantRoot === "string" ? [action.grantRoot] : [])])];
}

export function mapApproval(rawValue: unknown, sessions: FleetSession[], machines: Machine[], projects: Project[]): Approval {
  const raw = record(rawValue);
  const context = record(raw.context);
  const action = record(context.action ?? context.context ?? context);
  const network = record(action.networkApprovalContext);
  const logicalSessionId = string(raw.logicalSessionId);
  const session = sessions.find((item) => item.id === logicalSessionId);
  const planExit = session?.provider === "claude" && action.toolName === "ExitPlanMode"
    ? { plan: string(record(action.input).plan), executionPermissionMode: string(action.executionPermissionMode) || undefined }
    : undefined;
  const machine = machines.find((item) => item.id === session?.machineId);
  const project = projects.find((item) => item.id === session?.projectId);
  const command = commandText(action.command ?? action.cmd ?? action.parsedCmd);
  const paths = approvalPaths(action);
  const riskText = string(action.risk, string(action.reason)).toLowerCase();
  const risk = /high|danger|destructive|sudo|delete|outside|network/.test(riskText) || /(^|\s)(rm|sudo)\s/.test(command ?? "")
    ? "high"
    : /low|read.only|只读/.test(riskText)
      ? "low"
      : "medium";
  const rawState = string(raw.state, "pending");
  const status: Approval["status"] = rawState === "pending" ? "pending" : "decided";
  const expiresAt = string(context.expiresAt, new Date(Date.parse(string(raw.createdAt, new Date().toISOString())) + 5 * 60_000).toISOString());
  return {
    id: string(raw.approvalId),
    assistedAuto: typeof action.assistedAutoTurnId === "string" && session?.provider === "antigravity",
    planExit,
    grokPlan: session?.provider === "grok" && action.kind === "user_input" && action.toolName === "exit_plan_mode" && typeof action.planContent === "string" && action.planContent.length <= 64000 ? action.planContent : undefined,
    networkTarget: string(network.host) ? `${string(network.protocol, "network")} · ${string(network.host)}` : undefined,
    additionalPermissions: action.kind === "permissions" ? JSON.stringify(action.permissions, null, 2) : string(action.additionalPermissions) || undefined,
    grantScope: action.kind === "permissions" ? "turn" : undefined,
    logicalSessionId,
    approvalVersion: integer(raw.approvalVersion, 1),
    type: action.kind === "user_input" ? "user_input" : command ? "command" : "file_change",
    questions: action.kind === "user_input" ? list(action.questions).map((value) => {
      const question = record(value);
      return { id: string(question.id), header: string(question.header), question: string(question.question), ...(question.multi === true ? { multi: true } : {}), options: list(question.options).map((v) => { const o = record(v); return { label: string(o.label), description: string(o.description) }; }) };
    }) : undefined,
    status,
    machineName: machine?.name ?? session?.machineName ?? t("未知主机"),
    projectAlias: project?.alias ?? session?.projectAlias ?? t("未知项目"),
    cwd: string(action.cwd, project?.pathHint ?? t("路径未上报")),
    summary: planExit ? t("是否结束计划并开始执行？") : action.kind === "user_input" ? t("{0} 等待你的回答", agentName(session?.provider)) : string(action.reason, command ? t("执行命令需要确认") : paths.length ? t("写入文件需要确认") : t("操作需要确认")),
    command,
    paths,
    risk,
    policyVersion: string(context.policyVersion, "remote-restricted-v1"),
    actionHash: string(raw.actionHash),
    appServerEpoch: string(raw.appServerEpoch),
    expiresAt,
  };
}

export function mapEnrollment(rawValue: unknown): Enrollment {
  const envelope = record(rawValue);
  const raw = Object.keys(record(envelope.enrollment)).length > 0 ? record(envelope.enrollment) : envelope;
  const machine = record(raw.machine);
  const pairing = record(raw.pairing);
  const rawStatus = string(raw.status, string(raw.state));
  const statusAliases: Record<string, EnrollmentStatus> = {
    created: "pending",
    waiting: "pending",
    pending: "pending",
    claimed: "claimed",
    awaiting_confirmation: "claimed",
    confirmed: "confirmed",
    completed: "redeemed",
    redeemed: "redeemed",
    expired: "expired",
    cancelled: "cancelled",
    revoked: "cancelled",
  };
  const id = string(raw.enrollmentId, string(raw.id));
  const status = statusAliases[rawStatus];
  const expiresAt = string(raw.expiresAt);
  if (!id || status === undefined || !expiresAt || !Number.isFinite(Date.parse(expiresAt))) {
    throw new ApiError(t("控制面返回了不完整的配对状态，请重试"), 502, "INVALID_ENROLLMENT_RESPONSE");
  }
  const rawReachability = string(raw.machineReachability);
  const machineReachability = ["offline", "connecting", "online", "reconnecting"].includes(rawReachability)
    ? rawReachability as NonNullable<Enrollment["machineReachability"]>
    : undefined;
  return {
    id,
    bootstrapSecret: string(raw.bootstrapSecret) || undefined,
    claimUrl: string(raw.claimUrl) || undefined,
    status,
    machineName: string(machine.name, string(raw.machineName)) || undefined,
    os: [string(machine.platform, string(raw.platform)), string(machine.platformRelease, string(raw.platformRelease))].filter(Boolean).join(" ") || undefined,
    arch: string(machine.architecture, string(raw.architecture)) || undefined,
    fingerprint: string(raw.publicKeyFingerprint, string(pairing.publicKeyFingerprint, string(raw.fingerprint))) || undefined,
    verificationPhrase: string(raw.verificationPhrase, string(pairing.verificationPhrase)) || undefined,
    machineId: string(raw.machineId) || undefined,
    machineReady: raw.machineReady === true,
    discovery: mapDiscovery(raw.discovery),
    ...(machineReachability === undefined ? {} : { machineReachability }),
    ...(typeof raw.projectCount === "number" && Number.isSafeInteger(raw.projectCount) && raw.projectCount >= 0
      ? { projectCount: raw.projectCount }
      : {}),
    ...(typeof raw.recoveryExpiresAt === "string" && Number.isFinite(Date.parse(raw.recoveryExpiresAt))
      ? { recoveryExpiresAt: raw.recoveryExpiresAt }
      : {}),
    expiresAt,
  };
}

let loginAppleWeb: boolean | undefined;
let inlineSession: JsonObject | undefined;
let inlineSessionReceivedAt = 0;
interface PanelSections {
  version: string;
  clientSessionId: string;
  userId: string;
  machines: unknown[];
  projects: unknown[];
  sessionCatalogs: unknown[];
  recentSessions: unknown[];
  activitySessions: unknown[];
}
let panelSections: PanelSections | undefined;
// Each poller owns its signal. Closing the panel releases its receipts.
let operationReads = new WeakMap<AbortSignal, Map<string, ValidatedRead<JsonObject>>>();

// Only keep the last opted-in response in memory. Never reuse auth, CSRF,
// approvals or deep-link history. The server indexes heartbeats by the exact
// ordered machine list covered by the catalog digest.
function restorePanelSections(body: JsonObject, prior?: PanelSections): PanelSections | undefined {
  if (!("panelSections" in body)) return undefined;
  const version = string(body.panelSections);
  const auth = record(body.auth);
  const clientSessionId = string(auth.clientSessionId);
  const userId = string(record(auth.user).userId);
  const invalid = () => new ApiError(t("控制面返回了无效响应，请重试"), 502, "INVALID_RESPONSE");
  if (!/^v1(?:\.[\w-]{43}){2}$/.test(version) || !clientSessionId || !userId) throw invalid();
  const [, catalog, sessions] = version.split(".");
  const cached = prior?.clientSessionId === clientSessionId && prior.userId === userId ? prior : undefined;
  if ("machineHeartbeats" in body) {
    const timestamps = body.machineHeartbeats;
    if (!cached || cached.version.split(".")[1] !== catalog || !Array.isArray(timestamps) || timestamps.length !== cached.machines.length) throw invalid();
    body.machines = cached.machines.map((machine, index) => ({ ...record(machine), lastHeartbeatAt: timestamps[index] }));
    body.projects = cached.projects;
    body.sessionCatalogs = cached.sessionCatalogs;
  }
  if (!("recentSessions" in body) && cached && cached.version.split(".")[2] === sessions) {
    body.recentSessions = cached.recentSessions;
    body.activitySessions = cached.activitySessions;
  }
  const { machines, projects, sessionCatalogs, recentSessions, activitySessions } = body;
  if (!Array.isArray(machines) || !Array.isArray(projects) || !Array.isArray(sessionCatalogs)
    || !Array.isArray(recentSessions) || !Array.isArray(activitySessions)) throw invalid();
  return { version, clientSessionId, userId, machines, projects, sessionCatalogs, recentSessions, activitySessions };
}

function clearPanelSession() {
  panelGeneration++;
  csrfSessionId = "";
  rememberCsrf("");
  dashboardCache = undefined;
  panelSections = undefined;
  operationReads = new WeakMap();
  inlineSession = undefined;
  activeDetailReads.clear();
  detailBodies = new WeakMap();
}

async function loadDashboard(): Promise<Dashboard> {
  const generation = panelGeneration;
  const signal = timeoutSignal(undefined, 30_000);
  const prior = panelSections;
  const result = await requestPanelBootstrap(signal, undefined, dashboardCache ? prior?.version ?? "v1" : undefined);
  requirePanelGeneration(generation);
  if (!result.authenticated) {
    loginAppleWeb = result.appleWeb;
    clearPanelSession();
    throw new ApiError("Authentication is required", 401, "AUTH_REQUIRED");
  }
  // Drop an invalid baseline so the next normal retry obtains a complete copy.
  if (prior === panelSections) panelSections = undefined;
  const sections = restorePanelSections(result.body, prior);
  const dashboard = await decodePanelBootstrap(result, signal);
  if (dashboard === dashboardCache) panelSections = sections;
  return dashboard;
}

export async function decodePanelBootstrap(result: Extract<PanelBootstrap, { authenticated: true }>, signal = timeoutSignal(undefined, 30_000)): Promise<Dashboard> {
  const generation = panelGeneration;
  const read = { cache: "no-store" as const, signal };
  let rawDashboard = result.body;
  let rawStatus = record(rawDashboard.auth);
  if (!("auth" in rawDashboard)) {
    // A preceding release ignores bootstrap=1. Verify the identity, then read
    // its dashboard rather than associating an earlier response with a new login.
    rawStatus = await request<JsonObject>("/api/auth/status", read);
    if (rawStatus.authenticated === true) rawDashboard = await request<JsonObject>("/api/dashboard?view=panel", read);
  } else {
    if (typeof rawStatus.clientSessionId !== "string" || !rawStatus.clientSessionId || !result.csrfToken || !string(record(rawStatus.user).userId)) {
      throw new ApiError(t("控制面返回了无效响应，请重试"), 502, "INVALID_RESPONSE");
    }
  }
  if (rawStatus.authenticated !== true) {
    if (rawStatus.authenticated === false) {
      clearPanelSession();
      throw new ApiError("Authentication is required", 401, "AUTH_REQUIRED");
    }
    throw new ApiError(t("控制面返回了无效响应，请重试"), 502, "INVALID_RESPONSE");
  }
  // Older control planes ignore the view parameter. Read their separate endpoints
  // only when the dashboard lacks the corresponding data.
  const [projectRows, approvalRows, sessionRows] = await Promise.all([
    Array.isArray(rawDashboard.projects) ? rawDashboard.projects :
      request<JsonObject>("/api/projects?limit=100&compact=1", read).then(raw => list(raw.items ?? raw.projects)),
    Array.isArray(rawDashboard.approvals) ? rawDashboard.approvals :
      request<JsonObject>("/api/approvals?state=pending", read).then(raw => list(raw.approvals)),
    Array.isArray(rawDashboard.recentSessions) ? rawDashboard.recentSessions :
      request<JsonObject>("/api/sessions?limit=100&compact=1", read).then(raw => list(raw.items ?? raw.sessions)),
  ]);
  const me = record(rawStatus.user);
  const clientSessionId = string(rawStatus.clientSessionId);
  const projects = projectRows.map(mapProject);
  const machines = list(rawDashboard.machines).map((machine) => mapMachine(machine, projects));
  const mapSummary = (row: unknown) => mapSession(expandSessionCatalog(row, rawDashboard.sessionCatalogs), machines, projects, clientSessionId);
  const sessionById = new Map<string, FleetSession>();
  for (const row of sessionRows) {
    const session = mapSummary(row);
    sessionById.set(session.id, session);
  }
  const activitySessions = list(rawDashboard.activitySessions).map(row => {
    if (typeof row === "string") {
      const session = sessionById.get(row);
      if (!session) throw new ApiError(t("控制面返回了无效响应，请重试"), 502, "INVALID_RESPONSE");
      return session;
    }
    const session = mapSummary(row);
    if (Array.isArray(rawDashboard.recentSessions)) sessionById.set(session.id, session);
    return session;
  });
  const sessions = [...sessionById.values()];
  const approvals = approvalRows.map((approval) => mapApproval(approval, sessions, machines, projects));
  const counts = record(rawDashboard.counts);
  const rawProfile = record(rawDashboard.compatibilityProfile);
  const email = string(me.email);
  const dashboard: Dashboard = {
    user: {
      id: string(me.userId),
      platformAdmin: boolean(me.platformAdmin),
      email,
      displayName: email.split("@")[0] || "Admin",
      clientSessionId,
    },
    machines,
    sessions,
    pendingApprovals: approvals,
    pendingCommits: list(rawDashboard.pendingCommits).flatMap(value => {
      const item = record(value);
      if (!string(item.id) || !string(item.projectId)) return [];
      return [{id:string(item.id),projectId:string(item.projectId),machineId:string(item.machineId),machineName:string(item.machineName),projectAlias:string(item.projectAlias),path:string(item.path),checkedAt:string(item.checkedAt),dismissalToken:string(item.dismissalToken)||undefined,previewSupported:boolean(item.previewSupported),projects:list(item.projects).map(value=>{const p=record(value);return {id:string(p.id),alias:string(p.alias),provider:isProviderId(p.provider)?p.provider:"codex" as const,cwd:string(p.cwd),worktree:boolean(p.worktree),canCreate:boolean(p.canCreate)};})}];
    }),
    activitySessions: Array.isArray(rawDashboard.activitySessions) ? activitySessions : sessions,
    compatibilityProfile: {
      profileVersion: string(rawProfile.profileVersion, t("未发布")),
      validationStatus: rawProfile.validationStatus === "verified" ? "verified" : "unknown",
      protocol: string(rawProfile.protocol, "codex-app-server-v2"),
      minimumCodexVersion: string(rawProfile.minimumCodexVersion, "unknown"),
      managedCodexVersion: string(rawProfile.managedCodexVersion, "unknown"),
      schemaHash: string(rawProfile.schemaHash),
      lastValidatedAt: string(rawProfile.lastValidatedAt),
      upgradePolicy: rawProfile.upgradePolicy === "when-promoted" ? "when-promoted" : "unknown",
    },
    stats: {
      liveMachines: integer(counts.onlineMachines, machines.filter((machine) => machine.reachability === "live").length),
      runningTurns: integer(counts.activeSessions, sessions.filter((session) => session.state.currentTurn === "in_progress").length),
      approvals: integer(counts.pendingApprovals, approvals.length),
    },
    serverTime: new Date().toISOString(),
  };
  requirePanelGeneration(generation);
  if (result.csrfToken && "auth" in rawDashboard) {
    if (csrfSessionId && csrfSessionId !== clientSessionId) clearPanelSession();
    csrfSessionId = clientSessionId;
    rememberCsrf(result.csrfToken);
    loginAppleWeb = typeof rawStatus.appleWeb === "boolean" ? rawStatus.appleWeb : undefined;
  }
  inlineSession = rawDashboard.openSession ? record(rawDashboard.openSession) : undefined;
  inlineSessionReceivedAt = result.receivedAt;
  dashboardCache = dashboard;
  notifyNetworkReachable();
  return dashboard;
}

export interface RuntimeReleaseStatus {
  canControl?: boolean;
  configured: boolean; paused: boolean; workerOnline: boolean; phase: string; message: string;
  latestVersion?: string; lastCheckedAt?: string; nextCheckAt?: string;
  target?: { version: string; schemaHash?: string }; previous?: { version: string };
  checks: { name: string; state: string; detail: string }[];
  history: { at: string; version: string; result: string; message: string }[];
}


export interface ConclusionPage {
  title: string;
  provider: string;
  next: string | null;
  backfilling: boolean;
  items: Array<{ id: string; at: string; body: string }>;
}
const activeDetailReads = new Map<string, Promise<SessionDetail>>();
// The UI can merge newer command receipts and older pages into a SessionDetail.
// Revalidate its original server body, never those mutable presentation fields.
let detailBodies = new WeakMap<FleetSession, JsonObject>();
function historyPage(raw: JsonObject) {
  return { events: list(raw.items ?? raw.events).map(mapEvent), nextBeforeSeq: typeof raw.nextBeforeSeq === "number" ? raw.nextBeforeSeq : null, projectionEpoch: integer(raw.projectionEpoch), contentEpoch: integer(raw.contentEpoch), throughSeq: integer(raw.throughSeq) };
}
async function readSession(id: string, signal?: AbortSignal, previous?: SessionDetail): Promise<SessionDetail> {
    const initialHistory = previous?.session.id !== id;
    const recent = inlineSession?.id === id && initialHistory && performance.now() - inlineSessionReceivedAt < 15_000 ? inlineSession : undefined;
    inlineSession = undefined;
    if (recent?.error) {
      const denied = record(recent.error);
      throw new ApiError(string(denied.message), integer(denied.status), string(denied.code));
    }
    const suppliedDetail = record(recent?.detail);
    const inline = record(suppliedDetail.session).logicalSessionId === id && Array.isArray(record(recent?.history).items) ? recent : undefined;
    const prior = previous?.session.id === id ? detailBodies.get(previous.session) : undefined;
    const validator = prior && typeof prior.detailRevision === "string" ? { tag: `W/"${prior.detailRevision}"`, body: prior } : undefined;
    const [rawDetail, firstHistory] = await Promise.all([
      inline?.detail ? record(inline.detail) : request<JsonObject>(`/api/sessions/${encodeURIComponent(id)}?receiptPayload=summary&approvals=pending`, { signal, cache: "no-store" }, true, { prior: validator }),
      inline?.history ? historyPage(record(inline.history)) : initialHistory ? api.history(id, undefined, signal) : Promise.resolve(undefined),
    ]);
    const cached = dashboardCache;
    const machines = cached?.machines ?? [];
    const projects = machines.flatMap((machine) => machine.projects);
    const clientSessionId = cached?.user.clientSessionId ?? "";
    const rawSession = record(rawDetail.session);
    const session = mapSession(rawSession, machines, projects, clientSessionId);
    // Keep the cursor of persisted history, never the session summary's newer sequence.
    // A concurrent deletion/reprojection invalidates the speculative snapshot.
    let history = firstHistory?.projectionEpoch === session.projectionEpoch && firstHistory?.contentEpoch === session.contentEpoch ? firstHistory : undefined;
    const page = previous?.session.id === id ? previous.historyPage : undefined;
    const pagesPerRefresh = 3, eventsPerPage = 100;
    const headKnown = Number.isSafeInteger(rawSession.latestSessionSeq);
    if (previous && page && page.projectionEpoch === session.projectionEpoch && page.contentEpoch === session.contentEpoch
      && previous.session.cloudImageRevision === session.cloudImageRevision) {
      if (headKnown && session.sessionSeq === page.throughSeq) {
        history = { ...page, events: previous.events.filter(event => !event.id.startsWith("volatile-")) };
      } else if (!headKnown || session.sessionSeq - page.throughSeq <= pagesPerRefresh * eventsPerPage) {
        try {
          let cursor = page.throughSeq;
          const events = previous.events.filter(event => !event.id.startsWith("volatile-"));
          for (let count = 0; count < pagesPerRefresh; count++) {
            const query = new URLSearchParams({ limit: String(eventsPerPage), compact: "1", images: "links", afterSeq: String(cursor), projectionEpoch: String(page.projectionEpoch), contentEpoch: String(page.contentEpoch) });
            const raw = await request<JsonObject>(`/api/sessions/${encodeURIComponent(id)}/events?${query}`, { signal });
            events.push(...list(raw.items).map(mapEvent));
            const next = typeof raw.nextAfterSeq === "number" ? raw.nextAfterSeq : null;
            if (next === null) { history = { ...page, events, throughSeq: integer(raw.throughSeq) }; break; }
            if (next <= cursor) break;
            cursor = next;
          }
        } catch (error) {
          if (!(error instanceof ApiError && ["PROJECTION_EPOCH_CHANGED", "CONTENT_EPOCH_CHANGED", "INVALID_CURSOR"].includes(error.code ?? ""))) throw error;
        }
      }
    }
    // A long gap opens on the latest snapshot. Its backward cursor can still
    // reach the skipped range without downloading it on reconnect.
    // Older servers ignore the opt-in field. Keep their approval contract while
    // reading any required history in parallel.
    const [finalHistory, rawApprovals] = await Promise.all([
      history ? Promise.resolve(history) : api.history(id, undefined, signal),
      Array.isArray(rawDetail.approvals) ? Promise.resolve(rawDetail.approvals)
        : request<JsonObject>("/api/approvals?state=pending", { signal }).then(result => result.approvals),
    ]);
    history = finalHistory;
    if (typeof rawDetail.detailRevision === "string") {
      detailBodies.set(session, rawDetail);
      // Parallel history can finish just before the final event. Let the first
      // socket snapshot request that missing tail even if detail itself is current.
      if (!headKnown || history.throughSeq >= session.sessionSeq) session.detailRevision = rawDetail.detailRevision;
    }
    const approvals = list(rawApprovals).map((approval) => mapApproval(approval, [session], machines, projects));
    const machine = machines.find((item) => item.id === session.machineId);
    const releaseManagementSupported = session.actions?.release?.reasonCode !== "UNSUPPORTED_COMMAND" && (session.actions?.release !== undefined || versionAtLeast(machine?.agentVersion, "0.16.2"));
    const commands = list(rawDetail.commands).map(record);
    const queue: QueuedTurn[] = list(rawDetail.queue).map((value) => {
      const item = record(value);
      const linked = commands.find((command) => string(command.commandId) === string(item.commandId));
      const payload = record(linked?.payload);
      const rawState = string(item.state, "invalidated");
      const state = ["queued", "dispatching", "cancelled", "expired", "invalidated", "applied", "unknown"].includes(rawState)
        ? rawState as QueuedTurn["state"]
        : "invalidated";
      return {
        id: string(item.queueItemId),
        commandId: string(item.commandId),
        position: integer(item.position),
        state,
        waitingForHost: state === "dispatching" && string(linked?.state) === "accepted",
        prompt: string(payload.prompt, t("正文已删除")),
        createdAt: string(item.createdAt),
        expiresAt: string(item.expiresAt),
        mine: string(item.actorClientSessionId) === clientSessionId,
      };
    });
    const writable = session.state.ownership === "agentfleet_owned"
      && session.state.reachability === "live"
      && machine?.identity === "paired"
      && machine.compatibility === "compatible"
      && !session.state.unknownFreeze;
    let writeBlockedReason: string | null = null;
    if (session.state.ownership === "claimable") writeBlockedReason = t("先接管并同步这个宿主机会话");
    else if (session.state.ownership !== "agentfleet_owned") writeBlockedReason = t("等待主机上报可恢复的历史模式");
    else if (machine?.compatibility === "degraded_read_only") writeBlockedReason = t("主机安全状态要求只读");
    else if (machine?.compatibility !== "compatible") writeBlockedReason = t("主机版本或平台不兼容");
    else if (session.state.reachability !== "live") writeBlockedReason = t("等待主机恢复在线并完成对账");
    else if (session.state.unknownFreeze) writeBlockedReason = t("结果待核验，写入已冻结");
    return {
      session,
      progress: rawDetail.progress as SessionProgress | undefined,
      hostOnline: typeof rawSession.hostOnline === "boolean" ? rawSession.hostOnline : machine?.reachability === "live",
      runtimeSyncUntil: typeof rawSession.runtimeSyncUntil === "number" ? rawSession.runtimeSyncUntil : null,
      events: history.events,
      historyPage: { ...history, projectionEpoch: history.projectionEpoch || session.projectionEpoch, contentEpoch: history.contentEpoch || session.contentEpoch },
      approval: approvals.find((approval) => approval.logicalSessionId === id) ?? null,
      writable,
      writeBlockedReason,
      recoverySupported: Boolean(machine?.maintenanceCapabilities?.includes("session.reconcile")),
      commandRecoverySupported: machine?.maintenanceCapabilities?.includes("commands.reconcile") === true,
      releaseManagementSupported,
      releaseManagementBlockedReason: session.actions?.release?.message ?? (releaseManagementSupported ? null : t("当前 Agent 尚未支持取消接管，请在主机页面检查更新")),
      queue,
      commands: commands.map(mapCommandReceipt),
    };
}

export interface SwarmBoardData {
  title: string;
  members: {name: string; role: string; model: string; stopped: boolean}[];
  posts: {seq: number; author: string; time: string; text: string}[];
  partial: boolean;
}
export const api = {
  swarmBoard(id: string, signal?: AbortSignal) {
    return request<{provider: "antigravity"; board: SwarmBoardData | null}>(`/api/sessions/${encodeURIComponent(id)}/subagents`, {
      method: "POST", body: JSON.stringify({view: "swarm"}), signal,
    });
  },
  loginAppleWeb: () => loginAppleWeb,
  setFavorite(id: string, enabled: boolean) {
    return request(`/api/sessions/${encodeURIComponent(id)}/favorite`, { method: "PUT", body: JSON.stringify({enabled}) });
  },
  conclusions(id: string, before?: string, signal?: AbortSignal) {
    const path = `/api/sessions/${encodeURIComponent(id)}/conclusions`;
    return request<ConclusionPage>(before ? path + "?" + new URLSearchParams({ before }) : path, { signal });
  },
  totpStatus: () => request<{bound:boolean;recoveryCodesRemaining:number}>('/api/settings/totp/status'),
  totpBegin: (input: {code?:string;recoveryCode?:string;pendingId?:string}) => request<{id:string;secret:string;uri:string;expiresAt:string}>('/api/settings/totp/begin',{method:'POST',body:JSON.stringify(input)}),
  totpConfirm: (id:string,code:string) => request<{recoveryCodes:string[]}>('/api/settings/totp/confirm',{method:'POST',body:JSON.stringify({id,code})}),
  archives: (input:{kind:ArchiveKind;q?:string;machineId?:string;projectId?:string;offset?:number}) => request<ArchivePage>(`/api/archives?${new URLSearchParams(Object.entries(input).map(([k,v])=>[k,String(v)]))}`),
  archivePreview: (kind:ArchiveKind,id:string) => request<ArchivePreview>(`/api/${kind}s/${encodeURIComponent(id)}/delete-preview`),
  archiveMutation: (kind:ArchiveKind,id:string,action:ArchiveAction,input:{code:string;name?:string;version:string;requestId:string}) => request<{ok:boolean;cleanupState:string}>(`/api/${kind}s/${encodeURIComponent(id)}/${action}`,{method:'POST',body:JSON.stringify(input)}),
  videoStorage: (cursor?: string, signal?: AbortSignal) => request<VideoStoragePage>(`/api/settings/video-storage${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, {signal}),
  downloadVideo: (key:string) => request<{url:string;expiresIn:number}>("/api/settings/video-storage/download", {method:"POST",body:JSON.stringify({key})}),
  deleteVideo: (item:VideoObject) => request<{deleted:boolean}>("/api/settings/video-storage/delete", {method:"POST",body:JSON.stringify({key:item.key,etag:item.etag,bytes:item.bytes,modifiedAt:item.modifiedAt,confirm:true})}),
  storeLiveChat:(messages:import('./live-interactions').LiveEvent[],signal:AbortSignal)=>request('/api/live-chat',{method:'POST',body:JSON.stringify({messages}),signal:timeoutSignal(signal,10000)}),
  voiceDirectory:(filters:Record<string,string>,signal?:AbortSignal)=>request<VoiceDirectoryPage>('/api/voice-directory?'+new URLSearchParams(Object.entries(filters).filter(([,v])=>v)),{signal}),
  voiceTranscriptSettings:()=>request<{enabled:boolean;revision:number;retentionDays:number}>('/api/voice-transcript-settings'),
  saveVoiceTranscriptSettings:(input:{enabled:boolean;revision:number})=>request<{enabled:boolean;revision:number;retentionDays:number}>('/api/voice-transcript-settings',{method:'PUT',body:JSON.stringify(input)}),
  agentReleaseStatus: (signal?: AbortSignal) => request<{status:string;expectedVersion:string|null;publicVersion:string|null;checkedAt:string}>("/api/agent-release-status", {signal}),
  async voiceTasks(view='recover',cursor?:string,signal?:AbortSignal):Promise<import('./types').VoiceTaskPage> {
    const query=new URLSearchParams({view,...(cursor?{cursor}:{})});return request(`/api/voice-tasks?${query}`,{signal});
  },
  async cancelVoiceTodo(todoId:string,revision:number):Promise<import('./types').VoiceTaskRecord> {
    return request(`/api/voice-tasks/${encodeURIComponent(todoId)}`,{method:'PATCH',body:JSON.stringify({revision,state:'cancelled'})});
  },
  async acknowledgeVoiceTodo(todoId:string):Promise<import('./types').VoiceTaskRecord> {
    return request(`/api/voice-tasks/${encodeURIComponent(todoId)}/acknowledge`,{method:'POST',body:'{}'});
  },

  scheduledTasks: (projectId?: string) => request<{tasks: import("./types").ScheduledTask[]}>(`/api/scheduled-tasks${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  scheduledHistory: () => request<{runs:import("./types").ScheduledHistoryRun[]}>("/api/scheduled-runs"),
  scheduledTask: (id: string) => request<{task: import("./types").ScheduledTask; runs: import("./types").ScheduledRun[]}>(`/api/scheduled-tasks/${encodeURIComponent(id)}`),
  createScheduledTask: (input: {projectId:string;title:string;prompt:string;destinationSessionId?:string|null;schedule:import("./types").ScheduledTaskSchedule;timezone:string}) => request<{task:import("./types").ScheduledTask}>("/api/scheduled-tasks",{method:"POST",body:JSON.stringify(input)}),
  updateScheduledTask: (id:string,input:{projectId:string;title:string;prompt:string;destinationSessionId?:string|null;schedule:import("./types").ScheduledTaskSchedule;timezone:string;enabled:boolean}) => request<{task:import("./types").ScheduledTask}>(`/api/scheduled-tasks/${encodeURIComponent(id)}`,{method:"PUT",body:JSON.stringify(input)}),
  setScheduledTaskEnabled: (id:string,enabled:boolean) => request<{task:import("./types").ScheduledTask}>(`/api/scheduled-tasks/${encodeURIComponent(id)}/enabled`,{method:"POST",body:JSON.stringify({enabled})}),
  deleteScheduledTask: (id:string) => request<{ok:true}>(`/api/scheduled-tasks/${encodeURIComponent(id)}`,{method:"DELETE"}),
  scheduledNotifications: () => request<{notifications:import("./types").ScheduledNotification[];unread:number}>("/api/scheduled-notifications"),
  readScheduledNotifications: (id?:string) => request<{ok:true}>("/api/scheduled-notifications/read",{method:"POST",body:JSON.stringify(id?{id}:{})}),
  setDirectoryReminderEnabled: (id:string,enabled:boolean)=>request<{ok:boolean}>("/api/change-reminders/preference",{method:"PUT",body:JSON.stringify({id,enabled})}),
  directoryReminderSettings: (projectId:string,signal?:AbortSignal)=>request<{disabled:Array<{machineId:string;path:string}>}>(`/api/projects/${encodeURIComponent(projectId)}/change-reminders`,{signal}),
  directorySessions: (id:string,signal?:AbortSignal)=>request<{sessions:Array<{id:string;title:string;projectId:string;provider:string}>}>(`/api/change-reminders/sessions?id=${encodeURIComponent(id)}`,{signal}),
  async previewDirectoryChanges(id:string,mutationId:string,signal?:AbortSignal) {
    const r=await request<JsonObject>("/api/change-reminders/preview",{method:"POST",body:JSON.stringify({id,clientMutationId:mutationId}),signal});return mapHostOperation(r.operation);
  },
  dismissPendingCommit: (id: string, token: string) => request<{ok: boolean}>("/api/pending-commits/dismiss", {method: "POST", body: JSON.stringify({id, token})}),
  writingPreferences: (id?:string,signal?:AbortSignal) => request<WritingPreferencesState>(id ? `/api/sessions/${encodeURIComponent(id)}/writing-preferences` : '/api/settings/writing',{signal}),
  saveWritingPreferences: (settings:Partial<CompletionPreferences>|null,id?:string,signal?:AbortSignal) => request<WritingPreferencesState>(id ? `/api/sessions/${encodeURIComponent(id)}/writing-preferences` : '/api/settings/writing',{method:'PUT',body:JSON.stringify({settings}),signal}),
  writingMemory: (id: string, signal?: AbortSignal) => request<WritingMemoryState>(`/api/sessions/${encodeURIComponent(id)}/writing-memory`, { signal }),
  writingLearning: (id: string, enabled: boolean, scope: string) => request<WritingMemoryState>(`/api/sessions/${encodeURIComponent(id)}/writing-memory/preferences`, { method: "PUT", body: JSON.stringify({enabled,scope}) }),
  saveWritingEntry: (id: string, entry: {phrase:string;replacement:string;scope:string}, entryId?: string) => request<WritingMemoryState>(`/api/sessions/${encodeURIComponent(id)}/writing-memory${entryId ? `/${encodeURIComponent(entryId)}` : ""}`, {method:entryId ? "PUT" : "POST",body:JSON.stringify(entry)}),
  deleteWritingEntry: (id: string, entryId: string) => request<WritingMemoryState>(`/api/sessions/${encodeURIComponent(id)}/writing-memory/${encodeURIComponent(entryId)}`, {method:"DELETE"}),
  acceptWritingEntry: (id: string, entryId: string) => request<{ok:boolean}>(`/api/sessions/${encodeURIComponent(id)}/writing-memory/${encodeURIComponent(entryId)}/accepted`, {method:"POST"}),
  writingAI: () => request<WritingAISettings>("/api/settings/writing-ai"),
  saveWritingAI: (value: {endpoint:string;model:string;enabled:boolean;apiKey:string;clearKey:boolean}) => request<WritingAISettings>("/api/settings/writing-ai", {method:"PUT",body:JSON.stringify(value)}),
  writingSuggestions: (id: string, draft: string, signal: AbortSignal) => request<{suggestions:string[]}>(`/api/sessions/${encodeURIComponent(id)}/writing-suggestions`, {method:"POST",body:JSON.stringify({draft}),signal}),
  createSessionReference: (sourceId: string, signal?: AbortSignal) => request<SessionReferenceJob>("/api/session-references", { method: "POST", body: JSON.stringify({ sourceId }), signal }),
  sessionReferenceIdentity: (sourceId: string, signal?: AbortSignal) => request<SessionReferenceIdentity>("/api/session-references/identity", { method: "POST", body: JSON.stringify({ sourceId }), signal }),
  sessionReference: (id: string, signal?: AbortSignal) => request<SessionReferenceJob>(`/api/session-references/${encodeURIComponent(id)}`, { signal }),
  cancelSessionReference: (id: string) => request<{cancelled:boolean}>(`/api/session-references/${encodeURIComponent(id)}`, { method: "DELETE" }),
  writingNLP: (id: string, draft: string, signal: AbortSignal) => request<{suggestions:NLPSuggestion[]}>(`/api/sessions/${encodeURIComponent(id)}/writing-nlp`, {method:"POST",body:JSON.stringify({draft}),signal}),
  refreshQuota: (id:string) => request<{requested:boolean}>(`/api/machines/${encodeURIComponent(id)}/usage/refresh`,{method:"POST",body:"{}"}),
  usage: (scope: "session" | "project" | "machine", id: string, signal?: AbortSignal, provider: ProviderId = "codex", includeWorktrees = false, summaryOnly = false) => request<UsageSummary>(`/api/${scope === "session" ? "sessions" : scope === "project" ? "projects" : "machines"}/${encodeURIComponent(id)}/usage?provider=${provider}${includeWorktrees ? "&includeWorktrees=true" : ""}${summaryOnly ? "&view=summary" : ""}`, { signal }),
  async projectUsageSummaries(projects: {id: string; includeWorktrees: boolean}[], signal?: AbortSignal) {
    if (!projects.length) return [];
    const query = new URLSearchParams();
    for (const project of projects) query.append(project.includeWorktrees ? "family" : "project", project.id);
    try {
      const result = await request<{summaries: {id: string; includeWorktrees: boolean; usage: UsageSummary}[]}>(`/api/projects/usage-summaries?${query}`, { signal });
      if (!Array.isArray(result.summaries)) throw new ApiError("Invalid usage response", 502, "INVALID_RESPONSE");
      return result.summaries;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404 && error.code === "ROUTE_NOT_FOUND")) throw error;
      const results = await Promise.allSettled(projects.map(async project => ({
        ...project, usage: await api.usage("project", project.id, signal, "codex", project.includeWorktrees, true),
      })));
      if (signal?.aborted) throw signal.reason;
      if (results.every(result => result.status === "rejected")) throw (results[0] as PromiseRejectedResult).reason;
      return results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    }
  },
  imageSessions: (id: string, cursor = "", signal?: AbortSignal) => request<{sessions: import("./types").ImageSessionUsage[]; nextCursor: string | null}>(`/api/machines/${encodeURIComponent(id)}/images/sessions?cursor=${encodeURIComponent(cursor)}`, { signal }),
  async imageOperation(machineId: string, logicalSessionId: string, previewOperationId?: string): Promise<HostOperation> {
    const raw = await request<JsonObject>(`/api/machines/${encodeURIComponent(machineId)}/operations`, { method: "POST", body: JSON.stringify({type: previewOperationId ? "images.clean" : "images.preview", logicalSessionId, previewOperationId, clientMutationId: crypto.randomUUID()}) });
    return mapHostOperation(raw.operation);
  },
  async readImageOperation(operationId: string): Promise<HostOperation> {
    return mapHostOperation((await request<JsonObject>(`/api/operations/${encodeURIComponent(operationId)}`)).operation);
  },
  machineImages: (id: string, signal?: AbortSignal) => request<import("./types").CloudImageUsage>(`/api/machines/${encodeURIComponent(id)}/images`, { signal }),
  clearMachineImages: (id: string, revision: number) => request<import("./types").CloudImageUsage>(`/api/machines/${encodeURIComponent(id)}/images/clear`, { method: "POST", body: JSON.stringify({ revision, confirmCloudOnly: true }) }),
  adminUsers: (page: number, search: string, signal?: AbortSignal) => request<{ page: number; pages: number; total: number; users: AdminUser[] }>(`/api/admin/users?page=${page}&search=${encodeURIComponent(search)}`, { signal }),
  adminUserAction: (id: string, action: "disable" | "enable" | "revoke-sessions") => request<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}/actions`, { method: "POST", body: JSON.stringify({ action }) }),
  adminSystem: () => request<{ authMode: string; registration: string }>("/api/admin/system"),
  managedHosts: async(signal?:AbortSignal)=>{const result=await request<{machines:unknown[]}>('/api/machines',{signal});return result.machines.map(value=>mapMachine(value,[]));},
  managedReleases: (signal?:AbortSignal)=>request<{configured:boolean;channels:ManagedChannel[]}>('/api/managed-releases',{signal}),
  managedReleaseControl: (id:'claude'|'grok',body:{action:'check'}|{action:'publish'|'rollback';revision:number;releaseId:string})=>request<ManagedChannel>(`/api/managed-releases/${id}/control`,{method:'POST',body:JSON.stringify(body)}),
  runtimeRelease: (signal?: AbortSignal) => request<RuntimeReleaseStatus>("/api/runtime-release", { signal }),
  runtimeReleaseControl: (action: "check" | "pause" | "resume" | "rollback") => request<RuntimeReleaseStatus>("/api/runtime-release/control", { method: "POST", body: JSON.stringify({ action }) }),
  longTermPreferences: (signal?:AbortSignal)=>request<LongTermPreferenceList>('/api/long-term-preferences',{signal}),
  saveLongTermPreference: (input:Record<string,unknown>,id?:string)=>request<LongTermPreferenceList>('/api/long-term-preferences'+(id?'/'+encodeURIComponent(id):''),{method:id?'PATCH':'POST',body:JSON.stringify(input)}),
  deleteLongTermPreference: (id:string,revision:number)=>request<LongTermPreferenceList>('/api/long-term-preferences/'+encodeURIComponent(id),{method:'DELETE',body:JSON.stringify({revision})}),
  voicePreferences: (signal?: AbortSignal) => request<VoicePreferences>("/api/settings/codex/voice", { signal }),
  accountVoice: (machineId: string, signal?: AbortSignal) =>
    request<{ voice: string }>(`/api/settings/codex/voice/hosts/${encodeURIComponent(machineId)}`, { signal }),
  saveVoicePreferences: (input: { voice: string; revision: number }) => request<VoicePreferences>("/api/settings/codex/voice", { method: "PUT", body: JSON.stringify(input) }),
  runtimePreferences: (scope: import("./codex-settings").SettingsScope, id: string, signal?: AbortSignal) => request<import("./codex-settings").CodexPreferences>(scope === "workspace" ? "/api/settings/codex" : `/api/${scope === "machine" ? "machines" : scope === "project" ? "projects" : "sessions"}/${encodeURIComponent(id)}/codex-settings`, { signal }),
  saveRuntimePreferences: (scope: import("./codex-settings").SettingsScope, id: string, input: { scope: string; overrides: import("./codex-settings").FieldOverrides; revision: number }) => request<import("./codex-settings").CodexPreferences>(scope === "workspace" ? "/api/settings/codex" : `/api/${scope === "machine" ? "machines" : scope === "project" ? "projects" : "sessions"}/${encodeURIComponent(id)}/codex-settings`, { method: "PUT", body: JSON.stringify(input) }),
  codexPreferences: (id: string, signal?: AbortSignal) => request<import("./codex-settings").CodexPreferences>(`/api/sessions/${encodeURIComponent(id)}/codex-settings`, { signal }),
  machineCodexPreferences: (id: string, signal?: AbortSignal) => request<import("./codex-settings").CodexPreferences>(`/api/machines/${encodeURIComponent(id)}/codex-settings`, { signal }),
  saveMachineCodexPreferences: (id: string, input: { settings: import("./codex-settings").CodexSettings | null; revision: number }) => request<import("./codex-settings").CodexPreferences>(`/api/machines/${encodeURIComponent(id)}/codex-settings`, { method: "PUT", body: JSON.stringify(input) }),
  claudePreferences: (id:string,signal?:AbortSignal)=>request<import("./claude-preferences").ClaudePreferences>(`/api/sessions/${encodeURIComponent(id)}/claude-settings`,{signal}),
  saveClaudePreferences: (id:string,input:{settings:import("./claude-preferences").ClaudeSettings;revision:number})=>request<import("./claude-preferences").ClaudePreferences>(`/api/sessions/${encodeURIComponent(id)}/claude-settings`,{method:"PUT",body:JSON.stringify(input)}),
  antigravityPreferences: (id:string,signal?:AbortSignal)=>request<import("./antigravity-preferences").AntigravityPreferences>(`/api/sessions/${encodeURIComponent(id)}/antigravity-settings`,{signal}),
  saveAntigravityPreferences: (id:string,input:{settings:import("./antigravity-settings").AntigravitySettings;revision:number})=>request<import("./antigravity-preferences").AntigravityPreferences>(`/api/sessions/${encodeURIComponent(id)}/antigravity-settings`,{method:"PUT",body:JSON.stringify(input)}),
  devinPreferences: (id:string,signal?:AbortSignal)=>request<import("./antigravity-preferences").AntigravityPreferences>(`/api/sessions/${encodeURIComponent(id)}/devin-settings`,{signal}),
  saveDevinPreferences: (id:string,input:{settings:import("./devin-settings").DevinSettings;revision:number})=>request<import("./antigravity-preferences").AntigravityPreferences>(`/api/sessions/${encodeURIComponent(id)}/devin-settings`,{method:"PUT",body:JSON.stringify(input)}),
  grokPreferences: (id:string,signal?:AbortSignal)=>request<import("./grok-preferences").GrokPreferences>(`/api/sessions/${encodeURIComponent(id)}/grok-settings`,{signal}),
  saveGrokPreferences: (id:string,input:{settings:import("./grok-preferences").GrokSettings;revision:number})=>request<import("./grok-preferences").GrokPreferences>(`/api/sessions/${encodeURIComponent(id)}/grok-settings`,{method:"PUT",body:JSON.stringify(input)}),
  saveCodexPreferences: (id: string, input: { scope: string; settings: import("./codex-settings").CodexSettings | null; revision: number }) => request<import("./codex-settings").CodexPreferences>(`/api/sessions/${encodeURIComponent(id)}/codex-settings`, { method: "PUT", body: JSON.stringify(input) }),
  requestLoginCode: (email: string, locale: Locale | "zh", purpose?: "register") => request<{ challengeId: string; expiresIn: number; resendAfter: number }>(
    "/api/auth/request-code", { method: "POST", body: JSON.stringify({ email, locale, purpose }) }),
  async verifyLoginCode(challengeId: string, code: string) {
    clearPanelSession();
    await request<JsonObject>("/api/auth/verify-code", {
      method: "POST",
      body: JSON.stringify({ challengeId, code }),
    });
    return { dashboard: await loadDashboard() };
  },
  async registerAccount(challengeId: string, code: string, username: string, password: string) {
    clearPanelSession();
    await request<JsonObject>("/api/auth/register", {
      method: "POST", body: JSON.stringify({ challengeId, code, username, password }),
    });
    return { dashboard: await loadDashboard() };
  },
  async passwordLogin(username: string, password: string) {
    clearPanelSession();
    await request<JsonObject>("/api/auth/password/login", {
      method: "POST", body: JSON.stringify({ username, password }),
    });
    return { dashboard: await loadDashboard() };
  },
  async logout() {
    try {
      await request<JsonObject>("/api/auth/logout", { method: "POST" });
    } catch (error) {
      // An expired cookie is already logged out. A failed live-session logout must
      // keep its credentials so the user can retry instead of becoming stuck.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    clearPanelSession();
  },
  dashboard: loadDashboard,
  permissions(kind: "workspace" | "machines" | "projects" | "sessions", id: string, signal?: AbortSignal) {
    return request<import("./permissions").PermissionPreferences>(kind === "workspace" ? "/api/settings/permissions" : `/api/${kind}/${encodeURIComponent(id)}/permissions`, { signal });
  },
  savePermissions(kind: "workspace" | "machines" | "projects" | "sessions", id: string, input: { scope: import("./permissions").PermissionScope; profile: import("./permissions").PermissionProfile | null; revision: number; confirmFullAccess?: boolean }) {
    return request<import("./permissions").PermissionPreferences>(kind === "workspace" ? "/api/settings/permissions" : `/api/${kind}/${encodeURIComponent(id)}/permissions`, { method: "PUT", body: JSON.stringify(input) });
  },
  async release() {
    const raw = await request<JsonObject>("/api/release");
    return { build: string(raw.controlPlaneBuild, t("未上报")), schema: integer(raw.dbSchemaVersion), agentVersion: string(raw.agentVersion, t("未确认")), manifestStatus: string(record(raw.agentManifest).status, "unavailable") };
  },
  async projects(options: { provider?: ProviderId; machineId?: string; cursor?: string | null; q?: string; limit?: number; offset?: number; groupWorktrees?: boolean; includeProjectId?: string }, signal?: AbortSignal): Promise<Page<Project>> {
    const query = new URLSearchParams({ limit: String(options.limit ?? 8), compact: "1" });
    for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
    const raw = await request<JsonObject>(`/api/projects?${query}`, { signal });
    return { items: list(raw.items ?? raw.projects).map(mapProject), nextCursor: typeof raw.nextCursor === "string" ? raw.nextCursor : null, total: integer(raw.total) };
  },
  async handoffProjects(sourceProjectId: string, provider: ProviderId, cursor?: string | null, signal?: AbortSignal): Promise<Page<Project> & { providers: ProviderId[] }> {
    const query = new URLSearchParams({ provider, limit: "20" });
    if (cursor) query.set("cursor", cursor);
    const raw = await request<JsonObject>(`/api/projects/${encodeURIComponent(sourceProjectId)}/handoff-targets?${query}`, { signal: timeoutSignal(signal, 12_000) });
    return {
      items: list(raw.items).map(mapProject),
      nextCursor: typeof raw.nextCursor === "string" ? raw.nextCursor : null,
      providers: list(raw.providers).filter(isProviderId),
    };
  },
  async sessionSummary(id: string, signal?: AbortSignal): Promise<FleetSession> {
    const raw = await request<JsonObject>(`/api/sessions/${encodeURIComponent(id)}/summary`, { signal: timeoutSignal(signal, 12_000) });
    const machines = dashboardCache?.machines ?? [];
    return mapSession(raw.session, machines, machines.flatMap(machine => machine.projects), dashboardCache?.user.clientSessionId ?? "");
  },
  searchSessions: (options: {q:string;machineId?:string;provider?:string;managed?:boolean;offset?:number},signal?:AbortSignal) => {
    const query=new URLSearchParams({q:options.q,limit:'20',offset:String(options.offset??0)});
    if(options.machineId)query.set('machineId',options.machineId);
    if(options.provider)query.set('provider',options.provider);
    if(options.managed)query.set('managed','true');
    return request<SessionSearchPage>(`/api/session-search?${query}`,{signal});
  },
  async sessions(options: { provider?: ProviderId; machineId?: string; projectId?: string; cursor?: string | null; q?: string; executionState?: string; managed?: boolean; favorite?: boolean; limit?: number }, signal?: AbortSignal): Promise<Page<FleetSession>> {
    const query = new URLSearchParams({ limit: String(options.limit ?? 30), compact: "1", catalogs: "shared" });
    for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
    const raw = await request<JsonObject>(`/api/sessions?${query}`, { signal });
    const cached = dashboardCache;
    const machines = cached?.machines ?? [];
    const projects = machines.flatMap(machine => machine.projects);
    return { items: list(raw.items ?? raw.sessions).map(item => mapSession(expandSessionCatalog(item,raw.sessionCatalogs), machines, projects, cached?.user.clientSessionId ?? "")), nextCursor: typeof raw.nextCursor === "string" ? raw.nextCursor : null, total: integer(raw.total) };
  },
  async searchContext(id: string, eventId: string, signal?: AbortSignal) {
    const query = new URLSearchParams({aroundEventId:eventId, compact:"1", images:"links"});
    const raw = await request<JsonObject>(`/api/sessions/${encodeURIComponent(id)}/events?${query}`, {signal});
    return {events:list(raw.items).map(mapEvent), nextBeforeSeq:typeof raw.nextBeforeSeq === "number" ? raw.nextBeforeSeq : null,
      nextAfterSeq:typeof raw.nextAfterSeq === "number" ? raw.nextAfterSeq : null, projectionEpoch:integer(raw.projectionEpoch), contentEpoch:integer(raw.contentEpoch)};
  },
  async historyForward(id: string, afterSeq: number, projectionEpoch: number, contentEpoch: number, signal?: AbortSignal) {
    const query = new URLSearchParams({afterSeq:String(afterSeq),projectionEpoch:String(projectionEpoch),contentEpoch:String(contentEpoch),limit:"30",compact:"1",images:"links"});
    const raw = await request<JsonObject>(`/api/sessions/${encodeURIComponent(id)}/events?${query}`, {signal});
    return {events:list(raw.items).map(mapEvent),nextAfterSeq:typeof raw.nextAfterSeq === "number" ? raw.nextAfterSeq : null};
  },
  async history(id: string, beforeSeq?: number | null, signal?: AbortSignal) {
    // A phone on a slow or metered link opens with a smaller first page; older pages load on demand.
    const limit = beforeSeq == null ? initialHistoryLimit() : 100;
    const query = new URLSearchParams({ limit: String(limit), compact: "1", images: "links" });
    if (beforeSeq !== undefined && beforeSeq !== null) query.set("beforeSeq", String(beforeSeq));
    const raw = await request<JsonObject>(`/api/sessions/${encodeURIComponent(id)}/events?${query}`, { signal });
    return historyPage(raw);
  },
  async codexManagementContext(id: string, signal?: AbortSignal) {
    const raw = await request<JsonObject>(`/api/sessions/${encodeURIComponent(id)}?receiptPayload=summary`, { signal: timeoutSignal(signal, 15_000) });
    const cached = dashboardCache;
    return { session: mapSession(raw.session, cached?.machines ?? [], cached?.machines.flatMap(m => m.projects) ?? [], cached?.user.clientSessionId ?? ""), commands: list(raw.commands).map(mapCommandReceipt) };
  },
  async commandReceipts(sessionId: string, commandIds: string[], signal?: AbortSignal): Promise<CommandReceipt[]> {
    const ids = [...new Set(commandIds)];
    if (!ids.length) return [];
    const path = `/api/sessions/${encodeURIComponent(sessionId)}`;
    if (Date.now() >= retryReceiptRouteAt) {
      try {
        const receipts: CommandReceipt[] = [];
        // Read sequential batches when a session has many unresolved operations.
        for (let start = 0; start < ids.length; start += 64) {
          const query = new URLSearchParams();
          for (const id of ids.slice(start, start + 64)) query.append("id", id);
          const raw = await request<JsonObject>(`${path}/receipts?${query}`, { signal: timeoutSignal(signal, 15_000) });
          receipts.push(...list(raw.commands).map(mapCommandReceipt));
        }
        return receipts;
      } catch (error) {
        // A cached new client may be talking to a rolled-back server.
        if (!(error instanceof ApiError && error.status === 404 && error.code === "ROUTE_NOT_FOUND")) throw error;
        retryReceiptRouteAt = Date.now() + 60_000;
      }
    }
    const raw = await request<JsonObject>(`${path}?receiptPayload=summary`, { signal: timeoutSignal(signal, 15_000) });
    const wanted = new Set(ids);
    return list(raw.commands).map(mapCommandReceipt).filter(command => wanted.has(command.id));
  },
  session(id: string, signal?: AbortSignal, previous?: SessionDetail): Promise<SessionDetail> {
    const read = readSession(id, signal, previous);
    activeDetailReads.set(id, read);
    const done = () => { if (activeDetailReads.get(id) === read) activeDetailReads.delete(id); };
    void read.then(done, done);
    return read;
  },
  async sessionProgress(id:string,signal?:AbortSignal,activity=false):Promise<SessionProgress> {
    return request<SessionProgress>(`/api/sessions/${encodeURIComponent(id)}/progress${activity?"?activity=1":""}`,{signal});
  },
  async createSession(machineId: string, projectId: string, title: string) {
    const raw = await request<JsonObject>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ machineId, projectId, title }),
    });
    const cached = dashboardCache;
    const machines = cached?.machines ?? [];
    const projects = machines.flatMap((machine) => machine.projects);
    return { session: mapSession(raw, machines, projects, cached?.user.clientSessionId ?? "") };
  },
  async prepareFileDelivery(id: string, path: string, mutationId: string) {
    const { session } = await api.codexManagementContext(id);
    const { lease } = await api.acquireLease(id);
    const raw = await request<JsonObject>(`/api/sessions/${encodeURIComponent(id)}/file-deliveries`, { method: "POST", body: JSON.stringify({
      path, confirmed: true, clientMutationId: mutationId, controlLeaseId: lease.id,
      precondition: { nativeThreadId: session.nativeThreadId, executionSegmentId: session.executionSegmentId, threadControlVersion: session.threadControlVersion, expectedActiveTurnId: session.activeTurnId ?? null, projectLeaseVersion: session.projectLeaseVersion }
    }) });
    return { command: mapCommandReceipt(raw.command), path: string(raw.path) };
  },
  async acquireLease(logicalSessionId: string, expectedVersion?: number) {
    const raw = await request<JsonObject>(`/api/sessions/${encodeURIComponent(logicalSessionId)}/control-lease`, {
      method: "POST",
      body: JSON.stringify({ expectedVersion }),
    });
    const lease = mapLease(raw, dashboardCache?.user.clientSessionId ?? "");
    if (!lease) throw new ApiError(t("控制权响应无效"), 502, "INVALID_LEASE_RESPONSE");
    return { lease };
  },
  async renewLease(logicalSessionId: string, leaseId: string, expectedVersion: number) {
    const raw = await request<JsonObject>(
      `/api/sessions/${encodeURIComponent(logicalSessionId)}/control-lease/${encodeURIComponent(leaseId)}/renew`,
      {
        method: "POST",
        body: JSON.stringify({ expectedVersion }),
      },
    );
    const lease = mapLease(raw, dashboardCache?.user.clientSessionId ?? "");
    if (!lease) throw new ApiError(t("控制权续期响应无效"), 502, "INVALID_LEASE_RESPONSE");
    return { lease };
  },
  releaseLease(logicalSessionId: string, leaseId: string, expectedVersion: number) {
    return request<JsonObject>(`/api/sessions/${encodeURIComponent(logicalSessionId)}/control-lease/${encodeURIComponent(leaseId)}`, {
      method: "DELETE",
      body: JSON.stringify({ expectedVersion }),
    });
  },
  sshAccounts: (machineId: string, signal?: AbortSignal) => request<{accounts: import("./types").SshAccount[]}>(`/api/ssh-accounts?machineId=${encodeURIComponent(machineId)}`, {signal}),
  sshRelay: (signal?: AbortSignal) => request<import("./types").SshRelaySettings>("/api/ssh-relay", {signal}),
  saveSshRelay: (input: {enabled: boolean; revision: number}) => request<import("./types").SshRelaySettings>("/api/ssh-relay", {method: "PUT", body: JSON.stringify(input)}),
  sshLinks: (signal?: AbortSignal) => request<import("./types").SshLinkMatrix>("/api/ssh-links", {signal}),
  sshReachable: (machineId: string, signal?: AbortSignal) => request<{accounts: {id:string;alias:string;targetName:string;username:string;hostname:string;port:number;description:string}[]}>(`/api/machines/${encodeURIComponent(machineId)}/ssh-reachable`, {signal}),
  saveSshAccount: (input: import("./types").SshAccountInput, id?: string) => request<{account: import("./types").SshAccount}>(id ? `/api/ssh-accounts/${encodeURIComponent(id)}` : "/api/ssh-accounts", {method: id ? "PUT" : "POST", body: JSON.stringify(input)}),
  deleteSshAccount: (id: string) => request<{ok: true}>(`/api/ssh-accounts/${encodeURIComponent(id)}`, {method: "DELETE"}),
  verifySshAccount: (id: string) => request<{account: import("./types").SshAccount}>(`/api/ssh-accounts/${encodeURIComponent(id)}/verify`, {method: "POST", body: "{}"}),
  testSshAccount: (id: string) => request<{results: import("./types").SshTestResult[]}>(`/api/ssh-accounts/${encodeURIComponent(id)}/test`, {method: "POST", body: "{}"}),
  removeMachine(machineId: string) {
    return request<{ ok: true }>(`/api/machines/${encodeURIComponent(machineId)}`, { method: "DELETE" });
  },
  updateMachineAlias(machineId: string, alias: string | null) {
    return request<{ machine: JsonObject }>(`/api/machines/${encodeURIComponent(machineId)}`, {
      method: "PATCH",
      body: JSON.stringify({ alias }),
    });
  },
  async providerRuntimeOperation(machineId: string, nativeRequest: import("./provider-runtime-policy").ProviderRuntimeRequest, clientMutationId: string): Promise<HostOperation> {
    const raw = await request<JsonObject>(`/api/machines/${encodeURIComponent(machineId)}/operations`, {method:"POST",body:JSON.stringify({type:"provider.runtime",clientMutationId,nativeRequest})});
    return mapHostOperation(raw.operation);
  },
  async hostCodexOperation(machineId: string, nativeRequest: { operation: string; arguments: Record<string, unknown> }, clientMutationId: string): Promise<HostOperation> {
    const raw = await request<JsonObject>(`/api/machines/${encodeURIComponent(machineId)}/operations`, { method: "POST", body: JSON.stringify({ type: "codex.host", clientMutationId, nativeRequest }) });
    return mapHostOperation(raw.operation);
  },
  async refreshHostModels(machineId: string, signal?: AbortSignal, provider?: "antigravity"|"cursor"): Promise<HostOperation> {
    const raw = await request<JsonObject>(`/api/machines/${encodeURIComponent(machineId)}/operations`, { method: "POST", signal, body: JSON.stringify({type:"catalog.refresh",clientMutationId:crypto.randomUUID(),nativeRequest:{modelsOnly:true,...(provider?{provider}:{})}}) });
    return mapHostOperation(raw.operation);
  },
  async hostOperations(machineId: string, signal?: AbortSignal): Promise<HostOperation[]> {
    const path = `/api/machines/${encodeURIComponent(machineId)}/operations`;
    if (signal && !operationReads.has(signal)) operationReads.set(signal, new Map());
    const reads = signal && operationReads.get(signal);
    const raw = await request<JsonObject>(path, { signal, cache: "no-store" }, true, {
      prior: reads?.get(machineId),
      remember: entry => { if (!signal?.aborted) reads?.set(machineId, entry); },
    });
    return list(raw.operations).map(mapHostOperation);
  },
  async retrySessionRecovery(sessionId: string): Promise<HostOperation> {
    const path = `/api/sessions/${encodeURIComponent(sessionId)}/recovery`;
    const preview = await request<{ canRetry: boolean; token: string | null; reason: string | null }>(path);
    if (!preview.canRetry) throw new Error(preview.reason ?? "暂时无法恢复");
    const raw = await request<JsonObject>(path, { method: "POST", body: JSON.stringify({ token: preview.token }) });
    return mapHostOperation(raw.operation);
  },
  async hostOperation(machineId: string, type: MaintenanceType, clientMutationId: string, logicalSessionId?: string): Promise<HostOperation> {
    const raw = await request<JsonObject>(`/api/machines/${encodeURIComponent(machineId)}/operations`, { method: "POST", body: JSON.stringify({ type, clientMutationId, ...(logicalSessionId ? {logicalSessionId} : {}) }) });
    return mapHostOperation(raw.operation);
  },
  async createProject(machineId: string, path: string, alias: string, createDirectory: boolean, providers: ProviderId[], clientMutationId: string): Promise<HostOperation> {
    const raw = await request<JsonObject>("/api/projects", {
      method: "POST",
      body: JSON.stringify({ machineId, path, alias, createDirectory, providers, clientMutationId }),
    });
    return mapHostOperation(raw.operation);
  },
  worktrees: (projectId: string, signal?: AbortSignal) => request<import("./types").WorktreeOverview>(`/api/projects/${encodeURIComponent(projectId)}/worktrees`, { signal }),
  worktreeDiff: (laneProjectId: string, signal?: AbortSignal) => request<import("./types").WorktreeDiff>(`/api/projects/${encodeURIComponent(laneProjectId)}/worktrees/diff`, { signal }),
  async createWorktree(projectId: string, input: { provider: ProviderId; name?: string; branch?: string; base?: string; adoptPath?: string; forkSessionId?: string; setup: boolean }, clientMutationId: string): Promise<HostOperation> {
    return mapHostOperation((await request<JsonObject>(`/api/projects/${encodeURIComponent(projectId)}/worktrees`, { method: "POST", body: JSON.stringify({ ...input, clientMutationId }) })).operation);
  },
  async mergeWorktree(laneProjectId: string, clientMutationId: string): Promise<HostOperation> {
    return mapHostOperation((await request<JsonObject>(`/api/projects/${encodeURIComponent(laneProjectId)}/worktrees/merge`, { method: "POST", body: JSON.stringify({ clientMutationId }) })).operation);
  },
  async removeWorktree(laneProjectId: string, input: { deleteBranch: boolean; force: boolean }, clientMutationId: string): Promise<HostOperation> {
    return mapHostOperation((await request<JsonObject>(`/api/projects/${encodeURIComponent(laneProjectId)}/worktrees/remove`, { method: "POST", body: JSON.stringify({ ...input, clientMutationId }) })).operation);
  },
  async readHostOperation(operationId: string, signal?: AbortSignal, waitMs?: number): Promise<HostOperation> {
    const wait = waitMs ? `?waitMs=${waitMs}` : "";
    return mapHostOperation((await request<JsonObject>(`/api/operations/${encodeURIComponent(operationId)}${wait}`, {signal})).operation);
  },
  takeoverPolicy: (signal?: AbortSignal) => request<{idleDays:number;revision:number}>("/api/settings/takeover-policy", {signal}),
  saveTakeoverPolicy: (input:{idleDays:number;revision:number}) => request<{idleDays:number;revision:number}>("/api/settings/takeover-policy", {method:"PUT",body:JSON.stringify(input)}),
  projectImagePolicy(projectId: string) {
    return request<{loading: "on-demand" | "automatic"}>(`/api/projects/${encodeURIComponent(projectId)}/image-policy`);
  },
  saveProjectImagePolicy(projectId: string, loading: "on-demand" | "automatic") {
    return request<{loading: "on-demand" | "automatic"}>(`/api/projects/${encodeURIComponent(projectId)}/image-policy`, { method: "PUT", body: JSON.stringify({ loading }) });
  },
  updateProjectContentPolicy(projectId: string, syncContent: boolean, retentionDays: Project["retentionDays"]) {
    return request<{ project: JsonObject }>(`/api/projects/${encodeURIComponent(projectId)}/content-policy`, {
      method: "PATCH",
      body: JSON.stringify({ syncContent, retentionDays }),
    });
  },
  renameSession(session: FleetSession, name: string) {
    return api.command(session.id, {
      type: "thread.rename", clientMutationId: crypto.randomUUID(), payload: { name: name.trim() },
      precondition: { nativeThreadId: session.nativeThreadId, executionSegmentId: session.executionSegmentId,
        threadControlVersion: session.threadControlVersion, expectedActiveTurnId: null, projectLeaseVersion: session.projectLeaseVersion,
        expectedTitle: session.title },
    });
  },
  async command(
    logicalSessionId: string,
    input: {
      type: "thread.delete.preview" | "thread.delete" | "thread.claim" | "thread.release" | "thread.rename" | "thread.archive" | "thread.unarchive" | "thread.fork" | "turn.start" | "turn.compact" | "turn.review" | "turn.queue" | "turn.steer" | "turn.cancel" | "input.respond" | "codex.inspect" | "codex.manage" | "grok.manage" | "thread.terminals.stop";
      payload: Record<string, unknown>;
      controlLeaseId?: string;
      precondition: Record<string, unknown>;
      clientMutationId: string;
      expiresInSeconds?: number;
    },
    heldLease?: ControlLease | null,
  ) {
    const clientSessionId = csrfSessionId;
    // An explicit send can reuse a recent lease from this account and session.
    // Merely viewing a session still neither acquires nor renews it.
    const reuseLease = input.type === "turn.start" && heldLease?.isMine &&
      heldLease.logicalSessionId === logicalSessionId && Date.parse(heldLease.expiresAt) > Date.now() + 10_000;
    const requiresLease = ["thread.claim", "thread.release", "thread.rename", "thread.archive", "thread.unarchive", "thread.fork", "thread.delete.preview", "thread.delete", "turn.start", "turn.compact", "turn.review", "turn.cancel", "thread.terminals.stop", "codex.manage", "grok.manage"].includes(input.type);
    const sensitive = ["thread.rename", "thread.archive", "thread.unarchive", "thread.delete"].includes(input.type);
    const acquire = async () => (await api.acquireLease(logicalSessionId)).lease.id;
    const code = sensitive ? await requestPanelCode() : undefined;
    const leaseId = reuseLease ? heldLease.id : requiresLease ? await acquire() : input.controlLeaseId;
    const post = (controlLeaseId: string | undefined) => {
      if (clientSessionId !== csrfSessionId) throw new ApiError(t("会话已切换，请在当前会话重试"), 409, "CLIENT_SESSION_CHANGED");
      return request<JsonObject>(`/api/sessions/${encodeURIComponent(logicalSessionId)}/commands`, {
        method: "POST",
        body: JSON.stringify({ ...input, controlLeaseId }),
        ...(code ? { headers: { "x-panel-totp": code } } : {}),
      });
    };
    let response;
    try {
      response = await post(leaseId);
    } catch (error) {
      // This exact rejection occurs before admission. Keep the same mutation ID.
      if (!reuseLease || clientSessionId !== csrfSessionId || !(error instanceof ApiError) || error.code !== "CONTROL_LEASE_EXPIRED") throw error;
      response = await post(await acquire());
    }
    const command = mapCommandReceipt(response.command);
    if (!command.id) throw new ApiError(t("控制面返回了不完整的响应，请重试"), 502, "INVALID_RESPONSE");
    return { command };
  },
  editQueuedTurn(logicalSessionId: string, queueItemId: string, queueVersion: number, prompt: string, clientMutationId: string) {
    return request<JsonObject>(`/api/sessions/${encodeURIComponent(logicalSessionId)}/queue/${encodeURIComponent(queueItemId)}`, { method: "PUT", body: JSON.stringify({ queueVersion, prompt, clientMutationId }) });
  },
  reorderQueuedTurns(logicalSessionId: string, queueVersion: number, ids: string[]) {
    return request<JsonObject>(`/api/sessions/${encodeURIComponent(logicalSessionId)}/queue/order`, { method: "PUT", body: JSON.stringify({ queueVersion, ids }) });
  },
  cancelQueuedTurn(logicalSessionId: string, queueItemId: string) {
    return request<JsonObject>(
      `/api/sessions/${encodeURIComponent(logicalSessionId)}/queue/${encodeURIComponent(queueItemId)}`,
      { method: "DELETE" },
    );
  },
  decideApproval(id: string, input: { decision: "accept" | "decline"; approvalVersion: number; actionHash: string; appServerEpoch?: string }) {
    const approval = dashboardCache?.pendingApprovals.find((item) => item.id === id);
    return request<JsonObject>(`/api/approvals/${encodeURIComponent(id)}/decision`, {
      method: "POST",
      body: JSON.stringify({
        decision: input.decision === "accept" ? "approve" : "reject",
        approvalVersion: input.approvalVersion,
        actionHash: input.actionHash,
        appServerEpoch: input.appServerEpoch ?? approval?.appServerEpoch,
        scope: "once",
        clientMutationId: crypto.randomUUID(),
      }),
    });
  },
  async createEnrollment() {
    const raw = await request<JsonObject>("/api/enrollments", {
      method: "POST",
      body: JSON.stringify({ preauthorized: true }),
      signal: timeoutSignal(undefined, 10_000),
    });
    const enrollment = mapEnrollment(raw);
    if (!enrollment.bootstrapSecret) {
      throw new ApiError(t("控制面没有返回完整的一次性安装票据，请重试"), 502, "INVALID_ENROLLMENT_RESPONSE");
    }
    return { enrollment };
  },
  async enrollment(id: string, signal?: AbortSignal) {
    const raw = await request<JsonObject>(`/api/enrollments/${encodeURIComponent(id)}`, { signal: timeoutSignal(signal, 8_000) });
    return { enrollment: mapEnrollment(raw) };
  },
  async confirmEnrollment(id: string, verificationPhrase: string) {
    const raw = await request<JsonObject>(`/api/enrollments/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      body: JSON.stringify({ verificationPhrase }),
      signal: timeoutSignal(undefined, 10_000),
    });
    return { enrollment: mapEnrollment(raw) };
  },
  cancelEnrollment(id: string) {
    return request<JsonObject>(`/api/enrollments/${encodeURIComponent(id)}`, {
      method: "DELETE",
      signal: timeoutSignal(undefined, 8_000),
    });
  },
  async clientSessions() {
    const raw = await request<JsonObject>("/api/client-sessions");
    const sessions: ClientSessionInfo[] = list(raw.clientSessions).map((value) => {
      const item = record(value);
      return {
        id: string(item.clientSessionId),
        createdAt: string(item.createdAt),
        lastSeenAt: string(item.lastSeenAt),
        userAgent: string(item.userAgentHash) ? t("客户端 {0}", string(item.userAgentHash).slice(0, 10)) : t("浏览器会话"),
        ipHint: string(item.ipHash) ? `IP ${string(item.ipHash).slice(0, 10)}…` : t("IP 未记录"),
        current: boolean(item.current),
      };
    });
    return { sessions };
  },
  revokeClientSession(id: string) {
    return request<JsonObject>(`/api/client-sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
};

export interface VolatileUpdate {
  logicalSessionId: string;
  eventType: "agent_message.delta" | "command_output.delta" | "turn_diff.delta";
  nativeTurnId: string;
  nativeItemId?: string;
  payload: Record<string, unknown>;
}

export function subscribeToFleet(
  sessions: FleetSession[] | (() => FleetSession[]),
  onChange: (change?: { type: string; machine?: Machine; logicalSessionId?: string }) => void,
  onConnection: (connected: boolean) => void,
  onVolatile?: (update: VolatileUpdate) => void,
): (() => void) & { syncSubscriptions: () => void } {
  let socket: WebSocket | null = null;
  let stopped = false;
  let offline = navigator.onLine === false;
  let retry = 500;
  let connectStartedAt = 0;
  let reconnectTimer: number | undefined;
  let connectTimer: number | undefined;
  let pongTimer: number | undefined;
  let pingTimer: number | undefined;
  const subscribed = new Set<string>();
  const machineSnapshots = new Map<string, Record<string, unknown>>();
  let fleetVisible = document.visibilityState !== "hidden";

  function isSocketClosed(current: WebSocket): boolean {
    return current.readyState >= (WebSocket.CLOSING ?? 2);
  }

  function clearSocketTimers() {
    window.clearTimeout(connectTimer);
    window.clearTimeout(pongTimer);
    window.clearInterval(pingTimer);
    connectTimer = pongTimer = pingTimer = undefined;
  }

  function scheduleReconnect(immediate = false) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    if (stopped || offline) return;
    reconnectTimer = window.setTimeout(connect, immediate ? 0 : retry);
    if (!immediate) retry = Math.min(retry * 2, 15_000);
  }

  function disconnect(current: WebSocket, immediate = false) {
    if (stopped || socket !== current) return;
    // Detach first: a delayed close/error from this transport must not retire
    // its replacement, even when close() itself waits on a broken network.
    socket = null;
    clearSocketTimers();
    onConnection(false);
    try { current.close(); } catch { /* Already detached. */ }
    scheduleReconnect(immediate);
  }

  function send(current: WebSocket, message: object): boolean {
    if (socket !== current || current.readyState !== WebSocket.OPEN) return false;
    try { current.send(JSON.stringify(message)); return true; }
    catch { disconnect(current); return false; }
  }

  function syncSubscriptions() {
    const current = socket;
    if (!current || current.readyState !== WebSocket.OPEN) return;
    const visible = document.visibilityState !== "hidden";
    if (visible !== fleetVisible) {
      if (!send(current, { type: "fleet.visibility", visible })) return;
      fleetVisible = visible;
    }
    const focused = document.visibilityState === "hidden" ? [] : typeof sessions === "function" ? sessions() : sessions;
    const ids = new Set(focused.map(session => session.id));
    for (const id of subscribed) {
      if (!ids.has(id)) { if (!send(current, { type: "unsubscribe", logicalSessionId: id })) return; subscribed.delete(id); }
    }
    for (const session of focused) {
      if (subscribed.has(session.id)) continue;
      if (!send(current, { type: "subscribe", logicalSessionId: session.id, lastAppliedSeq: session.sessionSeq, projectionEpoch: session.projectionEpoch, notificationsOnly: true, snapshot: "revision-v1" })) return;
      subscribed.add(session.id);
    }
  }

  function probe() {
    const current = socket;
    if (!current) return;
    if (isSocketClosed(current)) {
      disconnect(current, document.visibilityState !== "hidden");
      return;
    }
    if (current.readyState !== WebSocket.OPEN || pongTimer !== undefined) return;
    // TCP can remain OPEN after VPN changes; require an application reply.
    pongTimer = window.setTimeout(() => disconnect(current, true), 10_000);
    send(current, { type: "ping" });
  }

  function connect() {
    reconnectTimer = undefined;
    if (stopped || offline || socket) return;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    let current: WebSocket;
    fleetVisible = document.visibilityState !== "hidden";
    machineSnapshots.clear();
    try { current = new WebSocket(`${protocol}//${location.host}/ws/client?machineUpdates=delta-v1&visible=${fleetVisible}`); }
    catch { onConnection(false); scheduleReconnect(); return; }
    socket = current;
    connectStartedAt = Date.now();
    connectTimer = window.setTimeout(() => disconnect(current), 10_000);
    current.addEventListener("open", () => {
      if (stopped || socket !== current) return;
      window.clearTimeout(connectTimer);
      connectTimer = undefined;
      retry = 500;
      onConnection(true);
      subscribed.clear();
      syncSubscriptions();
      if (socket !== current) return;
      onChange();
      pingTimer = window.setInterval(probe, 25_000);
      probe();
    });
    current.addEventListener("message", (event) => {
      if (stopped || socket !== current) return;
      try {
        const message = record(JSON.parse(String(event.data)));
        if (message.type === "pong") {
          window.clearTimeout(pongTimer);
          pongTimer = undefined;
        } else if (message.type === "volatile") {
          const eventType = string(message.eventType);
          const logicalSessionId = string(message.logicalSessionId);
          const nativeTurnId = string(message.nativeTurnId);
          if (
            document.visibilityState !== "hidden" && subscribed.has(logicalSessionId)
            && logicalSessionId
            && nativeTurnId
            && ["agent_message.delta", "command_output.delta", "turn_diff.delta"].includes(eventType)
          ) {
            onVolatile?.({
              logicalSessionId,
              eventType: eventType as VolatileUpdate["eventType"],
              nativeTurnId,
              ...(typeof message.nativeItemId === "string" ? { nativeItemId: message.nativeItemId } : {}),
              payload: record(message.payload),
            });
          }
        } else if (["snapshot", "event", "session.changed", "lease.changed", "queue.changed", "machine.changed", "machine.patch", "command.changed", "approval.changed", "content.deleted"].includes(string(message.type))) {
          const type = string(message.type);
          if (type === "machine.changed" || type === "machine.patch") {
            const id = type === "machine.changed" ? string(record(message.machine).machineId) : string(message.machineId);
            const previous = machineSnapshots.get(id);
            if (!id || (type === "machine.patch" && !previous)) return;
            const raw = type === "machine.changed" ? record(message.machine) : { ...previous, ...record(message.changes), machineId: id };
            if (type === "machine.patch") for (const key of list(message.removed)) if (typeof key === "string" && key !== "machineId") delete raw[key];
            // Retain in-flight updates even as a tab becomes hidden, so its next
            // delta cannot lose the catalog or discovery baseline.
            machineSnapshots.set(id, raw);
            const machine = mapMachine(raw, dashboardCache?.machines.flatMap(m => m.projects) ?? []);
            if (dashboardCache) dashboardCache = { ...dashboardCache, machines: dashboardCache.machines.map(m => m.id === machine.id ? machine : m) };
            onChange({ type: "machine.changed", machine });
          } else {
            if (document.visibilityState === "hidden") return;
            const id = string(message.logicalSessionId, string(record(message.event).logicalSessionId, string(record(message.session).logicalSessionId)));
            if (id && !subscribed.has(id)) return;
            if (type === "snapshot" && id && typeof message.detailRevision === "string") {
              const pending = activeDetailReads.get(id);
              if (pending) {
                const reconcile = (detail?: SessionDetail) => {
                  if (!stopped && socket === current && subscribed.has(id) && document.visibilityState !== "hidden" && detail?.session.detailRevision !== message.detailRevision) onChange({ type, logicalSessionId: id });
                };
                void pending.then(reconcile, () => reconcile());
                return;
              }
              const focused = typeof sessions === "function" ? sessions() : sessions;
              if (focused.find(item => item.id === id)?.detailRevision === message.detailRevision) return;
            }
            onChange({ type, logicalSessionId: id || undefined });
          }
        }
      } catch {
        // Unknown frames never mutate UI state.
      }
    });
    current.addEventListener("close", () => disconnect(current));
    current.addEventListener("error", () => disconnect(current));
  }

  function resume() {
    if (stopped) return;
    // Mobile browsers (notably iOS Safari) can drop the "online" event while a
    // tab is suspended across a sleep or Wi-Fi/cellular transition.
    if (offline && navigator.onLine !== false) offline = false;
    if (offline) return;
    syncSubscriptions();
    if (document.visibilityState === "hidden") return;
    if (!socket) {
      scheduleReconnect(true);
    } else if (isSocketClosed(socket)) {
      disconnect(socket, true);
    } else if (socket.readyState === WebSocket.OPEN) {
      probe();
    } else if (Date.now() - connectStartedAt >= 10_000) {
      disconnect(socket, true);
    }
  }
  function onNetworkReachable() {
    if (stopped) return;
    const wasOffline = offline;
    offline = false;
    if (document.visibilityState === "hidden") return;
    if (socket && isSocketClosed(socket)) {
      disconnect(socket, true);
    } else if (!socket && (wasOffline || reconnectTimer === undefined)) {
      scheduleReconnect(true);
    }
  }
  function onOffline() {
    offline = true;
    window.clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    if (socket) disconnect(socket);
    else onConnection(false);
  }
  function onOnline() { offline = false; resume(); }
  networkReachableListeners.add(onNetworkReachable);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  window.addEventListener("focus", resume);
  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", resume);
  if (offline) onConnection(false);
  else connect();
  function unsubscribe() {
    stopped = true;
    networkReachableListeners.delete(onNetworkReachable);
    window.clearTimeout(reconnectTimer);
    clearSocketTimers();
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("focus", resume);
    window.removeEventListener("pageshow", resume);
    document.removeEventListener("visibilitychange", resume);
    const current = socket;
    socket = null;
    try { current?.close(); } catch { /* Cleanup never reconnects. */ }
  }
  return Object.assign(unsubscribe, { syncSubscriptions });
}

export interface AdminUser { id: string; email: string; platformAdmin: boolean; disabled: boolean; createdAt: string; lastLoginAt: string | null; machineCount: number }

// Reuses authenticated requests and CSRF renewal for bounded binary upload chunks.
export const fileTransferRequest = request;
