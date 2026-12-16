import type { ProviderId, AcpProviderId, ProviderAvailability } from "./provider-catalog";
import type { TokenCounts } from "./usage";

export type MachineIdentity = "paired" | "revoked";
export type MachineReachability = "connecting" | "live" | "reconciling" | "reconnecting" | "unreachable";
export type MachineCompatibility = "compatible" | "degraded_read_only" | "incompatible" | "unknown";
export type MachineCapacity = "unknown" | "idle" | "busy" | "saturated";

export interface Project {
  provider?: ProviderId;
  id: string;
  machineId: string;
  alias: string;
  pathHint: string;
  gitBranch?: string | null;
  gitDirty?: boolean | null;
  /** Set for a git worktree lane: the main repository root and the branch the lane started from. */
  repoRoot?: string | null;
  worktreeBase?: string | null;
  parentProjectId?: string | null;
  activity?: { running: number; waiting: number; uncertain: number };
  identityVersion?: number;
  activeSessionId?: string | null;
  syncContent: boolean;
  retentionDays: 1 | 3 | 7 | 14 | 30;
}

export type ScheduledTaskSchedule =
  | { kind: "once"; at: string }
  | { kind: "minutes"; everyMinutes: number; startsAt: string }
  | { kind: "daily" | "weekdays"; time: string }
  | { kind: "weekly"; time: string; weekdays: number[] };

export interface ScheduledTask {
  id: string; projectId: string; machineId: string; title: string; prompt: string;
  destinationKind: "existing" | "new"; destinationSessionId: string | null;
  schedule: ScheduledTaskSchedule; timezone: string; nextAt: string | null;
  enabled: boolean; createdAt: string; updatedAt: string;
}

export interface ScheduledRun {
  run_id: string; task_id: string; scheduled_at: string;
  status: "pending" | "dispatching" | "running" | "succeeded" | "failed" | "missed" | "needs_attention";
  session_id: string | null; command_id: string | null; detail: string | null;
  created_at: string; updated_at: string;
}

export interface ScheduledHistoryRun extends ScheduledRun {
  title: string; project_id: string; machine_id: string;
}

export interface ScheduledNotification {
  id: string; readAt: string | null; createdAt: string; runId: string;
  status: ScheduledRun["status"]; detail: string | null; sessionId: string | null;
  title: string; projectId: string; machineId: string;
}

export interface Machine {
  agentRuntimes?: { claude?: { installed: boolean; version: string | null } } & Partial<Record<AcpProviderId, ProviderAvailability>>;
  codexCatalog?: import("./codex-settings").CodexCatalog | null;
  id: string;
  name: string;
  hostname: string;
  displayAlias?: string | null;
  os: string;
  /** Stable runtime platform, separate from the human-readable OS release. */
  platform?: string;
  arch: string;
  identity: MachineIdentity;
  reachability: MachineReachability;
  compatibility: MachineCompatibility;
  compatibilityReason?: string | null;
  capacity: MachineCapacity;
  unreachableReason?: "sleeping" | "network" | "agent_stopped" | "unknown" | null;
  credentialProtectionLevel: "hardware_bound" | "os_protected" | "software_protected" | "unknown";
  agentVersion: string;
  codexVersion: string;
  schemaHash?: string | null;
  lastSeenAt?: string | null;
  projects: Project[];
  discovery?: DiscoveryProgress;
  maintenanceCapabilities?: string[];
  maintenance?: {operationId:string;startedAt:string} | null;
  codexProfile?: Record<string, unknown>;
  updateStatus?: Record<string, unknown>;
}

export interface DiscoveryProgress {
  projectRegistrationProviders?: ProviderId[];
  managedProviderSupport?: boolean;
  managedEligibilitySupport?:boolean;
  managedEligibility?:Partial<Record<import('./managed-provider').ManagedProvider,import('./managed-provider').ManagedEligibility>>;
  managedUpdates?: Partial<Record<import('./managed-provider').ManagedProvider,import('./managed-provider').ManagedUpdate>>;
  managedGrokVersion?: string;
  managedGrokPrevious?: string;
  providerRuntimePolicy?: import("./provider-runtime-policy").ProviderRuntimeState;
  syncMode?: "events" | "fallback";
  reconcileIntervalSeconds?: number;
  backgroundSync?: boolean;
  readiness?: "ready" | "checking" | "read_only" | "action_required";
  checks?: HostCheck[];
  skippedCount?: number;
  scanId?: string;
  state: "scanning" | "ready" | "error";
  discoveredProjects: number;
  discoveredSessions: number;
  scannedPages: number;
  scannedCount: number;
  lastSuccessfulAt?: string | null;
  error?: string | null;
  errorCode?: string | null;
}

export interface HostCheck {
  id: string;
  state: "passed" | "failed" | "checking" | "skipped";
  code: string;
  message: string;
  checkedAt: string;
  action?: MaintenanceType;
}

export type MaintenanceType = "directory.changes" | "provider.runtime" | "connection.repair" | "catalog.refresh" | "agent.update" | "runtime.reconnect" | "diagnostics.collect" | "session.reconcile" | "commands.reconcile" | "images.preview" | "images.clean" | "project.add" | "codex.host" | "versions.preview" | "versions.clean" | "worktree.create" | "worktree.merge" | "worktree.remove";
export interface HostOperation {
  id: string;
  waitMs?: number;
  type: MaintenanceType;
  state: "accepted" | "running" | "succeeded" | "failed" | "unknown" | "expired";
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  result?: Record<string, unknown> | null;
  error?: { code: string; message: string } | null;
}

export interface CodexCompatibilityProfile {
  profileVersion: string;
  validationStatus: "verified" | "unknown";
  protocol: string;
  minimumCodexVersion: string;
  managedCodexVersion: string;
  schemaHash: string;
  lastValidatedAt: string;
  upgradePolicy: "when-promoted" | "unknown";
}

export interface ControlLease {
  id: string;
  logicalSessionId: string;
  holderClientSessionId: string;
  holderLabel?: string | null;
  version: number;
  expiresAt: string;
  isMine: boolean;
}

export interface SessionState {
  ownership: "agentfleet_owned" | "external_owned" | "claimable" | "unknown";
  threadRuntime: "not_loaded" | "idle" | "active" | "system_error" | "unknown";
  currentTurn: "none" | "in_progress" | "completed" | "interrupted" | "failed" | "unknown";
  waitReason: "none" | "approval" | "user_input";
  reachability: "live" | "reconciling" | "unreachable";
  history: "complete" | "partial" | "summary_only" | "metadata_only" | "unavailable";
  unknownFreeze: boolean;
}

export interface ClaudeModel {model:string;displayName:string;efforts:string[];supportsAutoMode?:boolean;}

export interface FleetSession {
  /** Matches the detail returned by a notification-only subscription. */
  detailRevision?: string;
  favoriteKind?: "main" | "worktree" | null;
  claudeModels?: ClaudeModel[];
  claudePermissionModes?:string[];
  provider?: ProviderId;
  recordedTokens?: number | null;
  weeklyTokens?: number | null;
  weeklyBoundaryIncomplete?: boolean;
  imageInputSupported?: boolean;
  fileInputSupported?: boolean;
  plugins?: Array<{ pluginId: string; pluginName: string }>;
  pluginSkills?: Array<{ pluginId: string; pluginName: string; name: string; description: string; path: string }>;
  collaborationModes?: string[];
  cloudImageRevision?: number;
  runtimeSettings?: import("./codex-settings").RuntimeSettings | null;
  id: string;
  title: string;
  machineId: string;
  machineName: string;
  projectId: string;
  projectAlias: string;
  projectPath?: string;
  projectRepoRoot?: string | null;
  projectBranch?: string | null;
  projectRootAlias?: string | null;
  nativeThreadId?: string | null;
  historyMode: "legacy" | "paginated" | "unknown";
  state: SessionState;
  lastActivityAt: string;
  lastTurnEndedAt?: string | null;
  lastMessageAt?: string | null;
  createdAt?: string;
  sessionSeq: number;
  projectionEpoch: number;
  contentEpoch: number;
  executionSegmentId: string;
  threadControlVersion: number;
  turnControlVersion: number;
  projectLeaseVersion: number;
  controlLeaseVersion: number;
  queueVersion: number;
  activeTurnId?: string | null;
  controlLease?: ControlLease | null;
  unreadCount?: number;
  actions?: Partial<Record<"deletePreview" | "delete" | "claim" | "release" | "start" | "queue" | "steer" | "cancel" | "read" | "rename" | "archive" | "unarchive" | "fork" | "compact" | "review" | "inspect" | "manage" | "stop", { allowed: boolean; reasonCode: string | null; message: string | null; recoverySessionId?: string }>>;
}

export interface CommandReceipt {
  errorCode?: string;
  grokResult?: import("./grok-operations").GrokOperationResult;
  codexResult?: { operation: string; status: string; rows: { name: string; detail: string; status: string }[]; url?: string; nextCursor?: string };
  deletionPreview?: {nativeThreadId:string;fingerprint:string;expiresAt:string;threads:{id:string;title:string;cwd:string}[]};
  clientMutationId?: string;
  nativeTurnId?: string;
  payloadDeleted?: boolean;
  writerReleased?: boolean;
  inspection?: { observedAt: string; cwd: string; sections: Record<string, { available: boolean; truncated: boolean; errorCode?: string; rows: { name: string; detail: string; status: string }[] }> };
  id: string;
  type: string;
  state: string;
  outcome?: string;
  createdAt: string;
  updatedAt?: string;
  message?: string | null;
  prompt?: string | null;
}

export interface TimelineEvent {
  /** Routine native Codex notifications are available in raw diagnostics. */
  routineCodexStatus?: boolean;
  mcpStartupFailure?: { serverName: string; category: string };
  diagnosticGroup?: { lines: string[]; unreported: number; lastSeq: number };
  pendingCommandIds?: string[];
  backgroundResultReceipt?: boolean;
  /** Logical request identity for command results and correlated turn starts. */
  commandId?: string;
  localSendStatus?: string;
  itemType?: string;
  changeSource?:string; changeLimited?:boolean; changeSupported?:boolean;
  fileChanges?: Array<{path:string;diff:string}>;
  historyOrder?: Array<{itemId:string;index:number;occurredAt?:string}>;
  nativeThreadId?: string;
  nativeTurnId?: string;
  nativeItemId?: string;
  executionSegmentId?: string;
  images?: string[];
  id: string;
  sessionSeq: number;
  type: string;
  occurredAt: string;
  actor?: "user" | "agent" | "system";
  title?: string | null;
  body?: string | null;
  payloadState?: "present" | "suppressed" | "deleted";
  status?: string | null;
  command?: string | null;
  output?: string | null;
  diff?: { additions: number; deletions: number; files: number } | null;
  /** Native cumulative and latest-request counters carried by a usage event. */
  nativeUsage?: { total: TokenCounts; last: TokenCounts };
  /** Per-turn total derived from native cumulative counter increments. */
  turnTokens?: number | null;
  /** Per-turn cached input divided by input tokens. */
  turnCacheHitRate?: number | null;
}

export interface Approval {
  assistedAuto?:boolean;
  grokPlan?: string;
  planExit?: { plan: string; executionPermissionMode?: string };
  grantScope?: "turn";
  networkTarget?: string;
  additionalPermissions?: string;
  id: string;
  logicalSessionId: string;
  approvalVersion: number;
  type: "command" | "file_change" | "user_input";
  questions?: { id: string; header: string; question: string; multi?: boolean; options: { label: string; description: string }[] }[];
  status: "pending" | "decided" | "delivery_in_progress" | "delivery_unknown" | "request_resolved" | "completed" | "expired" | "cancelled" | "invalidated";
  machineName: string;
  projectAlias: string;
  cwd: string;
  summary: string;
  command?: string | null;
  paths?: string[];
  risk: "low" | "medium" | "high";
  policyVersion: string;
  actionHash: string;
  appServerEpoch: string;
  expiresAt: string;
}

export interface CurrentUser {
  platformAdmin?: boolean;
  id: string;
  email: string;
  displayName: string;
  clientSessionId: string;
}

export interface DirectoryProject { id:string; alias:string; provider:ProviderId; cwd:string; worktree:boolean; canCreate?:boolean }
export interface PendingCommit {
  dismissalToken?:string; id:string; machineId:string; machineName:string; projectId:string;
  projectAlias:string; path:string; projects:DirectoryProject[]; checkedAt:string; previewSupported:boolean;
}
export interface DirectoryChanges { files:Array<{path:string;status:string;diff?:string;limited?:boolean;unavailable?:string}>; limited:boolean; checkedAt:string }

export interface Dashboard {
  pendingCommits?: PendingCommit[];
  activitySessions?: FleetSession[];
  user: CurrentUser;
  machines: Machine[];
  sessions: FleetSession[];
  pendingApprovals: Approval[];
  compatibilityProfile: CodexCompatibilityProfile;
  stats: {
    liveMachines: number;
    runningTurns: number;
    approvals: number;
  };
  serverTime: string;
}

export interface SessionProgress {
  sessionId:string; nativeTurnId:string|null; state:string; source:string;
  freshness:'live'|'stale'|'unavailable'; updatedAt:string|null; contentAvailable:boolean;
  waitingForApproval:boolean; limited:boolean;
  items:Array<{source?:string;limited?:boolean;supported?:boolean;id:string;kind:string;status:string;title:string;output?:string;updatedAt:string}>;
}

export interface SessionDetail {
  progress?:SessionProgress;
  hostOnline?: boolean;
  runtimeSyncUntil?: number | null;
  recoverySupported?: boolean;
  commandRecoverySupported?: boolean;
  session: FleetSession;
  events: TimelineEvent[];
  approval?: Approval | null;
  writable: boolean;
  writeBlockedReason?: string | null;
  releaseManagementSupported?: boolean;
  releaseManagementBlockedReason?: string | null;
  queue: QueuedTurn[];
  commands?: CommandReceipt[];
  historyPage?: { nextBeforeSeq: number | null; projectionEpoch: number; contentEpoch: number; throughSeq: number };
}

export interface Page<T> { items: T[]; nextCursor: string | null; total?: number; }

export interface QueuedTurn {
  id: string;
  commandId: string;
  position: number;
  state: "queued" | "dispatching" | "cancelled" | "expired" | "invalidated" | "applied" | "unknown";
  waitingForHost?: boolean;
  prompt: string;
  createdAt: string;
  expiresAt: string;
  mine: boolean;
}

export type EnrollmentStatus = "pending" | "claimed" | "confirmed" | "redeemed" | "expired" | "cancelled";

export interface Enrollment {
  id: string;
  bootstrapSecret?: string;
  claimUrl?: string;
  status: EnrollmentStatus;
  machineName?: string;
  os?: string;
  arch?: string;
  fingerprint?: string;
  verificationPhrase?: string;
  machineId?: string;
  machineReady?: boolean;
  machineReachability?: "offline" | "connecting" | "online" | "reconnecting";
  projectCount?: number;
  recoveryExpiresAt?: string;
  discovery?: DiscoveryProgress;
  expiresAt: string;
}

export interface ClientSessionInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  userAgent: string;
  ipHint: string;
  current: boolean;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}
export interface CloudImageUsage {
  machineId: string;
  usedBytes: number;
  quotaBytes: number;
  imageCount: number;
  fileCount: number;
  fileBytes: number;
  fileTypes: Array<{ type: string; count: number; bytes: number }>;
  revision: number;
  level: "normal" | "warning" | "full";
  pendingImageCommands: number;
  canClear: boolean;
}

export interface ImageSessionUsage { logicalSessionId: string; title: string; project: string; cloudBytes: number; imageCount: number; fileBytes: number; fileCount: number; fileTypes: Array<{ type: string; count: number; bytes: number }>; }

export interface VoiceTaskRecord {
  resolution?:{state:'completed';kind:'manual_continuation';nativeTurnId:string;createdAt:string;result:string;historyLimited:boolean}|null;
  todoId:string;intent:string;intentUnavailable:boolean;state:'pending'|'dispatched'|'cancelled'|'completed';revision:number;sourceVoiceId:string|null;createdAt:string;updatedAt:string;
  target:{machineId:string;projectId:string;sessionId:string;host:string;project:string;title:string;provider?:ProviderId;managed?:boolean}|null;targetUnavailable:boolean;
  job:{jobId:string;nativeTurnId:string|null;state:string;result?:string;error?:{code:string;message:string}|null;historyLimited?:boolean;statusFreshness?:'live'|'last_known';deliveredToVoice:boolean;acknowledgedAt:string|null}|null;
}
export interface VoiceTaskPage {items:VoiceTaskRecord[];total:number;nextCursor:string|null;instruction:string;}

export interface SshAccount {
  id: string; machineId: string; name: string; alias: string; algorithm: "ed25519" | "rsa" | "ecdsa"; username: string;
  address: string; port: number; effectiveAddress: string; publicKey: string; fingerprint: string;
  hasPrivateKey: boolean; hasPassphrase: boolean; hostKeyFingerprints: string[];
  verification: { userExists?: boolean | null; authorized?: boolean | null; addresses?: string[]; addressKinds?: Record<string, SshAddressKind>; port?: number | null; listening?: boolean | null; checkedAt?: string; error?: string };
  route: SshRoute; proxyJumpMachineId: string | null;
  description: string; enabled: boolean; sources: string[];
  delivered: { machineId: string; ok: boolean; error?: string; syncedAt: string }[];
  createdAt: string; updatedAt: string;
}
export type SshAddressKind = "lan" | "public" | "overlay";
export type SshRoute = "direct" | "proxyjump" | "auto" | "relay";
export interface SshAccountInput {
  route?: "direct" | "proxyjump" | "auto" | "relay"; proxyJumpMachineId?: string;
  machineId?: string; name?: string; algorithm?: SshAccount["algorithm"]; username: string; address: string; port: number;
  privateKey?: string; publicKey?: string; passphrase?: string; clearPassphrase?: boolean; description: string; enabled: boolean; sources: string[];
}
export interface SshTestResult { machineId: string; machineName: string; ok: boolean; durationMs?: number; error?: string; path?: "direct" | "proxyjump" | "relay" }
export interface SshRelaySettings {
  enabled: boolean; revision: number; updatedAt: string | null; active: number;
  limits: { perSource: number; perTarget: number; perWorkspace: number; resumeGraceSeconds: number };
}
export type SshLinkState = "ok" | "failed" | "untested" | "excluded" | "unsupported";
export interface SshMatrixSource {
  machineId: string; machineName: string; agent: "ready" | "outdated" | "offline"; state: SshLinkState;
  reason?: string; via?: string; delivered?: { ok: boolean; error?: string }; path?: string; testedAt?: string; durationMs?: number; error?: string;
}
export interface SshLinkMatrix {
  hosts: { machineId: string; name: string; platform: string; supported: boolean }[];
  links: { accountId: string; alias: string; targetMachineId: string; targetName: string; route: SshRoute; proxyJumpMachineId: string | null; enabled: boolean; sources: SshMatrixSource[] }[];
}

export interface WorktreeLane {
  path: string; branch: string; base: string; exists: boolean; dirtyFiles: number; ahead: number; behind: number; changedFiles: string[]; lastCommit: string;
  projects: { projectId: string; provider: ProviderId; alias: string }[];
  sessions: { id: string; projectId: string; provider: ProviderId; title: string; executionState: string; running: boolean; updatedAt: string }[];
}
export interface WorktreeOverview {
  customBranchNames?: boolean;
  project: { projectId: string; alias: string; root: string; provider: ProviderId; machineId: string };
  current: string | null; branches: string[]; mainDirtyFiles: number; setupScript: boolean;
  lanes: WorktreeLane[]; overlaps: { file: string; branches: string[] }[]; unmanaged: { path: string; branch: string | null }[];
}
export interface WorktreeDiff { branch: string; base: string; stat: string; patch: string; truncated: boolean; status: string[] }
