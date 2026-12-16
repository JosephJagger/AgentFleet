import {createAntigravityPermissionProfile, linuxSandboxAvailable} from './antigravity-permission-profile.js';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToIO, setTimeout as delay } from 'node:timers/promises';
import { antigravityAccessError, acpAccessReason } from './acp-access-error.js';
import { AcpConnection } from './acp-connection.js';
import { executeGrokManagement } from './acp-grok-manager.js';
import { acpImageBlocks, acpImageInput, grokImageInterjection } from './acp-images.js';
import {
  ACP_COMMANDS,
  assertAcpUnoccupied,
  detectAcp,
  registerCursorWorkerPersistence,
  retainReleasedCursorWorkers,
  type AcpExecutable,
} from './acp-providers.js';
import { buildAcpApprovalAction, extractAcpCommand } from './acp-tool-details.js';
import { isAntigravityShopifyQuery } from './antigravity-mcp-approval.js';
import {
  acpPlanText,
  acpToolItem,
  acpUsage,
  grokLaunchArgs,
  grokModelOptions,
  grokProgressText,
  grokSessionMeta,
  mergeConfigOptions,
  parseConfigOptions,
  parseGrokModels,
  parseGrokSettings,
  type ConfigOption,
  type GrokSettings,
  type TokenCounts,
} from './acp-updates.js';
import {
  buildAntigravityAttachmentBlocks,
  parseAntigravityInit,
  parseAntigravitySessionInfoUpdate,
  parseAntigravityUsageUpdate,
} from './antigravity-acp-adapter.js';
import {
  antigravityLastStep,
  findAntigravityChild,
  hasAntigravityBackgroundTask,
  readAntigravityBackgroundLog,
  readAntigravityChild,
  readAntigravityTurnState,
  readBackgroundResults,
} from './antigravity-background.js';
import { antigravityEditTargets, antigravityReadTarget, verifyAntigravityEditTargets, verifyAntigravityReadTarget, type AntigravityEditScope, type AntigravityEditTargets } from './antigravity-file-approval.js';
import { readAntigravityDraftOptions, readAntigravityModels } from './antigravity-models.js';
import { AntigravityPromptTurn } from './antigravity-prompt-turn.js';
import { AntigravityQuotaReader, type AntigravityQuota } from './antigravity-quota.js';
import { readAntigravityTitle, supportsAntigravityRename, writeAntigravityTitle } from "./antigravity-title.js";
import { assertUniqueTitle } from "./session-title.js";
import { listAntigravityLocalSessions } from './antigravity-sessions.js';
import {
  antigravityLastGenMetadata,
  readAntigravityUsage,
  type AntigravityUsageCache,
} from './antigravity-usage.js';
import {
  parseAntigravityCommands,
  parseAntigravityOptions,
  parseAntigravitySettings,
  supportsAntigravitySandboxFlag,
  type AntigravityCommand,
  type AntigravityOption,
  type AntigravitySettings,
} from './antigravity-settings.js';
import type {
  AppServerCallbacks,
  DiscoveredThreadSummary,
  ThreadHistoryItem,
  ThreadHistorySnapshot,
  ThreadResumeResult,
  ThreadStartResult,
} from './app-server.js';
import type { TurnExtras } from './attachments.js';
import type { CodexSettings } from './codex-settings.js';
import { AGENT_VERSION } from './constants.js';
import { readCursorQuota, type CursorQuota } from './cursor-quota.js';
import { listCursorTerminalSessions, prepareCursorTerminalSession } from './cursor-sessions.js';
import {
  parseCursorModels,
  parseCursorOptions,
  parseCursorSettings,
  type CursorModel,
  type CursorOption,
  type CursorSettings,
} from './cursor-settings.js';
import { checkDevinAuth, devinEnvironment } from './devin-native.js';
import { parseDevinSettings } from './devin-settings.js';
import { AgentError } from './errors.js';
import type { GrokForm } from './grok-elicitation.js';
import { grokForm, grokFormAnswer } from './grok-elicitation.js';
import { grokLiveOperation, grokOperations, parseGrokOperation, type GrokOperationResult } from './grok-operations.js';
import { grokPlan, grokPlanAnswer } from './grok-plan.js';
import { grokBillingQuota, type GrokQuota } from './grok-quota.js';
import { grokQuestionAnswer, grokQuestions } from './grok-questions.js';
import { readGrokUsage } from './grok-usage.js';
import { MAX_IMAGES, validImageUrl } from './images.js';
import type { PermissionProfile } from './permissions.js';
import { unavailableCapabilities, type AcpProviderId, type ProviderAvailability } from './provider-catalog.js';
import { decodeProviderThread, encodeProviderThread } from './provider-identity.js';
import type { ApprovalRecord, ManagedThread, ProjectRecord } from './types.js';
import { inputAnswers, inputQuestions, type InputAnswers, type InputQuestion } from './user-input.js';
import { canonicalJson, isRecord, nowIso, sha256 } from './util.js';

type NativeOption = CursorOption | AntigravityOption;

type AntigravityLaunchPolicy = 'inherit' | 'off' | 'turbo' | 'request-review' | 'proceed-in-sandbox';
function antigravityLaunchPolicy(settings?: AntigravitySettings): AntigravityLaunchPolicy {
  if (settings?.toolPermission === 'always-proceed') return 'turbo';
  return settings?.toolPermission ?? settings?.terminalSandbox ?? 'inherit';
}

interface Session {
  historyReader?: boolean;
  supportsSilentResume?: boolean;
  supportsClose?: boolean;
  childCalls?: Set<string>;
  daemonCalls?: Set<string>;
  settledBackgroundIds?: Set<string>;
  waitingBackground?: boolean;
  backgroundSteerTurn?: AntigravityPromptTurn;
  antigravitySteer?: boolean;
  antigravityTurn?: AntigravityPromptTurn;
  autoModeSelected?: boolean;
  autoApproveUnsandboxed?: boolean;
  launchPolicy: AntigravityLaunchPolicy;
  permissionProfile?: Awaited<ReturnType<typeof createAntigravityPermissionProfile>>;
  approvalTimedOut?: boolean;
  nativeOptions?: NativeOption[];
  nativeCommands?: AntigravityCommand[];
  grokMode?: 'default' | 'plan';
  grokModeSupported?: boolean;
  permissionRequested?: 'default' | 'always' | 'auto';
  id: string;
  cwd: string;
  connection: AcpConnection;
  items: ThreadHistoryItem[];
  turnId?: string;
  lastTurnId?: string;
  cancelled: boolean;
  loading: boolean;
  lost: boolean;
  imageInput: boolean;
  fileInput: boolean;
  permissionMode?: 'default' | 'always' | 'auto';
  configOptions: ConfigOption[];
  cursorOptions: CursorOption[];
  published: Map<string, string>;
  completed: Set<string>;
  itemSizes: Map<string, number>;
  historyBytes: number;
  textPublishedAt: number;
  usageTotals?: TokenCounts;
  antigravityUsageCache?: AntigravityUsageCache;
  contextWindowSize?: number;
  contextWindowUsed?: number;
  pendingUsageUpdate?: TokenCounts;
  nativeWakeupCount: number;
  lastPostTurnActivityAt?: number;
  inFlightTools: Set<string>;
  postTurnFlushTimer?: NodeJS.Timeout;
}

interface Pending {
  session: Session;
  request: ApprovalRecord;
  options: Array<Record<string, unknown>>;
  resolve: (v: unknown) => void;
  timer: NodeJS.Timeout;
  kind: 'permission' | 'question' | 'plan' | 'grokForm' | 'grokPlan' | 'grokQuestion';
  form?: GrokForm;
  projectFile?: { kind: 'edit'; edit: AntigravityEditTargets; scope: AntigravityEditScope } | { kind: 'read'; path: string };
  questions?: InputQuestion[] | undefined;
  nativeQuestions?: Array<Record<string, unknown>> | undefined;
}

function clipUtf8(value: string, max = 24000) {
  if (Buffer.byteLength(value) <= max) return { text: value, truncated: false };
  let text = Buffer.from(value).subarray(0, max).toString('utf8');
  if (text.endsWith('\uFFFD')) text = text.slice(0, -1);
  return { text, truncated: true };
}

const dependencies = {
  antigravityLastStep,
  antigravityLastGenMetadata,
  readAntigravityUsage,
  findAntigravityChild,
  hasAntigravityBackgroundTask,
  readAntigravityBackgroundLog,
  readAntigravityChild,
  readAntigravityTurnState,
  readBackgroundResults,
  backgroundWaitTiming: { pollMs: 250, logPollMs: 1000, wakeupGraceMs: 20000, quietMs: 2000, handoffGraceMs: 45000 } as {
    pollMs?: number;
    logPollMs?: number;
    wakeupGraceMs?: number;
    quietMs?: number;
    handoffGraceMs?: number;
  },
  readAntigravityModels,
  readAntigravityDraftOptions,
  createAntigravityPermissionProfile,
  linuxSandboxAvailable,
  readAntigravitySandboxSettings: (path: string) => readFile(path, 'utf8'),
  quotaReader: () => new AntigravityQuotaReader(),
  checkDevinAuth,
  antigravitySessions: listAntigravityLocalSessions,
  readAntigravityTitle,
  writeAntigravityTitle,
  cursorSessions: listCursorTerminalSessions,
  prepareCursor: prepareCursorTerminalSession,
  detect: detectAcp,
  unoccupied: assertAcpUnoccupied,
  readGrokUsage,
  readCursorQuota,
  connection: (o: ConstructorParameters<typeof AcpConnection>[0]) => new AcpConnection(o),
};

/** New providers have their own processes and cannot fall through to Codex methods. */
export class AcpRuntime {
  availability: ProviderAvailability & {
    modelCatalogReadAt?: string;
    nativeManagement?: boolean;
    grokControls?: { planMode: boolean; permissionSync: boolean };
    grokTools?: string[];
    commands?: { name: string; description: string; hint?: string }[];
    models?: import('./acp-updates.js').GrokModel[];
    quota?: GrokQuota;
    antigravityQuota?: AntigravityQuota;
    antigravityQuotaCleared?: boolean;
    antigravityModels?: Awaited<ReturnType<typeof readAntigravityModels>>;
    antigravitySandboxAvailable?: boolean;
    antigravityDraftOptions?: AntigravityOption[];
    antigravityCommands?: AntigravityCommand[];
    cursorQuota?: CursorQuota;
    cursorModels?: CursorModel[];
  } = { installed: false, version: null, state: 'missing', checkedAt: nowIso(), capabilities: unavailableCapabilities() };

  private executable: AcpExecutable | null = null;
  private executableStamp = -1;
  private readonly sessions = new Map<string, Session>();
  private readonly opening = new Map<string, { cwd: string; promise: Promise<Session> }>();
  private readonly catalog = new Map<string, DiscoveredThreadSummary>();
  private readonly pending = new Map<string, Pending>();
  private readonly owned = new Set<number>();
  private readonly deps: typeof dependencies;
  private refreshing: Promise<void> | undefined;
  private stopped = false;
  private antigravityProbeBlocked = false;
  private antigravityProbeRetryAt = 0;
  private readonly antigravityLocalIds = new Set<string>();
  private devinProbeBlocked = false;
  private devinAuthCheckedAt = 0;
  private devinAuthCheck: Promise<void> | undefined;
  private nextModelRead = 0;
  private hasObservedTurnUsage = false;
  private lastQuotaAttemptAt = 0;

  retryDiscovery(): void {
    this.nextModelRead = 0;
    this.antigravityQuotaReader.retry();
    this.antigravityProbeBlocked = false;
    this.antigravityProbeRetryAt = 0;
    this.devinProbeBlocked = false;
    this.devinAuthCheckedAt = 0;
  }

  private async ensureDevinAuth(): Promise<void> {
    if (this.provider !== 'devin' || !this.executable) return;
    if (Date.now() - this.devinAuthCheckedAt < 300000) return;
    if (!this.devinAuthCheck) {
      this.devinAuthCheck = this.deps
        .checkDevinAuth(this.executable, this.owned)
        .then(() => {
          this.devinAuthCheckedAt = Date.now();
        })
        .finally(() => {
          this.devinAuthCheck = undefined;
        });
    }
    await this.devinAuthCheck;
  }

  private nativeOptionsPayload(session: Session) {
    if (this.provider === 'devin') return { devinOptions: session.nativeOptions ?? [] };
    if (this.provider === 'antigravity') {
      const commands = session.nativeCommands ?? this.availability.antigravityCommands;
      return {
        antigravityOptions: session.nativeOptions ?? [],
        ...(commands?.length ? { antigravityCommands: commands } : {}),
      };
    }
    return {};
  }

  private cursorQuotaIdentity: string | undefined;
  private readonly antigravityQuotaReader: AntigravityQuotaReader;
  private quotaCheckedAt = 0;
  private quotaReading: Promise<void> | undefined;
  private readonly connections = new Set<AcpConnection>();

  constructor(
    readonly provider: AcpProviderId,
    private readonly callbacks: AppServerCallbacks,
    readonly appServerEpoch: string,
    overrides: Partial<typeof dependencies> = {},
  ) {
    this.deps = { ...dependencies, ...overrides };
    this.antigravityQuotaReader = this.deps.quotaReader();
    if (provider === 'cursor' && callbacks.cursorWorkerPersistence) {
      registerCursorWorkerPersistence(this.owned, callbacks.cursorWorkerPersistence);
    }
  }

  async start(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        // Re-spawning `--version` every catalog scan is wasteful; a found CLI is only re-detected when its file changes or disappears.
        const stamp = this.executable ? await stat(this.executable.executable).then(f => f.mtimeMs, () => -1) : -1;
        if (this.executable && stamp === this.executableStamp && stamp >= 0) return;
        this.nextModelRead = 0;
        delete this.availability.modelCatalogReadAt;
        delete this.availability.antigravityModels;
        delete this.availability.antigravityDraftOptions;
        delete this.availability.cursorModels;
        this.executable = await this.deps.detect(this.provider);
        this.executableStamp = this.executable ? await stat(this.executable.executable).then(f => f.mtimeMs, () => -1) : -1;
        this.availability = {
          ...this.availability,
          installed: Boolean(this.executable),
          version: this.executable?.version ?? null,
          state: this.executable
            ? this.availability.version === this.executable.version
              ? this.availability.state === 'missing'
                ? 'checking'
                : this.availability.state
              : 'checking'
            : 'missing',
          checkedAt: nowIso(),
        };
        if (this.provider === 'antigravity' && this.executable) {
          void this.refreshAntigravityQuota();
        }
      } catch {
        this.availability.state = 'error';
        this.availability.error = 'Unable to inspect official CLI';
      }
    })().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  async refreshQuota(force = false): Promise<void> {
    if (this.provider !== 'antigravity' || this.stopped) return;
    if (!this.executable) await this.start();
    if (this.stopped || !this.executable) return;
    if (force) this.antigravityQuotaReader.retry();
    await this.refreshAntigravityQuota();
  }

  async assertUpdateIdle(): Promise<void> {
    if (this.hasActiveWork()) {
      throw new AgentError('PROVIDER_TURN_ACTIVE', 'Finish native work before updating');
    }
    await this.deps.unoccupied(this.provider, this.owned);
  }

  hasActiveWork(): boolean {
    for (const session of this.sessions.values()) {
      if (session.lost) continue;
      if (session.turnId || session.waitingBackground || session.postTurnFlushTimer !== undefined) return true;
      if (this.hasActivePostTurnWork(session)) return true;
      if (this.provider === 'antigravity' && session.lastTurnId) {
        if (session.lastPostTurnActivityAt && Date.now() - session.lastPostTurnActivityAt < 15_000) return true;
        const state = this.deps.readAntigravityTurnState(this.native(session.id), session.daemonCalls);
        if (state.activeStep || state.pendingToolCalls) return true;
      }
    }
    return false;
  }

  async stop(): Promise<void> {
    if ([...this.sessions.values()].some(s => s.turnId && !s.lost)) {
      throw new AgentError('PROVIDER_TURN_ACTIVE', 'Finish native work before stopping');
    }
    this.stopped = true;
    await this.quotaReading;
    await this.modelRead?.catch(() => undefined);
    await Promise.all([...this.sessions.keys()].map(id => this.unsubscribeThread(id)));
    await Promise.all([...this.connections].map(connection => connection.closeAndWait()));
  }

  private native(id: string): string {
    const parsed = decodeProviderThread(id);
    if (!parsed || parsed.provider !== this.provider) {
      throw new AgentError('PROVIDER_ID_MISMATCH', 'Session belongs to another provider');
    }
    return parsed.nativeId;
  }

  private async connect(cwd: string, session?: Session, launchArgs?: string[], env?: NodeJS.ProcessEnv): Promise<AcpConnection> {
    if (this.stopped) throw new AgentError('ACP_CLOSED', 'Provider runtime stopped');
    if (!this.executable) await this.start();
    if (this.stopped) throw new AgentError('ACP_CLOSED', 'Provider runtime stopped');
    if (!this.executable) throw new AgentError('PROVIDER_NOT_INSTALLED', 'Official CLI is not installed');
    if (this.provider === 'devin') {
      try {
        await this.ensureDevinAuth();
      } catch (error) {
        this.markFailure(error);
        throw error;
      }
      env = devinEnvironment(env);
    }
    let connection: AcpConnection;
    connection = this.deps.connection({
      diagnoseAccess: this.provider === 'antigravity',
      executable: this.executable.executable,
      args: launchArgs ?? [...this.executable.prefix, ...ACP_COMMANDS[this.provider].args],
      cwd,
      ...(env ? { env } : {}),
      notification: async (method, params) => {
        if (session) await this.notification(session, method, params);
      },
      request: async (method, params) => {
        if (!session) throw new AgentError('ACP_NO_SESSION', 'No session is authorized');
        return this.request(session, method, params);
      },
      processExited: () => {
        void session?.permissionProfile?.close().catch(() => undefined);
        this.connections.delete(connection);
        if (connection.pid) this.owned.delete(connection.pid);
      },
      exit: () => {
        if (session && !session.lost) {
          session.lost = true;
          this.clearPostTurnFlush(session);
          this.resolvePending(session);
          if (session.turnId) {
            void this.callbacks.onThreadExit?.(session.id, this.appServerEpoch, 'Native connection lost; task outcome is unknown');
          }
        }
      },
    });
    this.connections.add(connection);
    connection.start();
    if (connection.pid) this.owned.add(connection.pid);
    try {
      const init = await connection.call('initialize', {
        protocolVersion: 1,
        clientCapabilities: this.provider === 'cursor' ? { _meta: { parameterizedModelPicker: true } } : {},
        clientInfo: { name: 'agentfleets', version: AGENT_VERSION },
      });
      if (!isRecord(init) || init.protocolVersion !== 1 || !isRecord(init.agentCapabilities)) {
        throw new AgentError('ACP_INCOMPATIBLE', 'Unsupported native protocol handshake');
      }
      const capabilities = init.agentCapabilities;
      const extensionMeta = isRecord(capabilities._meta) ? capabilities._meta : {};
      const grokCapabilities = isRecord(extensionMeta['x.ai/capabilities']) ? extensionMeta['x.ai/capabilities'] : {};
      const toolOverrides = isRecord(grokCapabilities.toolOverrides) ? grokCapabilities.toolOverrides : {};
      const sessionCapabilities = isRecord(capabilities.sessionCapabilities) ? capabilities.sessionCapabilities : {};
      const meta = isRecord(init._meta) ? init._meta : {};
      const modelState = isRecord(meta.modelState) ? meta.modelState : {};
      const models = this.provider === 'grok' ? parseGrokModels(modelState.availableModels) : [];
      if (session && models.length) {
        session.configOptions = grokModelOptions(models, typeof modelState.currentModelId === 'string' ? modelState.currentModelId : undefined);
      }

      const nativeVersion = isRecord(init.agentInfo) && typeof init.agentInfo.version === 'string' ? init.agentInfo.version : '';
      let steer = false;
      let files = false;
      if (this.provider === 'antigravity') {
        const agyInit = parseAntigravityInit(init, nativeVersion);
        steer = agyInit.steer;
        files = agyInit.supportsEmbeddedContext;
        if (session) {
          session.supportsSilentResume = agyInit.supportsSilentResume;
          session.supportsClose = agyInit.supportsClose;
          session.antigravitySteer = agyInit.steer;
          session.fileInput = agyInit.supportsEmbeddedContext;
          if (agyInit.commands.length) session.nativeCommands = agyInit.commands;
        }
        if (agyInit.commands.length) {
          this.availability.antigravityCommands = agyInit.commands;
        }
      }

      // Grok exposes a separate extension; probe its handler without a session.
      if (this.provider === 'grok') {
        try {
          await connection.call('_x.ai/interject', {}, 3000);
        } catch (error) {
          steer = error instanceof AgentError && error.code === 'ACP_REMOTE_ERROR' && error.message.includes('(-32602)');
        }
      }
      let planMode = false;
      if (this.provider === 'grok') {
        try {
          await connection.call('session/set_mode', {}, 3000);
        } catch (error) {
          planMode = error instanceof AgentError && error.code === 'ACP_REMOTE_ERROR' && error.message.includes('(-32602)');
        }
      }
      if (session) session.grokModeSupported = planMode;
      const permissionSync = this.provider === 'grok' && /^grok 1\.0\.70(?:\s|$)/.test(this.executable.version);
      const images = acpImageInput(this.provider, this.executable.version, init);
      if (session) session.imageInput = images;

      this.availability = {
        ...(this.availability.modelCatalogReadAt ? { modelCatalogReadAt: this.availability.modelCatalogReadAt } : {}),
        ...(this.availability.antigravitySandboxAvailable !== undefined ? {antigravitySandboxAvailable:this.availability.antigravitySandboxAvailable} : {}),
        ...(this.availability.antigravityModels ? { antigravityModels: this.availability.antigravityModels } : {}),
        ...(this.availability.antigravityDraftOptions ? { antigravityDraftOptions: this.availability.antigravityDraftOptions } : {}),
        ...(this.availability.antigravityQuota ? { antigravityQuota: this.availability.antigravityQuota } : {}),
        ...(this.availability.antigravityQuotaCleared ? { antigravityQuotaCleared: true } : {}),
        ...(this.availability.antigravityCommands?.length ? { antigravityCommands: this.availability.antigravityCommands } : {}),
        ...(this.availability.quota ? { quota: this.availability.quota } : {}),
        ...(this.provider === 'cursor' && this.availability.cursorQuota ? { cursorQuota: this.availability.cursorQuota } : {}),
        ...(this.provider === 'cursor' && this.availability.cursorModels ? { cursorModels: this.availability.cursorModels } : {}),
        ...(this.provider === 'grok'
          ? {
              nativeManagement: true,
              grokControls: { planMode, permissionSync },
              grokTools: ['x_keyword_search', 'x_semantic_search'].filter(k => toolOverrides[k] === true),
              commands: Array.isArray(meta.availableCommands)
                ? meta.availableCommands
                    .filter(isRecord)
                    .filter(c => typeof c.name === 'string' && /^[a-z0-9-]{1,80}$/.test(c.name) && typeof c.description === 'string')
                    .slice(0, 80)
                    .map(c => ({
                      name: String(c.name),
                      description: String(c.description).slice(0, 500),
                      ...(isRecord(c.input) && typeof c.input.hint === 'string' ? { hint: c.input.hint.slice(0, 200) } : {}),
                    }))
                : [],
            }
          : {}),
        installed: true,
        version: this.executable.version,
        state: 'ready',
        checkedAt: nowIso(),
        ...(models.length ? { models } : {}),
        capabilities: {
          ...unavailableCapabilities(),
          rename: this.provider === "grok" || this.provider === "antigravity" && supportsAntigravityRename(this.executable.version),
          steer,
          models:
            models.length > 0 ||
            !!this.availability.antigravityModels?.length ||
            (this.provider === 'cursor' && !!this.availability.cursorModels?.length),
          usage:
            this.provider === 'antigravity'
              ? Boolean(this.availability.antigravityQuota || this.hasObservedTurnUsage)
              : (this.provider === 'grok' || this.provider === 'cursor') && this.availability.capabilities.usage,
          images,
          files,
          create: true,
          prompt: true,
          cancel: true,
          approval: true,
          input: this.provider === 'cursor' || this.provider === 'grok',
          resume: capabilities.loadSession === true,
          history: capabilities.loadSession === true,
          discover: isRecord(sessionCapabilities.list),
        },
      };
      return connection;
    } catch (error) {
      connection.close();
      this.markFailure(error);
      throw (this.provider === 'antigravity' ? antigravityAccessError(error) : undefined) ?? error;
    }
  }

  /** Keep protocol readiness separate from per-request account eligibility. */
  private markFailure(error: unknown): void {
    const access = this.provider === 'antigravity' ? acpAccessReason(error) : undefined;
    if (this.provider === 'antigravity' && access && access !== 'credentials' && this.availability.state === 'ready') {
      // Successful protocol connection remains usable. Account eligibility belongs
      // to the operation that failed, not to installation/login or the picker.
      this.antigravityProbeBlocked = true;
      return;
    }
    if (this.provider === 'devin') {
      this.devinProbeBlocked = true;
      this.devinAuthCheckedAt = 0;
    }
    const login =
      this.provider === 'devin'
        ? error instanceof AgentError && error.code === 'DEVIN_LOGIN_REQUIRED'
        : this.provider === 'antigravity'
          ? access === 'credentials'
          : error instanceof AgentError && /\(-32000\)/.test(error.message);
    if (this.provider === 'cursor') {
      delete this.availability.cursorQuota;
      this.cursorQuotaIdentity = undefined;
      this.quotaCheckedAt = 0;
    }
    if (this.provider === 'antigravity') {
      const transient = error instanceof AgentError && ['ACP_TIMEOUT', 'ACP_DISCONNECTED'].includes(error.code);
      this.antigravityProbeBlocked = !transient;
      this.antigravityProbeRetryAt = transient ? Date.now() + 60_000 : 0;
      delete this.availability.antigravityModels;
      if (login) delete this.availability.antigravityDraftOptions;
      this.nextModelRead = 0;
      if (login) {
        delete this.availability.antigravityQuota;
        this.availability.antigravityQuotaCleared = true;
        this.antigravityQuotaReader.clear(true);
      }
    }
    this.availability.state = login ? 'login_required' : 'unverified';
    this.availability.checkedAt = nowIso();
    this.availability.capabilities = unavailableCapabilities();
    // Only the stable error code is surfaced, never native output that could contain credentials.
    if (error instanceof AgentError) this.availability.error = error.code;
    else delete this.availability.error;
  }

  private modelRead: Promise<string> | undefined;

  refreshModelChoices(connection?: AcpConnection): Promise<string> {
    if (!this.modelRead) {
      this.modelRead = this.readModelChoices(connection).finally(() => {
        this.modelRead = undefined;
      });
    }
    return this.modelRead;
  }

  private async readModelChoices(connection?: AcpConnection): Promise<string> {
    if (!this.executable) await this.start();
    if (!this.executable || this.stopped) throw new AgentError('PROVIDER_RUNTIME_UNAVAILABLE', 'Model reader is unavailable');
    if (this.provider === 'antigravity') {
      const models = await this.deps.readAntigravityModels(this.executable, this.owned).catch(() => {
        throw new AgentError('MODEL_CATALOG_REFRESH_FAILED', '模型列表加载失败，请稍后重试。');
      });
      if (!models.length) throw new AgentError('MODEL_CATALOG_EMPTY', '主机未返回模型列表');
      this.availability.antigravitySandboxAvailable = await this.deps.linuxSandboxAvailable();
      this.availability.antigravityModels = models;
      const draftOptions = await this.deps.readAntigravityDraftOptions(this.executable, this.owned).catch(() => undefined);
      if (draftOptions) this.availability.antigravityDraftOptions = draftOptions;
      this.nextModelRead = Date.now() + 30 * 60_000;
    } else if (this.provider === 'cursor') {
      const reader = connection ?? (await this.connect(homedir()));
      try {
        const result = await reader.call('cursor/list_available_models', {}, 15000);
        const models = parseCursorModels(isRecord(result) ? result.models : undefined);
        if (!models.length) throw new AgentError('MODEL_CATALOG_EMPTY', '主机未返回模型列表');
        this.availability.cursorModels = models;
      } finally {
        if (!connection) reader.close();
      }
    } else {
      throw new AgentError('CATALOG_READ_UNSUPPORTED', 'Provider has no host model reader');
    }
    this.availability.capabilities.models = true;
    return (this.availability.modelCatalogReadAt = nowIso());
  }

  private async antigravityCatalogTitle(nativeId: string, id: string, summary: string) {
    const annotation = await this.deps.readAntigravityTitle(nativeId);
    if (annotation) return { title: annotation, titleSource: 'name' as const };
    const managed = this.callbacks.findManagedThread(id);
    if (managed?.origin === 'agentfleet' && managed.titleSource === 'name' && managed.title) {
      return { title: managed.title, titleSource: 'name' as const };
    }
    return { title: summary, titleSource: 'preview' as const };
  }

  async listThreads(): Promise<DiscoveredThreadSummary[]> {
    await this.start();
    if (!this.executable) {
      if (this.provider === 'cursor') delete this.availability.cursorQuota;
      if (this.provider === 'antigravity') {
        delete this.availability.antigravityQuota;
        this.availability.antigravityQuotaCleared = true;
        delete this.availability.antigravityModels;
        this.nextModelRead = 0;
        this.antigravityQuotaReader.clear(true);
      }
      return [];
    }
    if (this.provider === 'devin' && this.devinProbeBlocked) {
      return [...this.catalog.values()].map(row => ({ ...row, executionState: 'unknown' as const }));
    }
    if (this.provider === 'antigravity') void this.refreshAntigravityQuota();
    const nativeRows = this.provider === 'antigravity' ? await this.deps.antigravitySessions() : [];
    const nativeIds = new Set(nativeRows.map(row => encodeProviderThread('antigravity', row.id)));
    for (const id of this.antigravityLocalIds) {
      if (!nativeIds.has(id)) {
        if (!this.sessions.has(id)) this.catalog.delete(id);
        this.antigravityLocalIds.delete(id);
      }
    }
    const observed = new Set<string>();
    let unoccupied = false;
    const mergeNative = async () => {
      for (const row of nativeRows) {
        const id = encodeProviderThread('antigravity', row.id);
        const prior = this.catalog.get(id);
        if (observed.has(id)) {
          if (prior && resolve(prior.cwd) !== row.cwd) {
            throw new AgentError('ANTIGRAVITY_SESSION_CONFLICT', 'Antigravity 原生目录存在冲突的会话工作区');
          }
          this.antigravityLocalIds.delete(id);
          continue;
        }
        this.antigravityLocalIds.add(id);
        observed.add(id);
        this.catalog.set(id, {
          nativeThreadId: id,
          cwd: row.cwd,
          ...await this.antigravityCatalogTitle(row.id, id, row.title),
          executionState: this.sessions.get(id)?.turnId ? 'running' : unoccupied ? 'idle' : 'unknown',
          historyMode: 'legacy',
        });
      }
    };
    if (this.provider === 'antigravity' && (this.antigravityProbeBlocked || Date.now() < this.antigravityProbeRetryAt)) {
      await mergeNative();
      return [...this.catalog.values()].map(row => ({ ...row, executionState: 'unknown' as const }));
    }

    const reusable =
      this.provider === 'antigravity'
        ? [...this.sessions.values()].find(s => !s.lost && !s.loading && !s.historyReader && !s.turnId)
        : undefined;
    let connection: AcpConnection | undefined = reusable?.connection;
    let ownsConnection = false;
    try {
      if (!connection) {
        connection = await this.connect(homedir());
        ownsConnection = true;
      }
      if (this.provider === 'antigravity' && Date.now() >= this.nextModelRead) {
        const previous = JSON.stringify([this.availability.antigravityModels, this.availability.antigravityDraftOptions]);
        this.nextModelRead = Date.now() + 30 * 60_000;
        try {
          await this.refreshModelChoices(connection);
        } catch {
          delete this.availability.antigravityModels;
          this.availability.capabilities.models = false;
        }
        if (previous !== JSON.stringify([this.availability.antigravityModels, this.availability.antigravityDraftOptions])) {
          this.callbacks.onCatalogChanged?.(this.appServerEpoch);
        }
      }
      if (this.provider === 'grok') await this.refreshGrokQuota(connection);
      if (this.provider === 'cursor' && Date.now() - this.quotaCheckedAt >= 120000) {
        this.quotaCheckedAt = Date.now();
        // Account allowance is not an ACP method; Cursor's own account service reports it for the logged-in principal.
        try {
          const quota = await this.deps.readCursorQuota({
            onIdentity: key => {
              if (!key || key !== this.cursorQuotaIdentity) delete this.availability.cursorQuota;
              this.cursorQuotaIdentity = key;
            },
          });
          if (quota) this.availability.cursorQuota = quota;
          else delete this.availability.cursorQuota;
        } catch {
          /* Keep the timestamped prior observation; failure is never zero quota. */
        }
        try {
          await this.refreshModelChoices(connection);
        } catch {
          /* Optional extension: leave settings unavailable, never borrow Grok models. */
        }
      }
      if (!this.availability.capabilities.discover) {
        await mergeNative();
        return [...this.catalog.values()];
      }
      try {
        await this.deps.unoccupied(this.provider, this.owned);
        unoccupied = true;
      } catch {
        /* Unknown ownership is never idle. */
      }
      const seen = new Set<string>();
      let cursor: string | undefined;
      let complete = false;
      for (let page = 0; page < 20; page++) {
        const result = await connection.call('session/list', { ...(cursor ? { cursor } : {}) });
        if (!isRecord(result) || !Array.isArray(result.sessions)) {
          throw new AgentError('ACP_CATALOG_INVALID', 'Invalid session catalog');
        }
        for (const row of result.sessions) {
          if (isRecord(row) && typeof row.sessionId === 'string' && typeof row.cwd === 'string' && isAbsolute(row.cwd)) {
            const id = encodeProviderThread(this.provider, row.sessionId);
            observed.add(id);
            const title = typeof row.title === 'string' ? row.title.slice(0, 200) : this.provider;
            const managed = this.provider === 'grok' ? this.callbacks.findManagedThread(id) : undefined;
            this.catalog.set(id, {
              nativeThreadId: id,
              cwd: row.cwd,
              ...(this.provider === 'antigravity' ? await this.antigravityCatalogTitle(row.sessionId, id, title) : { title }),
              ...(this.provider === 'grok' && typeof row.title === 'string' && row.title.trim() && (managed?.origin !== "agentfleet" || managed.nativeTitleSynced) ? { titleSource: 'name' as const } : {}),
              executionState: this.sessions.get(id)?.turnId ? 'running' : unoccupied ? 'idle' : 'unknown',
              historyMode: 'legacy',
            });
          }
        }
        if (typeof result.nextCursor !== 'string' || !result.nextCursor) {
          complete = true;
          break;
        }
        if (seen.has(result.nextCursor)) throw new AgentError('ACP_CURSOR_REPEATED', 'Native session cursor repeated');
        seen.add(result.nextCursor);
        cursor = result.nextCursor;
      }
      if (!complete) throw new AgentError('ACP_CATALOG_LIMIT', 'Native catalog exceeds supported page limit');
      if (this.provider === 'cursor') {
        for (const row of await this.deps.cursorSessions()) {
          const id = encodeProviderThread('cursor', row.id);
          const prior = this.catalog.get(id);
          if (observed.has(id) && prior && resolve(prior.cwd) !== row.cwd) {
            throw new AgentError('CURSOR_SESSION_CONFLICT', 'Cursor 原生目录存在冲突的会话工作区');
          }
          observed.add(id);
          this.catalog.set(id, {
            nativeThreadId: id,
            cwd: row.cwd,
            title: row.title,
            titleSource: 'name',
            executionState: this.sessions.get(id)?.turnId ? 'running' : unoccupied ? 'idle' : 'unknown',
            historyMode: 'legacy',
          });
        }
      }
      await mergeNative();
      for (const id of this.catalog.keys()) if (!observed.has(id) && !this.sessions.has(id)) this.catalog.delete(id);
      return [...this.catalog.values()];
    } catch (error) {
      if (error instanceof AgentError && error.code === 'ANTIGRAVITY_SESSION_CONFLICT') throw error;
      if (this.provider === 'antigravity' || this.provider === 'devin' || (error instanceof AgentError && /\(-32000\)/.test(error.message))) {
        this.markFailure(error);
      }
      // Local discovery is independent of ACP. Keep the failure status until a
      // later probe succeeds, even when native sessions can still be listed locally.
      if (this.provider === 'antigravity' && nativeRows.length) {
        observed.clear();
        await mergeNative();
        return [...this.catalog.values()].map(row => ({ ...row, executionState: 'unknown' as const }));
      }
      throw (this.provider === 'antigravity' ? antigravityAccessError(error) : undefined) ?? error;
    } finally {
      if (ownsConnection) connection?.close();
    }
  }

  private refreshAntigravityQuota(): Promise<void> {
    if (this.stopped || !this.executable) return Promise.resolve();
    if (this.quotaReading) return this.quotaReading;
    const before = JSON.stringify({
      quota: this.availability.antigravityQuota,
      cleared: this.availability.antigravityQuotaCleared,
    });
    this.lastQuotaAttemptAt = Date.now();
    this.quotaReading = this.antigravityQuotaReader
      .read(this.executable, this.owned)
      .then(quota => {
        if (this.stopped) return;
        if (quota) {
          this.availability.antigravityQuota = quota;
          delete this.availability.antigravityQuotaCleared;
        } else {
          delete this.availability.antigravityQuota;
          if (this.antigravityQuotaReader.isUnavailable) {
            this.availability.antigravityQuotaCleared = true;
          }
        }
        this.availability.capabilities.usage = Boolean(this.availability.antigravityQuota || this.hasObservedTurnUsage);
        const after = JSON.stringify({
          quota: this.availability.antigravityQuota,
          cleared: this.availability.antigravityQuotaCleared,
        });
        if (after !== before) this.callbacks.onQuotaChanged?.();
      })
      .catch(() => undefined)
      .finally(() => {
        this.quotaReading = undefined;
      });
    return this.quotaReading;
  }

  private async refreshGrokQuota(connection: AcpConnection) {
    if (this.quotaReading) return this.quotaReading;
    if (Date.now() - this.quotaCheckedAt < 120000) return;
    this.quotaCheckedAt = Date.now();
    this.quotaReading = (async () => {
      try {
        // ACP extension methods carry an underscore on the JSON-RPC wire.
        const quota = grokBillingQuota(await connection.call('_x.ai/billing', {}, 3000));
        if (quota) this.availability.quota = quota;
      } catch {
        /* Keep the timestamped prior observation; failure is never zero quota. */
      }
    })().finally(() => {
      this.quotaReading = undefined;
    });
    return this.quotaReading;
  }

  private async open(id: string, cwd: string, fresh = false, settings?: GrokSettings, writer = false, launchPolicy: AntigravityLaunchPolicy = 'inherit'): Promise<Session> {
    if (fresh) return this.openOwned(id, cwd, true, settings, writer, launchPolicy);
    const pending = this.opening.get(id);
    if (pending) {
      if (resolve(pending.cwd) !== resolve(cwd)) throw new AgentError('PROVIDER_CWD_CHANGED', 'Session workspace changed');
      const opened = await pending.promise;
      if (!writer || (!opened.historyReader && opened.launchPolicy === launchPolicy)) return opened;
      return this.open(id, cwd, false, settings, true, launchPolicy);
    }
    const promise = this.openOwned(id, cwd, false, settings, writer, launchPolicy).finally(() => {
      this.opening.delete(id);
    });
    this.opening.set(id, { cwd, promise });
    return promise;
  }

  private launchArgs(settings?: GrokSettings, launchPolicy: AntigravityLaunchPolicy = 'inherit'): string[] {
    const command = this.provider === 'grok' ? grokLaunchArgs(ACP_COMMANDS.grok.args, settings) : ACP_COMMANDS[this.provider].args;
    const args = [...(this.executable?.prefix ?? []), ...command];
    if (launchPolicy === 'proceed-in-sandbox') args.push('--sandbox');
    else if (launchPolicy !== 'inherit') args.push('--sandbox=false');
    if (launchPolicy === 'turbo') args.push('--dangerously-skip-permissions');
    return args;
  }

  private rememberOptions(session: Session, value: unknown): void {
    if (!isRecord(value)) return;
    const update = isRecord(value.update) ? value.update : undefined;
    if (this.provider === 'antigravity' || this.provider === 'devin') {
      const raw = value.configOptions ?? update?.configOptions;
      if (Array.isArray(raw)) {
        session.nativeOptions = this.provider === 'antigravity' ? parseAntigravityOptions(raw) : parseCursorOptions(raw);
        this.availability.capabilities.models = session.nativeOptions.some(o => o.category === 'model' || o.id === 'model');
      }
      if (this.provider === 'antigravity') {
        const modes = isRecord(value.modes) ? value.modes : undefined;
        if (typeof modes?.currentModeId === 'string' && session.nativeOptions) {
          const modeOpt = session.nativeOptions.find(o => o.id === 'mode');
          if (modeOpt) modeOpt.current = modes.currentModeId;
          session.autoModeSelected = session.launchPolicy === 'inherit' && modes.currentModeId === 'auto';
        }
        const rawCommands = value.availableCommands ?? update?.availableCommands;
        if (Array.isArray(rawCommands)) {
          const parsed = parseAntigravityCommands(rawCommands);
          session.nativeCommands = parsed;
          if (parsed.length) this.availability.antigravityCommands = parsed;
        }
      }
      return;
    }
    if (this.provider === 'cursor') {
      const raw = value.configOptions ?? update?.configOptions;
      if (Array.isArray(raw)) session.cursorOptions = parseCursorOptions(raw);
      return;
    }
    const modes = isRecord(value.modes) ? value.modes : undefined;
    const mode = modes?.currentModeId;
    if (this.provider === 'grok' && (mode === 'plan' || mode === 'default')) session.grokMode = mode;
    const list = parseConfigOptions(value.configOptions ?? update?.configOptions ?? update?.options);
    if (list.length) session.configOptions = mergeConfigOptions(session.configOptions, list);
  }

  private async openOwned(id: string, cwd: string, fresh = false, settings?: GrokSettings, writer = false, launchPolicy: AntigravityLaunchPolicy = 'inherit'): Promise<Session> {
    if (!isAbsolute(cwd)) throw new AgentError('PROJECT_PATH_INVALID', 'An absolute workspace is required');
    const existing = this.sessions.get(id);
    if (existing && !existing.lost) {
      if (resolve(existing.cwd) !== resolve(cwd)) throw new AgentError('PROVIDER_CWD_CHANGED', 'Session workspace changed');
      if (!writer || (!existing.historyReader && existing.launchPolicy === launchPolicy && (!existing.permissionProfile || await existing.permissionProfile.current()))) return existing;
      if (existing.turnId || this.hasActivePostTurnWork(existing)) {
        throw new AgentError('PROVIDER_TURN_ACTIVE', '会话仍有后台任务，请等任务结束后切换终端沙盒');
      }
      // Use silent resume for writes. Launch flags are fixed for the life of the ACP process.
      await this.unsubscribeThread(id);
    }
    // A protocol disconnect is not proof that the OS writer has exited. Keep
    // closing children owned, and confirm their exit before opening a replacement.
    await Promise.all([...this.connections].filter(connection => connection.closing).map(connection => connection.closeAndWait()));
    await this.deps.unoccupied(this.provider, this.owned);
    const session = {
      id,
      cwd,
      items: [],
      cancelled: false,
      loading: true,
      launchPolicy,
      lost: false,
      imageInput: false,
      fileInput: false,
      permissionMode: this.provider === 'grok' ? settings?.permissionMode : (settings?.permissionMode ?? 'default'),
      configOptions: [],
      cursorOptions: [],
      published: new Map<string, string>(),
      completed: new Set<string>(),
      itemSizes: new Map<string, number>(),
      historyBytes: 0,
      textPublishedAt: 0,
      nativeWakeupCount: 0,
      inFlightTools: new Set<string>(),
    } as unknown as Session;
    let env: NodeJS.ProcessEnv | undefined;
    if (this.provider === 'cursor' && !fresh) {
      const row = (await this.deps.cursorSessions()).find(row => row.id === this.native(id));
      if (row) {
        if (row.cwd !== resolve(cwd)) throw new AgentError('PROVIDER_CWD_CHANGED', 'Cursor 会话工作区已变化');
        await this.start();
        await this.deps.prepareCursor(row, this.executable?.version ?? '');
        env = { ...process.env, CURSOR_CONFIG_DIR: row.root };
      }
    }
    const args = this.launchArgs(settings, launchPolicy);
    if (launchPolicy === 'request-review' || launchPolicy === 'proceed-in-sandbox') {
      session.permissionProfile = await this.deps.createAntigravityPermissionProfile(launchPolicy);
      args.push('--cli_dir_name', session.permissionProfile.name);
    }
    try {
      session.connection = await this.connect(cwd, session, args, env);
    } catch (error) {
      await session.permissionProfile?.close();
      throw error;
    }
    try {
      if (!fresh && !this.availability.capabilities.resume) {
        throw new AgentError('PROVIDER_RESUME_UNAVAILABLE', 'Native CLI does not support session restoration');
      }
      const meta = fresh ? grokSessionMeta(this.provider === 'grok' ? settings : undefined) : undefined;
      const silentResume = !fresh && writer && this.provider === 'antigravity';
      if (silentResume && !session.supportsSilentResume) {
        throw new AgentError('PROVIDER_RESUME_UNAVAILABLE', '当前 Antigravity CLI 未提供免回放恢复，请升级主机上的 Antigravity 后再发送。');
      }
      session.historyReader = !fresh && this.provider === 'antigravity' && !silentResume;
      const result = await session.connection.call(
        fresh ? 'session/new' : silentResume ? 'session/resume' : 'session/load',
        { cwd, mcpServers: [], ...(!fresh ? { sessionId: this.native(id) } : {}), ...(meta ? { _meta: meta } : {}) },
        60000,
      );
      if (!isRecord(result)) throw new AgentError('ACP_SESSION_INVALID', 'Invalid session response');
      if (fresh) {
        if (typeof result.sessionId !== 'string') throw new AgentError('ACP_SESSION_INVALID', 'Native session ID missing');
        session.id = encodeProviderThread(this.provider, result.sessionId);
      } else if (typeof result.sessionId === 'string' && result.sessionId !== this.native(id)) {
        throw new AgentError('PROVIDER_RESUME_MISMATCH', 'Native CLI restored a different session');
      }
      if (
        this.provider === 'devin' &&
        Array.isArray(result.configOptions) &&
        result.configOptions.some(o => isRecord(o) && (o.category === 'model' || o.id === 'model') && Array.isArray(o.options) && o.options.length === 0)
      ) {
        throw new AgentError('DEVIN_MODELS_UNAVAILABLE', 'Devin returned no available models; check native login and account access');
      }
      this.rememberOptions(session, result);
      session.loading = false;
      this.sessions.set(session.id, session);
      return session;
    } catch (error) {
      session.lost = true;
      session.connection.close();
      if (this.provider === 'antigravity' || this.provider === 'devin' || (error instanceof AgentError && /\(-32000\)/.test(error.message))) {
        this.markFailure(error);
      }
      throw (this.provider === 'antigravity' ? antigravityAccessError(error) : undefined) ?? error;
    }
  }

  async createThread(project: ProjectRecord, _profile?: PermissionProfile, name?: string, settings?: GrokSettings | AntigravitySettings): Promise<ThreadStartResult> {
    const launchPolicy = antigravityLaunchPolicy(this.provider === 'antigravity' ? parseAntigravitySettings(settings) : undefined);
    await this.checkAntigravityLaunchPolicy(launchPolicy);
    const grok = this.provider === 'grok' ? parseGrokSettings(settings) : undefined;
    const session = await this.open('', project.root, true, grok, false, launchPolicy);
    if (this.provider === 'antigravity' && name && this.availability.capabilities.rename) {
      // The native session already exists. Keep the panel name if its annotation cannot be created.
      await this.deps.writeAntigravityTitle(this.native(session.id), name, '').catch(() => {
        process.stderr.write('warning: could not persist the new Antigravity session title on the host\n');
      });
    }
    this.catalog.set(session.id, {
      nativeThreadId: session.id,
      cwd: project.root,
      title: name ?? this.provider,
      titleSource: name ? 'name' : 'preview',
      executionState: 'idle',
      historyMode: 'legacy',
    });
    return {
      nativeThreadId: session.id,
      historyMode: 'legacy',
      policyVerified: true,
      rawSummary: {
        provider: this.provider,
        ...this.grokState(session),
        ...(session.configOptions.length ? { configOptions: session.configOptions } : {}),
        ...this.nativeOptionsPayload(session),
        ...(this.provider === 'cursor' ? { cursorOptions: session.cursorOptions } : {}),
      },
    };
  }

  private hasActivePostTurnWork(session?: Session): boolean {
    if (!session || session.lost || session.historyReader || this.provider !== 'antigravity' || !session.lastTurnId) return false;
    if (session.inFlightTools.size > 0) return true;
    if ([...this.pending.values()].some(p => p.session === session)) return true;
    const managed = this.callbacks.findManagedThread(session.id);
    const pendingBg = managed?.backgroundCommands ? new Set(managed.backgroundCommands.map(b => b.itemId)) : undefined;
    return session.items.some(
      e =>
        e.nativeTurnId === session.lastTurnId &&
        e.item?.status === 'inProgress' &&
        e.item?.isDaemon !== true &&
        (!session.completed.has(e.nativeItemId) || (pendingBg ? pendingBg.has(e.nativeItemId) : true)),
    );
  }

  async readThread(id: string, metadataOnly = false): Promise<ThreadHistorySnapshot> {
    this.native(id);
    const managed = this.callbacks.findManagedThread(id);
    const row = this.catalog.get(id);
    const cwd = row?.cwd ?? managed?.sessionCwd ?? this.callbacks.findProject(managed?.projectId ?? '')?.root;
    if (!cwd) throw new AgentError('PROVIDER_SESSION_MISSING', 'Native session is not in the known catalog');
    let session = this.sessions.get(id);
    if (!metadataOnly && (!session || session.lost)) session = await this.open(id, cwd);
    // ACP replays chunks without durable turn/item IDs. Our `history:<index>`
    // IDs differ from live turn UUIDs after each load, even if nothing changed.
    return {
      nativeThreadId: id,
      cwd,
      historyMode: 'legacy',
      itemIdStability: 'snapshot',
      executionState: session?.turnId || this.hasActivePostTurnWork(session) ? 'running' : session && !session.lost ? 'idle' : 'unknown',
      updatedAt: null,
      items: metadataOnly ? [] : session?.items ?? [],
    };
  }

  async resumeThread(id: string, project: ProjectRecord, sessionCwd?: string, _profile?: PermissionProfile): Promise<ThreadResumeResult> {
    const writer = this.provider === 'antigravity' && this.callbacks.findManagedThread(id)?.historySyncInitialized === true;
    const session = await this.open(id, sessionCwd ?? project.root, false, undefined, writer);
    return {
      nativeThreadId: id,
      policyVerified: true,
      rawSummary: {
        provider: this.provider,
        ...this.grokState(session),
        configOptions: session.configOptions,
        ...this.nativeOptionsPayload(session),
        ...(this.provider === 'cursor' ? { cursorOptions: session.cursorOptions } : {}),
      },
      history: await this.readThread(id),
    };
  }

  private clearPostTurnFlush(session: Session): void {
    if (session.postTurnFlushTimer) {
      clearTimeout(session.postTurnFlushTimer);
      delete session.postTurnFlushTimer;
    }
  }

  async unsubscribeThread(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    if (session.turnId && !session.lost) {
      throw new AgentError('PROVIDER_TURN_ACTIVE', 'Cancel or finish the turn before releasing its writer');
    }
    this.clearPostTurnFlush(session);
    if (!session.lost && !session.turnId && session.lastTurnId) {
      await this.flush(session, session.lastTurnId).catch(() => undefined);
    }
    if (this.provider === 'cursor' && !session.turnId && session.connection.pid) {
      await retainReleasedCursorWorkers(this.owned, session.connection.pid);
    }
    if (!session.lost && session.supportsClose && session.id) {
      await session.connection.call('session/close', { sessionId: this.native(id) }, 2000).catch(() => undefined);
    }
    session.lost = true;
    this.resolvePending(session);
    await session.connection.closeAndWait();
    if (this.sessions.get(id) === session) this.sessions.delete(id);
  }

  private resolvePending(session: Session): void {
    for (const [id, p] of this.pending) {
      if (p.session === session) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.resolve(
          p.kind === 'grokForm'
            ? { outcome: 'cancel' }
            : p.kind === 'grokPlan' || p.kind === 'grokQuestion'
              ? { outcome: 'cancelled' }
              : { outcome: { outcome: 'cancelled' } },
        );
        void this.callbacks.onApprovalResolved(id, this.appServerEpoch).catch(() => undefined);
      }
    }
  }

  private async checkAntigravityLaunchPolicy(launchPolicy: AntigravityLaunchPolicy) {
    if (launchPolicy === 'proceed-in-sandbox') {
      const nativeAuto = this.availability.antigravityDraftOptions?.some(o => o.id === 'mode' && o.values.some(v => v.value === 'auto'));
      if (!nativeAuto && !await this.deps.linuxSandboxAvailable()) {
        throw new AgentError('ANTIGRAVITY_SANDBOX_UNAVAILABLE', 'Antigravity terminal sandbox unavailable');
      }
    } else if (launchPolicy !== 'inherit') await this.assertAntigravitySandboxCanBeDisabled();
  }

  private async assertAntigravitySandboxCanBeDisabled(): Promise<void> {
    await this.start();
    if (process.platform !== 'linux' || !supportsAntigravitySandboxFlag(this.executable?.version)) {
      throw new AgentError('ANTIGRAVITY_SANDBOX_UNAVAILABLE', '关闭终端沙盒需要 Linux 主机和 Antigravity CLI 1.5.18 或更新版本');
    }
    const root = join(homedir(), '.gemini', 'antigravity-cli');
    // agy acp --sandbox=false still honors an explicitly enabled native sandbox.
    for (const file of [join(root, 'settings.json'), join(root, 'cli', 'settings.json'), '/etc/antigravity/admin_settings.json']) {
      let config: unknown;
      try {
        config = JSON.parse(await this.deps.readAntigravitySandboxSettings(file));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw new AgentError('ANTIGRAVITY_SANDBOX_UNVERIFIED', '无法确认主机的 Antigravity 终端沙盒配置，任务尚未发送');
      }
      if (!isRecord(config) || config.enableTerminalSandbox === true) {
        throw new AgentError('ANTIGRAVITY_SANDBOX_REQUIRED', '主机原生配置要求启用终端沙盒，当前会话无法关闭');
      }
    }
  }

  /** Only options the native session actually returned are written. Missing ids are left alone. */
  private async applyConfig(session: Session, settings: GrokSettings): Promise<void> {
    const apply = async (configId: string, value?: string) => {
      if (!value) return;
      const option = session.configOptions.find(item => item.id === configId);
      if (!option || !option.values.includes(value)) {
        throw new AgentError('GROK_OPTION_UNAVAILABLE', 'Native session does not support the selected option; reload settings');
      }
      const result = await session.connection.call('session/set_config_option', { sessionId: this.native(session.id), configId, value });
      this.rememberOptions(session, result);
      if (!isRecord(result) || parseConfigOptions(result.configOptions).find(o => o.id === configId)?.current !== value) {
        throw new AgentError('GROK_CONFIG_UNCONFIRMED', 'Grok 未确认配置生效，任务未发送');
      }
    };
    await apply('model', settings.model);
    await apply('reasoning_effort', settings.effort);
    if (settings.contextWindow) {
      const model = settings.model ?? session.configOptions.find(o => o.id === 'model')?.current;
      if (!model || !this.availability.models?.find(m => m.id === model)?.contextWindows?.includes(settings.contextWindow)) {
        throw new AgentError('GROK_OPTION_UNAVAILABLE', 'Native model does not support the selected context window');
      }
      await session.connection.call('session/set_model', {
        sessionId: this.native(session.id),
        modelId: model,
        _meta: { contextWindow: settings.contextWindow },
      });
    }
    if (settings.mode) {
      if (!session.grokModeSupported) {
        throw new AgentError('GROK_MODE_UNAVAILABLE', '当前 Grok 未提供可验证的模式切换；任务未发送，请更新原生运行时');
      }
      const result = await session.connection.call('session/set_mode', { sessionId: this.native(session.id), modeId: settings.mode });
      if (!isRecord(result)) throw new AgentError('GROK_CONFIG_UNCONFIRMED', 'Grok 未确认任务模式，任务未发送');
      // Grok acknowledges SessionMode after applying it; its mode notification may
      // arrive later, and repeating the current mode emits no notification.
      session.grokMode = settings.mode;
    }
    for (const [id, value] of [
      ['model', settings.model],
      ['reasoning_effort', settings.effort],
    ]) {
      if (value && session.configOptions.find(o => o.id === id)?.current !== value) {
        throw new AgentError('GROK_CONFIG_UNCONFIRMED', 'Grok 配置相互影响，请重新选择后发送');
      }
    }
  }

  private grokState(session: Session) {
    return this.provider === 'grok'
      ? {
          grokState: {
            ...(session.grokMode ? { mode: session.grokMode } : {}),
            ...(session.permissionRequested ? { permissionRequested: session.permissionRequested, permissionStatus: 'requested' } : {}),
          },
        }
      : {};
  }

  private async applyGrokPermission(session: Session, mode: GrokSettings['permissionMode']): Promise<void> {
    if (!mode) return;
    if (!this.availability.grokControls?.permissionSync) {
      if (mode !== 'always') {
        throw new AgentError('GROK_PERMISSION_UNAVAILABLE', '当前 Grok 未验证恢复后的权限同步；任务未发送，请更新原生运行时或沿用原生设置');
      }
      return;
    }
    // --no-leader and one session per owned process keep this native process-wide notification scoped.
    // Native policy may clamp the request; there is no effective-permission acknowledgement.
    session.connection.notify('_x.ai/yolo_mode_changed', {
      yolo_mode: mode === 'always',
      auto_mode: mode === 'auto',
      permission_mode: mode === 'always' ? 'always-approve' : mode === 'auto' ? 'auto' : 'ask',
    });
    await session.connection.call('_x.ai/session/info', { sessionId: this.native(session.id) }, 10000);
    session.permissionMode = mode;
    session.permissionRequested = mode;
  }

  private async applyCursorConfig(session: Session, settings: CursorSettings): Promise<void> {
    const entries = Object.entries(settings.options ?? {}).sort(([a], [b]) => Number(b === 'model') - Number(a === 'model'));
    for (const [configId, value] of entries) {
      const option = session.cursorOptions.find(o => o.id === configId);
      const hostModel = option && configId === 'model' && this.availability.cursorModels?.some(model => model.value === value);
      if (!hostModel && !option?.values.some(o => o.value === value)) {
        throw new AgentError('CURSOR_OPTION_UNAVAILABLE', 'Cursor 原生选项已变化，请重新读取会话配置');
      }
      const result = await session.connection.call('session/set_config_option', { sessionId: this.native(session.id), configId, value });
      this.rememberOptions(session, result);
      if (session.cursorOptions.find(o => o.id === configId)?.current !== value) {
        throw new AgentError('CURSOR_CONFIG_UNCONFIRMED', 'Cursor 未确认配置生效，任务未发送');
      }
    }
    if (entries.some(([id, value]) => session.cursorOptions.find(o => o.id === id)?.current !== value)) {
      throw new AgentError('CURSOR_CONFIG_UNCONFIRMED', 'Cursor 原生参数互相影响，请重新选择后发送');
    }
  }

  private async applyNativeConfig(session: Session, settings: CursorSettings): Promise<void> {
    const rank = (id: string) =>
      session.nativeOptions?.find(o => o.id === id)?.category === 'model' || id === 'model' ? 0 : id === 'mode' ? 2 : 1;
    const entries = Object.entries(settings.options ?? {}).sort(([a], [b]) => rank(a) - rank(b));
    for (const [configId, value] of entries) {
      const option = session.nativeOptions?.find(o => o.id === configId);
      const hostModel = option && this.provider === 'antigravity' && configId === 'model' && this.availability.antigravityModels?.some(model => model.value === value);
      if (!hostModel && !option?.values.some(o => o.value === value)) {
        throw new AgentError('ACP_OPTION_UNAVAILABLE', 'Native session options changed; reload settings');
      }
      const result = await session.connection.call('session/set_config_option', { sessionId: this.native(session.id), configId, value });
      this.rememberOptions(session, result);
      const parsedOptions = isRecord(result)
        ? this.provider === 'antigravity'
          ? parseAntigravityOptions(result.configOptions)
          : parseCursorOptions(result.configOptions)
        : [];
      if (!isRecord(result) || parsedOptions.find(o => o.id === configId)?.current !== value) {
        throw new AgentError('ACP_CONFIG_UNCONFIRMED', 'Native option was not confirmed; task was not sent');
      }
    }
    if (entries.some(([id, value]) => session.nativeOptions?.find(o => o.id === id)?.current !== value)) {
      throw new AgentError('ACP_CONFIG_UNCONFIRMED', 'Native options changed each other; task was not sent');
    }
  }

  private publishOutputDelta(session: Session, turnId: string, id: string, output: string): void {
    const previous = session.published.get(id) ?? '';
    const replace = previous.length > 0 && !output.startsWith(previous);
    const delta = replace ? output : output.slice(previous.length);
    const clipped = clipUtf8(delta);
    if (clipped.text) {
      this.callbacks.onVolatile(
        {
          type: 'command_output.delta',
          nativeThreadId: session.id,
          nativeTurnId: turnId,
          nativeItemId: id,
          payload: { delta: clipped.text, ...(replace ? { replace: true } : {}), ...(clipped.truncated ? { truncated: true } : {}) },
        },
        this.appServerEpoch,
      );
    }
    session.published.set(id, output);
  }

  private async settleBackgroundCommand(session: Session, turnId: string, id: string, item: Record<string, unknown>): Promise<void> {
    if (session.settledBackgroundIds?.has(id)) return;
    const entry = session.items.find(i => i.nativeItemId === id);
    const managed = this.callbacks.findManagedThread(session.id);
    if (!managed?.logicalSessionId || !managed.executionSegmentId) {
      if (entry) entry.item = { ...item, status: 'inProgress', id };
      return;
    }
    const nativeId = this.native(session.id);
    const cmd = {
      itemId: id,
      turnId,
      logicalSessionId: managed.logicalSessionId,
      executionSegmentId: managed.executionSegmentId,
      contentEpoch: managed.contentEpoch,
    };
    const backoff = [0, 60, 120, 250, 500];
    let receipt: Awaited<ReturnType<typeof readBackgroundResults>> extends Map<string, infer R> ? R | undefined : undefined;
    for (let attempt = 0; attempt < backoff.length; attempt++) {
      if (attempt > 0) {
        if (session.lost || session.settledBackgroundIds?.has(id)) break;
        await delay(backoff[attempt]!);
      }
      const results = await this.deps.readBackgroundResults(nativeId, [cmd]);
      receipt = results.get(id);
      if (receipt) break;
    }
    if (receipt) {
      if (session.settledBackgroundIds?.has(id)) return;
      (session.settledBackgroundIds ??= new Set()).add(id);
      const resolved = { ...item, ...receipt, id };
      if (entry) entry.item = resolved;
      await this.callbacks.onEvent(
        {
          type: 'item.completed',
          nativeThreadId: session.id,
          nativeTurnId: turnId,
          nativeItemId: id,
          payload: { backgroundResultReceipt: true, item: resolved },
        },
        this.appServerEpoch,
      );
      session.completed.add(id);
      return;
    }
    if (entry && !session.settledBackgroundIds?.has(id)) entry.item = { ...item, status: 'inProgress', id };
  }

  private async publishTool(session: Session, turnId: string, id: string, item: Record<string, unknown>, wasPendingBackground = false): Promise<void> {
    const terminal = item.status === 'completed' || item.status === 'failed' || item.status === 'declined';
    const output = String(item.aggregatedOutput ?? '');
    if (wasPendingBackground && terminal && this.provider === 'antigravity') {
      if (output && output !== session.published.get(id)) {
        this.publishOutputDelta(session, turnId, id, output);
      }
      await this.settleBackgroundCommand(session, turnId, id, item);
      return;
    }
    if (session.completed.has(id)) return;
    if (!session.published.has(id)) {
      await this.callbacks.onEvent(
        { type: 'item.started', nativeThreadId: session.id, nativeTurnId: turnId, nativeItemId: id, payload: { item } },
        this.appServerEpoch,
      );
      session.published.set(id, '');
    }
    if (output && output !== session.published.get(id)) {
      this.publishOutputDelta(session, turnId, id, output);
    }
    if (terminal) {
      await this.callbacks.onEvent(
        { type: 'item.completed', nativeThreadId: session.id, nativeTurnId: turnId, nativeItemId: id, payload: { item } },
        this.appServerEpoch,
      );
      session.completed.add(id);
    }
  }

  private resolveTurnUsage(
    session: Session,
    result: Record<string, unknown>,
    previousGenIdx?: number,
  ): { usage: { total: TokenCounts; last: TokenCounts; modelContextWindow?: number } } | undefined {
    let usage: { usage: { total: TokenCounts; last: TokenCounts; modelContextWindow?: number } } | undefined = acpUsage(result);
    if (usage && this.provider === 'cursor') {
      const meta = isRecord(result._meta) ? result._meta : {};
      const raw = isRecord(result.usage) ? result.usage : isRecord(meta.usage) ? meta.usage : {};
      if (!isRecord(raw.total)) {
        const total = { ...usage.usage.last };
        for (const key of Object.keys(total) as Array<keyof typeof total>) total[key] += session.usageTotals?.[key] ?? 0;
        usage = Object.values(total).every(Number.isSafeInteger) ? { usage: { total, last: usage.usage.last } } : undefined;
      }
      if (usage) session.usageTotals = usage.usage.total;
      return usage;
    }

    if (this.provider !== 'antigravity') return usage;

    if (usage) {
      const meta = isRecord(result._meta) ? result._meta : {};
      const raw = isRecord(result.usage) ? result.usage : isRecord(meta.usage) ? meta.usage : {};
      if (!isRecord(raw.total)) {
        const total = { ...usage.usage.last };
        for (const key of Object.keys(total) as Array<keyof typeof total>) total[key] += session.usageTotals?.[key] ?? 0;
        usage = Object.values(total).every(Number.isSafeInteger) ? { usage: { total, last: usage.usage.last } } : undefined;
      }
    }

    if (!usage && session.pendingUsageUpdate) {
      const last = session.pendingUsageUpdate;
      const total = { ...last };
      for (const key of Object.keys(total) as Array<keyof typeof total>) {
        total[key] += session.usageTotals?.[key] ?? 0;
      }
      usage = { usage: { total, last } };
    }

    if (!usage) {
      const persisted = this.deps.readAntigravityUsage(this.native(session.id), previousGenIdx, session.antigravityUsageCache);
      if (persisted) {
        session.antigravityUsageCache = persisted.cache;
        usage = { usage: persisted.usage };
      }
    }

    if (!usage && session.contextWindowUsed !== undefined && session.contextWindowUsed > 0) {
      const prev = session.usageTotals;
      const prevTotal = prev?.totalTokens ?? 0;
      const delta = session.contextWindowUsed > prevTotal ? session.contextWindowUsed - prevTotal : prevTotal === 0 ? session.contextWindowUsed : 0;
      if (delta > 0) {
        // contextWindowUsed carries no input/output/cache breakdown; leave inputTokens at 0 so the UI never displays a fake 0% cache hit rate.
        const total: TokenCounts = {
          inputTokens: prev?.inputTokens ?? 0,
          outputTokens: prev?.outputTokens ?? 0,
          cachedInputTokens: prev?.cachedInputTokens ?? 0,
          reasoningOutputTokens: prev?.reasoningOutputTokens ?? 0,
          totalTokens: prevTotal + delta,
        };
        const last: TokenCounts = {
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: delta,
        };
        usage = { usage: { total, last } };
      }
    }

    if (usage) {
      session.usageTotals = usage.usage.total;
      const contextWindow = session.contextWindowSize ?? usage.usage.modelContextWindow;
      if (contextWindow) {
        usage = { usage: { ...usage.usage, modelContextWindow: contextWindow } };
      }
      this.hasObservedTurnUsage = true;
      this.availability.capabilities.usage = true;
    }
    return usage;
  }

  async startTurn(
    thread: ManagedThread,
    project: ProjectRecord,
    prompt: string,
    _messageId?: string,
    settings?: CodexSettings | GrokSettings | CursorSettings | AntigravitySettings,
    images?: string[],
    extras?: TurnExtras,
  ) {
    const grok = this.provider === 'grok' ? parseGrokSettings(settings) : undefined;
    const antigravitySettings = this.provider === 'antigravity' ? parseAntigravitySettings(settings) : undefined;
    const nativeSettings =
      settings === undefined
        ? undefined
        : this.provider === 'devin'
          ? parseDevinSettings(settings)
          : antigravitySettings;
    const cursor = this.provider === 'cursor' && settings !== undefined ? parseCursorSettings(settings) : undefined;
    const hasFileExtras = Boolean(extras?.attachments?.length || extras?.referenceFiles?.length);
    const blocked = Boolean(
      (hasFileExtras && this.provider !== 'antigravity') ||
        extras?.pluginSkills?.length ||
        extras?.outputSchema ||
        (extras?.goal && this.provider !== 'grok'),
    );
    const settingsRejected =
      this.provider === 'grok'
        ? Boolean(settings) && !grok
        : this.provider === 'cursor'
          ? settings !== undefined && !cursor
          : this.provider === 'antigravity' || this.provider === 'devin'
            ? settings !== undefined && !nativeSettings
            : Boolean(settings && Object.keys(settings).length);
    if (blocked || settingsRejected) {
      throw new AgentError('PROVIDER_INPUT_UNAVAILABLE', 'This provider currently accepts plain text with native settings only');
    }
    const imageBlocks = acpImageBlocks(images);
    // --always-approve is fixed at process start. Other verified modes stay in-process.
    // An unset choice is not explicit ask mode and must not send that notification.
    const desired = grok?.permissionMode;
    const known = this.sessions.get(thread.nativeThreadId);
    if (this.provider === 'grok' && known && !known.lost && (known.permissionMode === 'always') !== (desired === 'always')) {
      await this.unsubscribeThread(known.id);
    }
    const launchPolicy = antigravityLaunchPolicy(antigravitySettings);
    await this.checkAntigravityLaunchPolicy(launchPolicy);
    await this.deps.unoccupied(this.provider, this.owned);
    const session = await this.open(thread.nativeThreadId, thread.sessionCwd ?? project.root, false, grok, this.provider === 'antigravity', launchPolicy);
    if (extras?.goal && this.provider === 'grok') {
      if (!this.availability.commands?.some(c => c.name === 'goal')) throw new AgentError('GROK_OPTION_UNAVAILABLE', 'Native goal command is unavailable');
      prompt = '/goal ' + extras.goal.trim() + '\n' + prompt;
    }
    if (imageBlocks.length && !session.imageInput) {
      throw new AgentError('AGENT_IMAGE_UNSUPPORTED', '当前智能体未提供可用的图片输入能力；图片未发送，请检查原生版本和模型');
    }
    if (session.turnId && !session.lost) throw new AgentError('PROVIDER_TURN_ACTIVE', 'Native turn is already running');
    const attachmentBlocks =
      this.provider === 'antigravity' ? await buildAntigravityAttachmentBlocks(extras, session.fileInput) : { blocks: [] };
    if (this.provider === 'grok' && grok?.xSearch !== undefined && !['x_keyword_search', 'x_semantic_search'].every(k => this.availability.grokTools?.includes(k))) {
      throw new AgentError('GROK_OPTION_UNAVAILABLE', 'Native X search filters are unavailable');
    }
    if (this.provider === 'grok' && grok) {
      await this.applyConfig(session, grok);
      await this.applyGrokPermission(session, grok.permissionMode);
    }
    if (this.provider === 'cursor') {
      if (session.turnId && !session.lost) throw new AgentError('PROVIDER_TURN_ACTIVE', 'Native turn is already running');
      if (cursor) await this.applyCursorConfig(session, cursor);
      session.permissionMode = cursor?.permissionMode ?? 'default';
    }
    if (launchPolicy !== 'inherit') {
      const options = { ...antigravitySettings?.options };
      const requestedMode = options.mode;
      const modeOpt = session.nativeOptions?.find(o => o.id === 'mode');
      const currentMode = modeOpt?.current;
      const canDefault = Boolean(modeOpt?.values.some(v => v.value === 'default'));
      if (requestedMode === 'auto') {
        if (canDefault) options.mode = 'default';
        else delete options.mode;
      } else if (requestedMode === undefined) {
        const needsDefault =
          currentMode === 'auto' ||
          (currentMode === undefined && launchPolicy === 'off' && antigravitySettings?.autoApproveUnsandboxed === true);
        if (needsDefault && canDefault) options.mode = 'default';
      }
      if (Object.keys(options).length > 0) {
        await this.applyNativeConfig(session, { options });
      }
    } else if (nativeSettings) {
      await this.applyNativeConfig(session, nativeSettings);
    }

    // Flush any post-turn buffered output before advancing to the next turn.
    this.clearPostTurnFlush(session);
    if (session.lastTurnId) {
      await this.flush(session, session.lastTurnId);
      delete session.lastTurnId;
    }
    this.resolvePending(session);

    if (this.provider === 'antigravity') {
      session.childCalls = new Set();
      session.daemonCalls = new Set();
      session.settledBackgroundIds = new Set();
      session.waitingBackground = false;
      delete session.backgroundSteerTurn;
      session.inFlightTools.clear();
      delete session.pendingUsageUpdate;
      session.nativeWakeupCount = 0;
    }
    session.autoModeSelected = this.provider === 'antigravity' && launchPolicy === 'inherit' && nativeSettings?.options?.mode === 'auto';
    session.autoApproveUnsandboxed = launchPolicy === 'off' && antigravitySettings?.autoApproveUnsandboxed === true;
    const startedAt = Date.now();
    const turnId = randomUUID();
    session.turnId = turnId;
    session.cancelled = false;
    session.approvalTimedOut = false;
    const itemId = `${turnId}:user`;
    const item = { id: itemId, type: 'userMessage', content: [{ type: 'text', text: prompt }, ...(images ?? []).map(url => ({ type: 'image', url }))] };
    session.items.push({ nativeTurnId: turnId, nativeItemId: itemId, item });
    this.accountItem(session, session.items.at(-1)!);
    await this.callbacks.onEvent({ type: 'item.completed', nativeThreadId: session.id, nativeTurnId: turnId, nativeItemId: itemId, payload: { item } }, this.appServerEpoch);
    session.completed.add(itemId);
    const wirePrompt = attachmentBlocks.stagedPathsNote ? prompt + attachmentBlocks.stagedPathsNote : prompt;
    const previousStep = this.provider === 'antigravity' ? this.deps.antigravityLastStep(this.native(session.id)) : undefined;
    const previousGenIdx = this.provider === 'antigravity' ? this.deps.antigravityLastGenMetadata(this.native(session.id)) : undefined;
    setImmediate(() => {
      const first = session.connection.call(
        'session/prompt',
        {
          sessionId: this.native(session.id),
          prompt: [{ type: 'text', text: wirePrompt }, ...imageBlocks, ...attachmentBlocks.blocks],
          ...(this.provider === 'grok' && grok?.xSearch !== undefined ? { _meta: { toolOverrides: { xSearch: grok?.xSearch ? { dateBound: grok.xSearch } : null } } } : {}),
        },
        24 * 3600000,
      );
      if (session.antigravitySteer) session.antigravityTurn = new AntigravityPromptTurn(first);
      void (session.antigravityTurn?.result ?? first)
        .then(async result => {
          if (session.lost || session.turnId !== turnId) return;
          if (this.provider === 'antigravity' && isRecord(result) && result.stopReason === 'end_turn' && !session.approvalTimedOut && !session.cancelled) {
            const baselineWakeupCount = session.nativeWakeupCount;
            result = await this.finishAntigravityWork(session, thread, turnId, result, previousStep, baselineWakeupCount);
            if (session.lost || session.turnId !== turnId) return;
          }
          if (!isRecord(result) || typeof result.stopReason !== 'string') {
            throw new AgentError('ACP_RESULT_INVALID', 'Missing native completion evidence');
          }
          const usage =
            this.provider === 'grok' && this.executable
              ? await this.deps.readGrokUsage(this.executable, this.native(session.id), startedAt)
              : this.resolveTurnUsage(session, result, previousGenIdx);
          if (session.lost || session.turnId !== turnId) return;
          if (usage && this.provider === 'devin') this.availability.capabilities.usage = true;
          if (usage) {
            await this.callbacks.onEvent({ type: 'thread.usage', nativeThreadId: session.id, nativeTurnId: turnId, payload: usage }, this.appServerEpoch);
          }
          const pendingCommandIds = session.items
            .filter(entry => entry.nativeTurnId === turnId && entry.item?.type === 'commandExecution' && entry.item.status === 'inProgress' && !session.completed.has(entry.nativeItemId))
            .map(entry => entry.nativeItemId);
          await this.flush(session, turnId);
          delete session.turnId;
          if (this.provider === 'antigravity' && result.stopReason === 'end_turn' && !session.approvalTimedOut) session.lastTurnId = turnId;
          else delete session.lastTurnId;
          this.resolvePending(session);
          if (this.provider === 'antigravity' && Date.now() - this.lastQuotaAttemptAt >= 60_000) {
            this.antigravityQuotaReader.retry();
            void this.refreshAntigravityQuota();
          }
          await this.callbacks.onEvent(
            {
              type: 'turn.completed',
              nativeThreadId: session.id,
              nativeTurnId: turnId,
              payload: {
                turn: {
                  id: turnId,
                  status: session.approvalTimedOut
                    ? 'interrupted'
                    : result.stopReason === 'end_turn'
                      ? 'completed'
                      : result.stopReason === 'cancelled'
                        ? 'interrupted'
                        : 'failed',
                  ...(session.approvalTimedOut
                    ? {
                        error: {
                          code: 'APPROVAL_EXPIRED',
                          message: '审批等待超时，本轮未确认完成。请检查实际结果后再继续，系统不会自动重发任务。',
                        },
                      }
                    : {}),
                },
                stopReason: result.stopReason,
                ...(pendingCommandIds.length ? { pendingCommandIds } : {}),
                ...this.grokState(session),
                ...(session.configOptions.length ? { configOptions: session.configOptions } : {}),
                ...this.nativeOptionsPayload(session),
                ...(this.provider === 'cursor' ? { cursorOptions: session.cursorOptions } : {}),
              },
            },
            this.appServerEpoch,
          );
        })
        .catch(async error => {
          if (session.lost || session.turnId !== turnId) return;
          const accessError =
            error instanceof AgentError && error.code === 'ANTIGRAVITY_CHILD_INCOMPLETE'
              ? error
              : this.provider === 'antigravity' && error instanceof AgentError && error.code === 'ACP_REMOTE_ERROR'
                ? antigravityAccessError(error)
                : undefined;
          if (accessError) {
            // A native eligibility rejection is a failed turn, not a lost writer.
            await this.flush(session, turnId);
            delete session.turnId;
            delete session.lastTurnId;
            this.resolvePending(session);
            await this.callbacks.onEvent(
              {
                type: 'turn.completed',
                nativeThreadId: session.id,
                nativeTurnId: turnId,
                payload: { message: accessError.message, turn: { id: turnId, status: 'failed', error: { code: accessError.code, message: accessError.message } } },
              },
              this.appServerEpoch,
            );
            return;
          }
          session.lost = true;
          this.clearPostTurnFlush(session);
          this.resolvePending(session);
          session.connection.close();
          await this.callbacks.onThreadExit?.(session.id, this.appServerEpoch, 'Native result unknown; request was not replayed');
        });
    });
    return { nativeTurnId: turnId, status: 'inProgress' };
  }

  private async finishAntigravityWork(
    session: Session,
    thread: ManagedThread,
    turnId: string,
    result: unknown,
    previousStep: number | undefined,
    initialWakeupCount: number,
  ): Promise<unknown> {
    const parent = this.native(session.id);
    const timing = {
      pollMs: this.deps.backgroundWaitTiming?.pollMs ?? 250,
      logPollMs: this.deps.backgroundWaitTiming?.logPollMs ?? 1000,
      wakeupGraceMs: this.deps.backgroundWaitTiming?.wakeupGraceMs ?? 20000,
      quietMs: this.deps.backgroundWaitTiming?.quietMs ?? 2000,
      handoffGraceMs: this.deps.backgroundWaitTiming?.handoffGraceMs ?? 45000,
    };
    const deadline = Date.now() + 24 * 3600000;
    const current = () => {
      const managed = this.callbacks.findManagedThread(session.id);
      return (
        !session.lost &&
        !session.cancelled &&
        !session.approvalTimedOut &&
        session.turnId === turnId &&
        !!managed &&
        !managed.archived &&
        managed.logicalSessionId === thread.logicalSessionId &&
        managed.executionSegmentId === thread.executionSegmentId &&
        managed.contentEpoch === thread.contentEpoch
      );
    };
    const hasSessionPending = () => [...this.pending.values()].some(p => p.session === session);
    const findPendingBackgroundEntries = () => {
      const toolPrefix = `${turnId}:tool:`;
      return session.items.filter(entry => {
        if (entry.nativeTurnId !== turnId || session.settledBackgroundIds?.has(entry.nativeItemId)) return false;
        const item = entry.item;
        if (!item || item.type !== 'commandExecution' || item.status !== 'inProgress') return false;
        if (item.nativeRunCommand !== true || item.isDaemon === true) return false;
        if (!entry.nativeItemId.startsWith(toolPrefix)) return false;
        const call = entry.nativeItemId.slice(toolPrefix.length);
        return Boolean(call) && this.deps.hasAntigravityBackgroundTask(parent, call);
      });
    };
    const registerPendingEntries = async (entries: ThreadHistoryItem[]) => {
      for (const entry of entries) {
        if (session.completed.has(entry.nativeItemId)) continue;
        await this.callbacks.onEvent(
          {
            type: 'item.completed',
            nativeThreadId: session.id,
            nativeTurnId: turnId,
            nativeItemId: entry.nativeItemId,
            payload: { item: entry.item, backgroundResultPending: true },
          },
          this.appServerEpoch,
        );
        session.completed.add(entry.nativeItemId);
      }
    };

    let wakeupBaseline = initialWakeupCount;
    while (isRecord(result) && result.stopReason === 'end_turn' && current()) {
      if (session.childCalls?.size) {
        result = await this.finishDelegatedTurn(session, thread, turnId, result, previousStep, wakeupBaseline);
        wakeupBaseline = session.nativeWakeupCount;
        if (!isRecord(result) || result.stopReason !== 'end_turn' || !current()) break;
      }

      let pendingBg = findPendingBackgroundEntries();
      if (!pendingBg.length && !hasSessionPending() && !session.inFlightTools.size) {
        // ACP can return end_turn during a native handoff, before it starts
        // another tool or registers a background command.
        const state = this.deps.readAntigravityTurnState(parent, session.daemonCalls, undefined, previousStep);
        if (!state.activeStep && !state.pendingSystemMessage && !state.pendingToolCalls) break;
      }

      await this.finishText(session, undefined, turnId);
      await registerPendingEntries(pendingBg);

      let steeredTurn: AntigravityPromptTurn | undefined;
      session.waitingBackground = true;
      try {
        // Phase 1: keep the turn open while non-daemon background commands execute,
        // and stream bounded live tail logs from Antigravity's task-<idx>.log file.
        let pollInterval = timing.pollMs;
        const lastLogReadAt = new Map<string, number>();
        const toolPrefix = `${turnId}:tool:`;
        while (current() && Date.now() < deadline) {
          if (session.backgroundSteerTurn) {
            steeredTurn = session.backgroundSteerTurn;
            delete session.backgroundSteerTurn;
            break;
          }
          pendingBg = findPendingBackgroundEntries();
          if (!pendingBg.length) break;
          await registerPendingEntries(pendingBg);

          const now = Date.now();
          for (const entry of pendingBg) {
            const lastRead = lastLogReadAt.get(entry.nativeItemId) ?? 0;
            if (now - lastRead < timing.logPollMs) continue;
            lastLogReadAt.set(entry.nativeItemId, now);
            const call = entry.nativeItemId.startsWith(toolPrefix) ? entry.nativeItemId.slice(toolPrefix.length) : '';
            if (!call) continue;
            const liveLog = this.deps.readAntigravityBackgroundLog(parent, call);
            if (liveLog && liveLog !== session.published.get(entry.nativeItemId)) {
              if (entry.item) entry.item = { ...entry.item, aggregatedOutput: liveLog };
              this.publishOutputDelta(session, turnId, entry.nativeItemId, liveLog);
            }
          }

          const managed = this.callbacks.findManagedThread(session.id);
          const logicalSessionId = managed?.logicalSessionId;
          const executionSegmentId = managed?.executionSegmentId;
          if (managed && logicalSessionId && executionSegmentId) {
            const queries = pendingBg.map(entry => ({
              itemId: entry.nativeItemId,
              turnId,
              logicalSessionId,
              executionSegmentId,
              contentEpoch: managed.contentEpoch,
            }));
            const results = await this.deps.readBackgroundResults(parent, queries);
            for (const entry of pendingBg) {
              if (!results.has(entry.nativeItemId) || !entry.item) continue;
              await this.settleBackgroundCommand(session, turnId, entry.nativeItemId, entry.item);
            }
          }
          if (!findPendingBackgroundEntries().length) break;
          await delay(pollInterval);
          pollInterval = Math.min(pollInterval * 2, Math.max(timing.pollMs, 1000));
        }

        if (steeredTurn) {
          session.waitingBackground = false;
          result = await steeredTurn.result;
          wakeupBaseline = session.nativeWakeupCount;
          continue;
        }
        if (!current()) return { stopReason: 'cancelled' };

        // Phase 2: all background commands settled; wait for Antigravity's native
        // reactive wakeup (OnTaskCompleted -> planner response / chained tools) to finish.
        const settledAt = Date.now();
        const settledStep = this.deps.antigravityLastStep(parent);
        let wakeupStarted = false;
        let lastWakeup = session.nativeWakeupCount;
        let quietSince = Date.now();
        let handoffSince: number | undefined;
        let chainedWork = false;
        while (current() && Date.now() < deadline) {
          if (session.backgroundSteerTurn) {
            steeredTurn = session.backgroundSteerTurn;
            delete session.backgroundSteerTurn;
            break;
          }
          if (session.childCalls?.size || findPendingBackgroundEntries().length) {
            chainedWork = true;
            break;
          }
          const turnState = this.deps.readAntigravityTurnState(parent, session.daemonCalls, undefined, previousStep);
          const latestStep = this.deps.antigravityLastStep(parent);
          const liveActivity =
            session.nativeWakeupCount !== lastWakeup ||
            hasSessionPending() ||
            session.inFlightTools.size > 0 ||
            turnState.activeStep;
          const handoffActivity =
            turnState.pendingSystemMessage ||
            turnState.pendingToolCalls ||
            (!wakeupStarted && settledStep !== undefined && latestStep !== undefined && latestStep > settledStep);

          if (liveActivity) {
            wakeupStarted = true;
            lastWakeup = session.nativeWakeupCount;
            quietSince = Date.now();
            handoffSince = undefined;
          } else if (handoffActivity) {
            wakeupStarted = true;
            handoffSince ??= Date.now();
            quietSince = Date.now();
            if (Date.now() - handoffSince >= timing.handoffGraceMs) break;
          } else if (!wakeupStarted) {
            if (Date.now() - settledAt >= timing.wakeupGraceMs) break;
          } else if (Date.now() - quietSince >= timing.quietMs) {
            break;
          }
          await delay(Math.min(timing.pollMs, 250));
        }

        if (steeredTurn) {
          session.waitingBackground = false;
          result = await steeredTurn.result;
          wakeupBaseline = session.nativeWakeupCount;
          continue;
        }
        await this.finishText(session, undefined, turnId);
        wakeupBaseline = session.nativeWakeupCount;
        if (chainedWork || session.childCalls?.size || findPendingBackgroundEntries().length) continue;
        break;
      } finally {
        session.waitingBackground = false;
      }
    }
    return current() || session.approvalTimedOut ? result : { stopReason: 'cancelled' };
  }

  private async finishDelegatedTurn(
    session: Session,
    thread: ManagedThread,
    turnId: string,
    result: unknown,
    previousStep: number | undefined,
    initialWakeupCount: number,
  ) {
    const parent = this.native(session.id);
    const calls = session.childCalls!;
    const handled = new Set<string>();
    let wakeupBaseline = initialWakeupCount;
    const current = () => {
      const managed = this.callbacks.findManagedThread(session.id);
      return (
        !session.lost &&
        !session.cancelled &&
        !session.approvalTimedOut &&
        session.turnId === turnId &&
        !!managed &&
        !managed.archived &&
        managed.logicalSessionId === thread.logicalSessionId &&
        managed.executionSegmentId === thread.executionSegmentId &&
        managed.contentEpoch === thread.contentEpoch
      );
    };
    const receipt = async (id: string, pending: boolean, item: Record<string, unknown>) => {
      const nativeItemId = turnId + ':subagent:' + id;
      await this.callbacks.onEvent(
        {
          type: 'item.completed',
          nativeThreadId: session.id,
          nativeTurnId: turnId,
          nativeItemId,
          payload: { [pending ? 'backgroundResultPending' : 'backgroundResultReceipt']: true, item: { id: nativeItemId, type: 'commandExecution', ...item } },
        },
        this.appServerEpoch,
      );
    };
    while (isRecord(result) && result.stopReason === 'end_turn' && calls.size && current()) {
      const waiting = new Set<string>();
      const children = new Map<string, string>();
      for (const call of [...calls]) {
        calls.delete(call);
        const launch = session.items.find(i => i.nativeItemId === turnId + ':tool:' + call);
        if (launch?.item?.status === 'failed' || launch?.item?.status === 'declined') continue;
        let child = this.deps.findAntigravityChild(parent, call);
        for (let retry = 0; !child && retry < 3 && current(); retry++) {
          await delay(500);
          child = this.deps.findAntigravityChild(parent, call);
        }
        if (!current()) return { stopReason: 'cancelled' };
        if (!child) throw new AgentError('ANTIGRAVITY_CHILD_INCOMPLETE', '无法核验原生子任务的派发记录，任务结果待确认。');
        if (previousStep !== undefined && child.stepIndex <= previousStep) continue;
        const existing = this.deps.readAntigravityChild(parent, child.id);
        if (existing?.status === 'completed' && child.acknowledged) continue;
        if (handled.has(child.id)) continue;
        handled.add(child.id);
        waiting.add(child.id);
        children.set(child.id, call);
        await this.finishText(session, undefined, turnId);
        await receipt(child.id, true, { status: 'inProgress', command: child.image ? '等待生图子任务返回结果' : '等待 Antigravity 子任务返回结果' });
      }
      if (!children.size) break;
      const deadline = Date.now() + 24 * 3600000;
      let unsuccessful = false;
      let interval = 1000;
      while (waiting.size && current()) {
        for (const id of waiting) {
          const outcome = this.deps.readAntigravityChild(parent, id);
          if (!outcome) continue;
          await receipt(id, false, { ...outcome });
          waiting.delete(id);
          if (outcome.status !== 'completed') unsuccessful = true;
        }
        if (!waiting.size) break;
        if (Date.now() >= deadline) throw new AgentError('ANTIGRAVITY_CHILD_INCOMPLETE', '等待子任务结果超时，原任务未确认完成。');
        await delay(interval);
        interval = Math.min(interval * 2, 5000);
      }
      if (!current()) return { stopReason: 'cancelled' };
      if (unsuccessful) throw new AgentError('ANTIGRAVITY_CHILD_INCOMPLETE', '子任务失败或已中断，后续步骤未自动执行。');
      // A live native parent may already have acted on the child's message
      // during our wait (either reflected in SQLite steps or streamed via ACP wakeup).
      if ([...children.values()].every(call => this.deps.findAntigravityChild(parent, call)?.acknowledged)) continue;

      const hasSessionPending = () => [...this.pending.values()].some(p => p.session === session);
      const nativeWokeParent = session.nativeWakeupCount > wakeupBaseline || hasSessionPending() || session.inFlightTools.size > 0;
      if (nativeWokeParent) {
        let lastSeenWakeup = session.nativeWakeupCount;
        let quietSince = Date.now();
        while (current() && Date.now() < deadline) {
          const turnState = this.deps.readAntigravityTurnState(parent, session.daemonCalls, undefined, previousStep);
          if (
            session.nativeWakeupCount !== lastSeenWakeup ||
            hasSessionPending() ||
            session.inFlightTools.size > 0 ||
            turnState.activeStep ||
            turnState.pendingSystemMessage ||
            turnState.pendingToolCalls
          ) {
            lastSeenWakeup = session.nativeWakeupCount;
            quietSince = Date.now();
          } else if (Date.now() - quietSince >= 250) {
            break;
          }
          await delay(100);
        }
        wakeupBaseline = session.nativeWakeupCount;
        if (calls.size) continue;
        break;
      }

      const text = '子任务已返回（' + [...children.keys()].join(', ') + '）。请读取原生子任务结果，继续原用户已经授权且尚未完成的步骤，并核验最终结果。已完成的操作无需重复。';
      const next = session.connection.call('session/prompt', { sessionId: parent, prompt: [{ type: 'text', text }] }, 24 * 3600000);
      if (session.antigravitySteer) session.antigravityTurn = new AntigravityPromptTurn(next);
      wakeupBaseline = session.nativeWakeupCount;
      result = await (session.antigravityTurn?.result ?? next);
    }
    return current() || session.approvalTimedOut ? result : { stopReason: 'cancelled' };
  }

  async readTurnOutcome(id: string, turnId: string) {
    this.native(id);
    const session = this.sessions.get(id);
    return session?.turnId === turnId && !session.lost ? { cwd: session.cwd, status: 'inProgress' } : null;
  }

  async steerTurn(thread: ManagedThread, turnId: string, prompt: string, messageId?: string, images?: string[], extras?: TurnExtras) {
    this.native(thread.nativeThreadId);
    if (!['grok', 'antigravity'].includes(this.provider) || !this.availability.capabilities.steer) {
      throw new AgentError('AGENT_CAPABILITY_UNAVAILABLE', 'Native running-turn input is unavailable; use the queue');
    }
    const session = this.sessions.get(thread.nativeThreadId);
    if (!session || session.lost || session.cancelled || session.turnId !== turnId) {
      throw new AgentError('TURN_PRECONDITION_FAILED', 'Native turn changed; additional input was not sent');
    }
    const hasFileExtras = Boolean(extras?.attachments?.length || extras?.referenceFiles?.length);
    if ((hasFileExtras && this.provider !== 'antigravity') || extras?.pluginSkills?.length || extras?.outputSchema || extras?.goal) {
      throw new AgentError('AGENT_INPUT_UNSUPPORTED', 'Native interjection does not support these inputs');
    }
    const blocks = acpImageBlocks(images);
    if (this.provider === 'antigravity') {
      if (!session.antigravitySteer || !session.antigravityTurn) {
        throw new AgentError('TURN_PRECONDITION_FAILED', 'Native turn is not accepting additional input');
      }
      if (blocks.length && !session.imageInput) throw new AgentError('AGENT_IMAGE_UNSUPPORTED', '当前会话不支持图片输入');
      const attachmentBlocks = await buildAntigravityAttachmentBlocks(extras, session.fileInput);
      const wirePrompt = attachmentBlocks.stagedPathsNote ? prompt + attachmentBlocks.stagedPathsNote : prompt;
      if (session.waitingBackground && !session.backgroundSteerTurn) {
        const next = session.connection.call(
          'session/prompt',
          {
            sessionId: this.native(session.id),
            prompt: [{ type: 'text', text: wirePrompt }, ...blocks, ...attachmentBlocks.blocks],
          },
          24 * 3600000,
        );
        const steered = new AntigravityPromptTurn(next);
        session.antigravityTurn = steered;
        session.backgroundSteerTurn = steered;
        return { nativeTurnId: turnId, status: 'accepted' };
      }
      await session.antigravityTurn.steer(() =>
        session.connection.call(
          'session/prompt',
          {
            sessionId: this.native(session.id),
            prompt: [{ type: 'text', text: wirePrompt }, ...blocks, ...attachmentBlocks.blocks],
          },
          24 * 3600000,
        ),
      );
      return { nativeTurnId: turnId, status: 'accepted' };
    }
    // Image prompt support alone does not prove image interjection support.
    if (blocks.length && !grokImageInterjection(this.executable?.version ?? '', session.imageInput)) {
      throw new AgentError('AGENT_IMAGE_UNSUPPORTED', '当前原生版本尚未验证追加图片，请将文字和图片一起加入队列');
    }
    let response: unknown;
    try {
      response = await session.connection.call(
        '_x.ai/interject',
        {
          sessionId: this.native(session.id),
          text: prompt,
          interjectionId: messageId ?? randomUUID(),
          ...(blocks.length ? { content: [{ type: 'text', text: prompt }, ...blocks] } : {}),
        },
        10000,
      );
    } catch (error) {
      // A missing handler proves no input was accepted. Transport/timeouts remain unknown.
      if (error instanceof AgentError && error.code === 'ACP_REMOTE_ERROR' && error.message.includes('(-32601)')) {
        throw new AgentError('AGENT_CAPABILITY_UNAVAILABLE', 'Native interjection rejected: method unavailable; use the queue');
      }
      throw error;
    }
    const receipt = isRecord(response) && isRecord(response.result) ? response.result : response;
    if (!isRecord(receipt) || receipt.status !== 'queued') {
      throw new AgentError('ACP_RESULT_INVALID', 'Native interjection outcome is unknown; do not resend automatically');
    }
    // "queued" means accepted into the active native turn, not another Fleet turn.
    return { nativeTurnId: turnId, status: 'queued' };
  }

  private readonly grokMemoryPreviews = new Map<string, { hash: string; expires: number }>();

  async threadAction(thread: ManagedThread, project: ProjectRecord, action: string, name?: string, expectedTitle?: string) {
    if (action !== "rename" || !name || !this.availability.capabilities.rename) throw new AgentError("AGENT_CAPABILITY_UNAVAILABLE", "当前智能体不支持此操作");
    const id = thread.nativeThreadId;
    const rows = await this.listThreads();
    const row = rows.find(item => item.nativeThreadId === id);
    if (!row || row.cwd !== (thread.sessionCwd ?? project.root) || row.executionState !== "idle" || this.hasActivePostTurnWork(this.sessions.get(id))) {
      throw new AgentError("THREAD_BUSY", "请在原会话空闲时重试");
    }
    assertUniqueTitle(rows, id, name);
    if (expectedTitle !== undefined && row.title !== expectedTitle && !(this.provider === "grok" && thread.origin === "agentfleet" && thread.title === expectedTitle && !thread.nativeTitleSynced)) {
      throw new AgentError("THREAD_NAME_CONFLICT", "宿主机标题已变化，请刷新后重试");
    }
    if (this.provider === "antigravity") {
      await this.unsubscribeThread(id);
      await this.deps.unoccupied(this.provider, this.owned);
      await this.deps.writeAntigravityTitle(this.native(id), name, row.title);
    } else {
      await this.manageGrok(thread, project, { operation: "session.rename", arguments: { title: name }, confirmed: true });
      await this.unsubscribeThread(id);
    }
    this.catalog.set(id, { ...row, title: name, titleSource: "name" });
    return { title: name };
  }

  async manageGrok(thread: ManagedThread, project: ProjectRecord, value: unknown): Promise<GrokOperationResult> {
    if (this.provider !== 'grok') throw new AgentError('AGENT_CAPABILITY_UNAVAILABLE', 'Grok native operations require Grok');
    const request = parseGrokOperation(value);
    const spec = grokOperations[request.operation];
    await this.deps.unoccupied(this.provider, this.owned);
    const session = await this.open(thread.nativeThreadId, thread.sessionCwd ?? project.root);
    if (session.lost || session.cwd !== (thread.sessionCwd ?? project.root)) throw new AgentError('GROK_TARGET_CHANGED', 'Native session changed');
    if (session.turnId && spec.write && !grokLiveOperation(request.operation)) {
      throw new AgentError('THREAD_BUSY', 'Wait for the native turn before changing state');
    }
    return executeGrokManagement(
      { ...session, nativeId: this.native(session.id) },
      project,
      value,
      this.grokMemoryPreviews,
    );
  }

  async interruptTurn(id: string, turnId: string) {
    const session = this.sessions.get(id);
    if (!session || session.lost || session.turnId !== turnId) {
      throw new AgentError('PROVIDER_TURN_CHANGED', 'Native turn is no longer current');
    }
    session.cancelled = true;
    session.connection.notify('session/cancel', { sessionId: this.native(id) });
    this.resolvePending(session);
    return { requested: true };
  }

  private accountItem(session: Session, entry: ThreadHistoryItem): void {
    const size = Buffer.byteLength(JSON.stringify(entry));
    session.historyBytes += size - (session.itemSizes.get(entry.nativeItemId) ?? 0);
    session.itemSizes.set(entry.nativeItemId, size);
    if (session.items.length > 10000 || session.historyBytes > 16 * 1024 * 1024) {
      throw new AgentError('ACP_HISTORY_LIMIT', 'Native history exceeds supported snapshot limit');
    }
  }

  private async finishText(session: Session, nextType?: string, liveTurnId = session.turnId): Promise<void> {
    const last = session.items.at(-1);
    if (
      !liveTurnId ||
      !last ||
      last.nativeTurnId !== liveTurnId ||
      !['agentMessage', 'reasoning'].includes(String(last.item?.type)) ||
      last.item?.type === nextType ||
      session.completed.has(last.nativeItemId)
    )
      return;
    await this.callbacks.onEvent(
      { type: 'item.completed', nativeThreadId: session.id, nativeTurnId: liveTurnId, nativeItemId: last.nativeItemId, payload: { item: last.item } },
      this.appServerEpoch,
    );
    session.completed.add(last.nativeItemId);
  }

  private isBackgroundedNativeCommand(session: Session, entry: ThreadHistoryItem): boolean {
    if (/Tool is running as a background task with task id:/i.test(String(entry.item?.aggregatedOutput ?? ''))) {
      return true;
    }
    if (this.provider !== 'antigravity') return false;
    const prefix = entry.nativeTurnId + ':tool:';
    if (!entry.nativeItemId.startsWith(prefix)) return false;
    return this.deps.hasAntigravityBackgroundTask(this.native(session.id), entry.nativeItemId.slice(prefix.length));
  }

  private schedulePostTurnFlush(session: Session, turnId: string, delayMs = 300, attempts = 0): void {
    this.clearPostTurnFlush(session);
    session.postTurnFlushTimer = setTimeout(() => {
      delete session.postTurnFlushTimer;
      if (session.lost || session.turnId || session.lastTurnId !== turnId) return;
      void (async () => {
        await this.flush(session, turnId, true).catch(() => undefined);
        if (session.lost || session.turnId || session.lastTurnId !== turnId || attempts >= 20) return;
        const waitingForBgTransition = session.items.some(
          i =>
            i.nativeTurnId === turnId &&
            !session.completed.has(i.nativeItemId) &&
            i.item?.nativeRunCommand === true &&
            i.item.status === 'inProgress',
        );
        if (waitingForBgTransition) {
          this.schedulePostTurnFlush(session, turnId, 600, attempts + 1);
        }
      })();
    }, delayMs);
    session.postTurnFlushTimer.unref();
  }

  private async notification(session: Session, method: string, params: Record<string, unknown>): Promise<void> {
    if (session.lost || !isRecord(params.update)) return;
    const extension = this.provider === 'grok' && method === '_x.ai/session_notification';
    if (method !== 'session/update' && !extension) return;
    if (session.id && params.sessionId !== this.native(session.id)) {
      throw new AgentError('ACP_SESSION_MISMATCH', 'Event belongs to a different native session');
    }
    const update = params.update;
    const kind = update.sessionUpdate;
    if (extension) {
      if (session.loading) return;
      const text = grokProgressText(update);
      if (!text) return;
      if (kind === 'goal_updated') {
        if (session.published.get('native-goal') === text) return;
        session.published.set('native-goal', text);
      }
      if (!session.turnId) {
        const id = randomUUID();
        await this.callbacks.onEvent(
          { type: 'item.completed', nativeThreadId: session.id, nativeItemId: id, payload: { item: { id, type: 'reasoning', text } } },
          this.appServerEpoch,
        );
        return;
      }
      await this.finishText(session);
      const id = `${session.turnId}:notice:${session.items.length}`;
      const item = { id, type: 'reasoning', text };
      const entry = { nativeTurnId: session.turnId, nativeItemId: id, item };
      session.items.push(entry);
      this.accountItem(session, entry);
      await this.callbacks.onEvent(
        { type: 'item.completed', nativeThreadId: session.id, nativeTurnId: session.turnId, nativeItemId: id, payload: { item } },
        this.appServerEpoch,
      );
      session.completed.add(id);
      return;
    }

    if (kind === 'current_mode_update' && typeof update.currentModeId === 'string') {
      if (this.provider === 'grok') {
        if (update.currentModeId === 'default' || update.currentModeId === 'plan') session.grokMode = update.currentModeId;
      } else if (this.provider === 'antigravity' || this.provider === 'devin') {
        const modeOpt = session.nativeOptions?.find(o => o.id === 'mode');
        if (modeOpt) modeOpt.current = update.currentModeId;
        if (this.provider === 'antigravity') session.autoModeSelected = session.launchPolicy === 'inherit' && update.currentModeId === 'auto';
      } else if (this.provider === 'cursor') {
        const modeOpt = session.cursorOptions.find(o => o.id === 'mode');
        if (modeOpt) modeOpt.current = update.currentModeId;
      }
      return;
    }

    if (kind === 'config_option_update') {
      this.rememberOptions(session, params);
      return;
    }

    if (this.provider === 'antigravity' && kind === 'available_commands_update') {
      const commands = parseAntigravityCommands(update.availableCommands ?? update.commands);
      session.nativeCommands = commands;
      if (commands.length) this.availability.antigravityCommands = commands;
      return;
    }

    if (this.provider === 'antigravity' && kind === 'usage_update') {
      const usageUpdate = parseAntigravityUsageUpdate(update);
      if (usageUpdate.contextWindowSize !== undefined) session.contextWindowSize = usageUpdate.contextWindowSize;
      if (usageUpdate.contextWindowUsed !== undefined) session.contextWindowUsed = usageUpdate.contextWindowUsed;
      if (usageUpdate.counts) session.pendingUsageUpdate = usageUpdate.counts;
      return;
    }

    if (this.provider === 'antigravity' && kind === 'session_info_update') {
      const title = parseAntigravitySessionInfoUpdate(update);
      if (title && !session.loading && session.id) {
        const managed = this.callbacks.findManagedThread(session.id);
        const existing = this.catalog.get(session.id);
        if (existing && existing.titleSource !== 'name') {
          this.catalog.set(session.id, { ...existing, title, titleSource: 'preview' });
        }
        if (managed?.titleSource !== 'name' && !managed?.title) {
          await this.callbacks.onEvent({ type: 'thread.updated', nativeThreadId: session.id, payload: { title, titleSource: 'preview' } }, this.appServerEpoch);
        }
      }
      return;
    }

    const postTurn = !session.turnId && !session.loading && !session.historyReader && this.provider === 'antigravity' && Boolean(session.lastTurnId);
    if (postTurn && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan'].includes(String(kind))) {
      session.lastPostTurnActivityAt = Date.now();
    }
    const liveTurnId = session.turnId ?? (postTurn ? session.lastTurnId : undefined);
    const turnId = liveTurnId ?? 'history';
    const textType = kind === 'agent_message_chunk' ? 'agentMessage' : kind === 'agent_thought_chunk' ? 'reasoning' : undefined;

    if (session.turnId && !session.loading && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(String(kind))) {
      session.nativeWakeupCount += 1;
    }

    if (['agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk', 'tool_call', 'tool_call_update', 'plan'].includes(String(kind))) {
      await this.finishText(session, textType, liveTurnId);
    }

    let changed: ThreadHistoryItem | undefined;
    if (kind === 'user_message_chunk' && isRecord(update.content) && update.content.type === 'image') {
      const url =
        typeof update.content.data === 'string' && typeof update.content.mimeType === 'string'
          ? `data:${update.content.mimeType};base64,${update.content.data}`
          : '';
      let last = session.items.at(-1);
      if (!last || last.nativeTurnId !== turnId || last.item?.type !== 'userMessage' || session.completed.has(last.nativeItemId)) {
        const id = `${turnId}:${session.items.length}`;
        last = { nativeTurnId: turnId, nativeItemId: id, item: { id, type: 'userMessage', content: [{ type: 'text', text: '' }] } };
        session.items.push(last);
      }
      changed = last;
      const content = last.item!.content as Array<{ type: string; url?: string; text?: string }>;
      if (validImageUrl(url)) {
        if (!content.some(c => c.type === 'image' && c.url === url) && content.filter(c => c.type === 'image').length < MAX_IMAGES) {
          content.push({ type: 'image', url });
        }
      } else content[0]!.text += '[原生历史图片未同步：格式或大小超出面板限制]';
    } else if (
      ['agent_message_chunk', 'user_message_chunk', 'agent_thought_chunk'].includes(String(kind)) &&
      isRecord(update.content) &&
      update.content.type === 'text' &&
      typeof update.content.text === 'string'
    ) {
      const type = kind === 'user_message_chunk' ? 'userMessage' : kind === 'agent_thought_chunk' ? 'reasoning' : 'agentMessage';
      let last = session.items.at(-1);
      if (!last || last.nativeTurnId !== turnId || last.item?.type !== type || session.completed.has(last.nativeItemId)) {
        const id = `${turnId}:${session.items.length}`;
        last = { nativeTurnId: turnId, nativeItemId: id, item: { id, type, ...(type === 'userMessage' ? { content: [{ type: 'text', text: '' }] } : { text: '' }) } };
        session.items.push(last);
      }
      changed = last;
      const item = last.item!;
      if (type === 'userMessage') {
        const content = item.content as Array<{ text: string }>;
        content[0]!.text += update.content.text;
      } else {
        item.text = String(item.text) + update.content.text;
      }
      if (liveTurnId && type === 'reasoning' && Date.now() - session.textPublishedAt >= 250) {
        session.textPublishedAt = Date.now();
        await this.callbacks.onEvent(
          { type: 'item.started', nativeThreadId: session.id, nativeTurnId: liveTurnId, nativeItemId: last.nativeItemId, payload: { item } },
          this.appServerEpoch,
        );
      }
      if (liveTurnId && type === 'agentMessage') {
        this.callbacks.onVolatile(
          {
            type: 'agent_message.delta',
            nativeThreadId: session.id,
            nativeTurnId: liveTurnId,
            nativeItemId: last.nativeItemId,
            payload: { delta: update.content.text },
          },
          this.appServerEpoch,
        );
      }
      if (postTurn && liveTurnId) {
        this.schedulePostTurnFlush(session, liveTurnId);
      }
    } else if ((kind === 'tool_call' || kind === 'tool_call_update') && typeof update.toolCallId === 'string') {
      if (session.turnId && !session.loading && session.childCalls && (update.name === 'invoke_subagent' || update.title === 'Run invoke_subagent')) {
        session.childCalls.add(update.toolCallId);
      }
      const candidateId = `${turnId}:tool:${update.toolCallId}`;
      let entry = session.items.find(i => i.nativeItemId === candidateId);
      if (!entry && kind === 'tool_call_update' && this.provider === 'antigravity') {
        entry = session.items.find(
          i =>
            i.nativeItemId.endsWith(':tool:' + update.toolCallId) &&
            i.item?.nativeRunCommand === true &&
            i.item.status === 'inProgress' &&
            session.completed.has(i.nativeItemId),
        );
      }
      const id = entry?.nativeItemId ?? candidateId;
      const itemTurnId = entry?.nativeTurnId ?? turnId;
      const effectiveLiveTurnId = liveTurnId ? itemTurnId : undefined;
      const prevCompletedBg = Boolean(entry?.item?.nativeRunCommand === true && entry.item.status === 'inProgress' && session.completed.has(id));
      const rawIn = isRecord(update.rawInput) ? update.rawInput : isRecord(update.input) ? update.input : undefined;
      const isDaemon =
        this.provider === 'antigravity' &&
        (rawIn?.IsDaemon === true || rawIn?.isDaemon === true || rawIn?.is_daemon === true || entry?.item?.isDaemon === true);
      if (isDaemon) (session.daemonCalls ??= new Set()).add(update.toolCallId);
      const nativeCommand =
        this.provider === 'antigravity' &&
        (update.name === 'run_command' ||
          update.kind === 'execute' ||
          Boolean(extractAcpCommand(rawIn)) ||
          entry?.item?.nativeRunCommand === true);
      const item: Record<string, unknown> = {
        ...acpToolItem(update, entry?.item ?? undefined),
        ...(nativeCommand ? { nativeRunCommand: true } : {}),
        ...(isDaemon ? { isDaemon: true } : {}),
        cwd: session.cwd,
        id,
      };
      if (!entry) {
        entry = { nativeTurnId: itemTurnId, nativeItemId: id, item };
        session.items.push(entry);
      } else {
        entry.item = item;
      }
      if (this.provider === 'antigravity') {
        if (item.status === 'inProgress' && !nativeCommand) session.inFlightTools.add(update.toolCallId);
        else session.inFlightTools.delete(update.toolCallId);
      }
      changed = entry;
      if (effectiveLiveTurnId) await this.publishTool(session, effectiveLiveTurnId, id, item, prevCompletedBg);
      if (postTurn && liveTurnId && nativeCommand && !prevCompletedBg && item.status === 'inProgress' && !session.completed.has(id)) {
        if (this.isBackgroundedNativeCommand(session, entry)) {
          await this.callbacks.onEvent(
            {
              type: 'item.completed',
              nativeThreadId: session.id,
              nativeTurnId: liveTurnId,
              nativeItemId: id,
              payload: { item, backgroundResultPending: true },
            },
            this.appServerEpoch,
          );
          session.completed.add(id);
        } else {
          this.schedulePostTurnFlush(session, liveTurnId);
        }
      }
    } else if (kind === 'plan') {
      const id = `${turnId}:plan`;
      const item = { id, type: 'plan', text: acpPlanText(update) };
      let entry = session.items.find(i => i.nativeItemId === id);
      if (!entry) {
        entry = { nativeTurnId: turnId, nativeItemId: id, item };
        session.items.push(entry);
      } else {
        entry.item = { ...entry.item, ...item };
      }
      changed = entry;
      if (liveTurnId && !session.completed.has(id)) {
        await this.callbacks.onEvent(
          { type: 'item.started', nativeThreadId: session.id, nativeTurnId: liveTurnId, nativeItemId: id, payload: { item: entry.item } },
          this.appServerEpoch,
        );
      }
    }
    if (changed) this.accountItem(session, changed);
  }

  private async flush(session: Session, turnId: string, postTurnIdle = false): Promise<void> {
    const pending = session.items.filter(
      i =>
        i.nativeTurnId === turnId &&
        !session.completed.has(i.nativeItemId) &&
        !(postTurnIdle && i.item?.nativeRunCommand === true && i.item.status === 'inProgress' && !this.isBackgroundedNativeCommand(session, i)),
    );
    // One durable transaction per chunk. A resolved await does not let the heartbeat timer run.
    for (let index = 0; index < pending.length; index += 32) {
      const chunk = pending.slice(index, index + 32);
      const events = chunk.map(entry => ({
        type: 'item.completed',
        nativeThreadId: session.id,
        nativeTurnId: turnId,
        nativeItemId: entry.nativeItemId,
        payload: {
          item: entry.item,
          ...(this.provider === 'antigravity' && entry.item?.nativeRunCommand === true && entry.item.status === 'inProgress'
            ? { backgroundResultPending: true }
            : {}),
        },
      }));
      if (this.callbacks.onEvents) await this.callbacks.onEvents(events, this.appServerEpoch);
      else for (const event of events) await this.callbacks.onEvent(event, this.appServerEpoch);
      for (const entry of chunk) session.completed.add(entry.nativeItemId);
      await yieldToIO();
    }
  }

  private async request(session: Session, method: string, params: Record<string, unknown>): Promise<unknown> {
    const postTurnPermission =
      method === 'session/request_permission' &&
      !session.turnId &&
      !session.loading &&
      !session.historyReader &&
      this.provider === 'antigravity' &&
      Boolean(session.lastTurnId);
    const activeTurnId = session.turnId ?? (postTurnPermission ? session.lastTurnId : undefined);
    if (
      session.loading ||
      session.lost ||
      !activeTurnId ||
      (params.sessionId !== undefined ? params.sessionId !== this.native(session.id) : !method.startsWith('cursor/') || this.provider !== 'cursor')
    ) {
      return method === '_x.ai/mcp/elicit'
        ? { outcome: 'cancel' }
        : method === '_x.ai/ask_user_question'
          ? { outcome: 'cancelled' }
          : method === '_x.ai/exit_plan_mode'
            ? { outcome: 'cancelled', feedback: 'No active managed turn. Remain in plan mode and request plan review again during the next user-authorized turn.' }
            : { outcome: { outcome: 'cancelled' } };
    }
    const kind =
      method === 'session/request_permission'
        ? 'permission'
        : method === 'cursor/ask_question'
          ? 'question'
          : method === 'cursor/create_plan'
            ? 'plan'
            : this.provider === 'grok' && method === '_x.ai/mcp/elicit'
              ? 'grokForm'
              : this.provider === 'grok' && method === '_x.ai/exit_plan_mode'
                ? 'grokPlan'
                : this.provider === 'grok' && method === '_x.ai/ask_user_question'
                  ? 'grokQuestion'
                  : null;
    if (!kind) throw new AgentError('ACP_METHOD_UNAVAILABLE', 'Native client request is unsupported');
    const thread = this.callbacks.findManagedThread(session.id);
    if (!thread) throw new AgentError('ACP_UNMANAGED', 'Session no longer managed');
    const options = Array.isArray(params.options) ? params.options.filter(isRecord) : [];
    if (this.provider === 'cursor' && kind === 'permission' && session.permissionMode === 'always') {
      const once = options.find(o => o.kind === 'allow_once' && typeof o.optionId === 'string');
      if (once) return { outcome: { outcome: 'selected', optionId: once.optionId } };
    }
    let questions: InputQuestion[] | undefined;
    let nativeQuestions: Array<Record<string, unknown>> | undefined;
    let form: GrokForm | undefined;
    let planContent: string | undefined;
    if (kind === 'grokQuestion') {
      try {
        questions = grokQuestions(params);
      } catch {
        return { outcome: 'cancelled' };
      }
    }
    if (kind === 'grokPlan') {
      try {
        const plan = grokPlan(params);
        questions = plan.questions;
        planContent = plan.content;
      } catch {
        return { outcome: 'cancelled', feedback: 'AgentFleets needs the complete plan text (1–64000 characters) to request explicit execution consent. Remain in plan mode.' };
      }
    }
    if (kind === 'grokForm') {
      try {
        form = grokForm(params);
      } catch {
        return { outcome: 'cancel' };
      }
    }
    if (form) questions = form.questions;
    if (kind === 'question') {
      if (this.provider !== 'cursor' || !Array.isArray(params.questions) || !params.questions.every(isRecord)) {
        throw new AgentError('ACP_QUESTION_INVALID', 'Unsupported native question');
      }
      nativeQuestions = params.questions;
      if (
        nativeQuestions.some(
          q =>
            q.isSecret === true ||
            q.allowMultiple === true ||
            !Array.isArray(q.options) ||
            q.options.some(o => !isRecord(o) || typeof o.id !== 'string' || typeof o.label !== 'string') ||
            new Set(q.options.map(o => (o as Record<string, unknown>).label)).size !== q.options.length,
        )
      ) {
        throw new AgentError('ACP_QUESTION_INVALID', 'Unsupported multi-selection or ambiguous options');
      }
      questions = inputQuestions(
        nativeQuestions.map(q => ({
          id: q.id,
          header: typeof params.title === 'string' ? params.title : 'Cursor',
          question: q.prompt,
          isOther: false,
          options: (q.options as Array<Record<string, unknown>>).map(o => ({ label: o.label, description: '' })),
        })),
      );
    }
    const id = randomUUID();
    const action = kind === 'permission' || kind === 'plan'
      ? buildAcpApprovalAction(kind, params, { cwd: session.cwd })
      : { kind: 'user_input', isBlocking: true, questions, ...(kind === 'grokPlan' ? { toolName: 'exit_plan_mode', planContent } : {}) };
    const sandboxOff = session.launchPolicy === 'off' || session.launchPolicy === 'request-review' || session.launchPolicy === 'turbo';
    const tool = isRecord(params.toolCall) ? params.toolCall : {};
    const terminalRequest = tool.name === 'run_command' || (tool.kind === 'execute' && tool.name !== 'call_mcp_tool');
    const eligibleRequest = kind === 'permission' && !postTurnPermission
      && options.some(option => option.kind === 'allow_once' && typeof option.optionId === 'string');
    const eligibleUnsandboxed = eligibleRequest && sandboxOff && session.autoApproveUnsandboxed === true;
    const shopifyQuery = eligibleUnsandboxed && !action.command && !action.paths && isAntigravityShopifyQuery(tool);
    if (shopifyQuery) action.assistedAutoShopifyQuery = true;
    let projectFile: Pending['projectFile'];
    if (eligibleUnsandboxed && !terminalRequest && !action.command && tool.name !== 'call_mcp_tool') {
      const project = this.callbacks.findProject(thread.projectId);
      const edit = antigravityEditTargets(tool, session.cwd);
      const readTarget = antigravityReadTarget(tool, session.cwd);
      const scope = edit ? await verifyAntigravityEditTargets(project, edit) : undefined;
      if (edit && scope) {
        projectFile = {kind:'edit', edit, scope};
        action.assistedAutoProjectEdit = true;
        action.paths = edit.paths;
      } else if (readTarget && await verifyAntigravityReadTarget(project, readTarget)) {
        projectFile = {kind:'read', path:readTarget};
        action.assistedAutoProjectRead = true;
        action.paths = [readTarget];
      }
      if (session.lost || session.cancelled || session.turnId !== activeTurnId) return { outcome: { outcome: 'cancelled' } };
    }
    const assist = eligibleRequest && (!sandboxOff || terminalRequest || projectFile !== undefined || shopifyQuery)
      && this.canAssistApproval(session, action, sandboxOff);
    const timestamp = nowIso();
    const approval: ApprovalRecord = {
      approvalId: id,
      nativeRequestId: id,
      appServerEpoch: this.appServerEpoch,
      nativeThreadId: session.id,
      nativeTurnId: activeTurnId,
      projectId: thread.projectId,
      method: kind === 'question' || kind === 'grokForm' || kind === 'grokPlan' || kind === 'grokQuestion' ? 'item/tool/requestUserInput' : 'item/commandExecution/requestApproval',
      actionHash: sha256(canonicalJson(params)),
      params: {
        ...action,
        ...(assist ? { assistedAutoTurnId: activeTurnId, ...(sandboxOff ? { assistedAutoSandboxOff: true } : {}) } : {}),
      },
      state: 'pending',
      createdAt: timestamp,
      updatedAt: timestamp,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        session.approvalTimedOut = true;
        resolve(kind === 'grokForm' ? { outcome: 'cancel' } : kind === 'grokPlan' || kind === 'grokQuestion' ? { outcome: 'cancelled' } : { outcome: { outcome: 'cancelled' } });
        void this.callbacks.onApprovalResolved(id, this.appServerEpoch, 'expired').catch(() => undefined);
      }, 600000);
      timer.unref();
      this.pending.set(id, { session, request: approval, options, resolve, timer, kind, questions, nativeQuestions, ...(projectFile ? { projectFile } : {}), ...(form ? { form } : {}) });
      void this.callbacks.onApproval(approval).catch(error => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  private canAssistApproval(session: Session, action: Record<string, unknown>, sandboxOff: boolean): boolean {
    if (this.provider !== 'antigravity' || (session.launchPolicy !== 'inherit') !== sandboxOff || session.launchPolicy === 'turbo') return false;
    const mode = session.nativeOptions?.find(option => option.id === 'mode')?.current;
    return sandboxOff
      ? session.autoApproveUnsandboxed === true && (mode === 'default' || mode === 'accept-edits')
        && (action.assistedAutoProjectEdit === true || action.assistedAutoProjectRead === true || action.assistedAutoShopifyQuery === true
          || typeof action.command === 'string' && action.command.length > 0)
      : session.autoModeSelected === true && mode === 'auto';
  }

  async respondApproval(approval: ApprovalRecord, decision: 'accept' | 'decline' | 'cancel', assistedAuto = false): Promise<void> {
    const p = this.pending.get(String(approval.nativeRequestId));
    const file = p?.projectFile;
    let fileTargetsValid = true;
    if (assistedAuto && p && file) {
      const project = this.callbacks.findProject(p.request.projectId);
      fileTargetsValid = file.kind === 'edit'
        ? Boolean(await verifyAntigravityEditTargets(project, file.edit, file.scope))
        : await verifyAntigravityReadTarget(project, file.path);
    }
    const currentTurnId = p ? (p.session.turnId ?? p.session.lastTurnId) : undefined;
    if (!p || this.pending.get(String(approval.nativeRequestId)) !== p || p.request.actionHash !== approval.actionHash ||
        currentTurnId !== approval.nativeTurnId || approval.appServerEpoch !== this.appServerEpoch) {
      throw new AgentError('APPROVAL_STALE', 'Native approval is no longer current');
    }
    if (
      assistedAuto &&
      (decision !== 'accept' || !p.session.turnId || p.request.params.assistedAutoTurnId !== p.session.turnId
        || !this.canAssistApproval(p.session, p.request.params, p.request.params.assistedAutoSandboxOff === true))
    ) {
      throw new AgentError('APPROVAL_MODE_CHANGED', 'Antigravity assisted approval is no longer active');
    }
    if (!fileTargetsValid) {
      clearTimeout(p.timer);
      this.pending.delete(approval.approvalId);
      p.resolve({ outcome: { outcome: 'cancelled' } });
      await this.callbacks.onApprovalResolved(approval.nativeRequestId, this.appServerEpoch);
      if (file?.kind === 'read') throw new AgentError('ANTIGRAVITY_READ_TARGET_CHANGED', 'Antigravity 文件目标已变化，本次读取已取消');
      throw new AgentError('ANTIGRAVITY_EDIT_TARGET_CHANGED', 'Antigravity 文件目标已变化，本次编辑已取消');
    }
    let result: unknown = { outcome: { outcome: 'cancelled' } };
    if (p.kind === 'grokForm') {
      if (decision === 'accept') throw new AgentError('INPUT_REQUIRED', 'MCP questions require explicit answers');
      result = { outcome: decision === 'decline' ? 'decline' : 'cancel' };
    } else if (p.kind === 'grokPlan' || p.kind === 'grokQuestion') {
      if (decision === 'accept') throw new AgentError('INPUT_REQUIRED', 'Native questions require an explicit answer');
      result = { outcome: 'cancelled' };
    } else if (p.kind === 'plan') {
      result = { outcome: { outcome: decision === 'accept' ? 'accepted' : decision === 'decline' ? 'rejected' : 'cancelled' } };
    } else if (p.kind === 'permission' && decision !== 'cancel') {
      const option = p.options.find(o => o.kind === (decision === 'accept' ? 'allow_once' : 'reject_once'));
      if (option && typeof option.optionId === 'string') result = { outcome: { outcome: 'selected', optionId: option.optionId } };
      else if (decision === 'accept') throw new AgentError('APPROVAL_SCOPE_UNAVAILABLE', 'Native CLI did not offer one-time permission');
    }
    clearTimeout(p.timer);
    this.pending.delete(approval.approvalId);
    p.resolve(result);
    await this.callbacks.onApprovalResolved(approval.nativeRequestId, this.appServerEpoch);
  }

  async respondInput(approval: ApprovalRecord, answers: InputAnswers): Promise<void> {
    const p = this.pending.get(String(approval.nativeRequestId));
    if ((p?.kind === 'grokPlan' || p?.kind === 'grokQuestion') && p.questions) {
      if (p.session.lost || p.session.turnId !== approval.nativeTurnId || p.request.actionHash !== approval.actionHash || approval.appServerEpoch !== this.appServerEpoch) {
        throw new AgentError('APPROVAL_STALE', 'Plan review is no longer current');
      }
      const result = p.kind === 'grokPlan' ? grokPlanAnswer(p.questions, answers) : grokQuestionAnswer(p.questions, answers);
      if (p.kind === 'grokPlan' && (result.outcome === 'approved' || result.outcome === 'abandoned')) p.session.grokMode = 'default';
      clearTimeout(p.timer);
      this.pending.delete(String(approval.nativeRequestId));
      p.resolve(result);
      await this.callbacks.onApprovalResolved(approval.nativeRequestId, this.appServerEpoch);
      return;
    }
    if (p?.kind === 'grokForm' && p.form) {
      if (p.session.lost || p.session.turnId !== approval.nativeTurnId || p.request.actionHash !== approval.actionHash || approval.appServerEpoch !== this.appServerEpoch) {
        throw new AgentError('APPROVAL_STALE', 'MCP form is no longer current');
      }
      const content = grokFormAnswer(p.form, answers);
      clearTimeout(p.timer);
      this.pending.delete(String(approval.nativeRequestId));
      p.resolve({ outcome: 'accept', content });
      await this.callbacks.onApprovalResolved(approval.nativeRequestId, this.appServerEpoch);
      return;
    }
    if (
      !p ||
      p.kind !== 'question' ||
      !p.questions ||
      !p.nativeQuestions ||
      p.session.lost ||
      p.session.turnId !== approval.nativeTurnId ||
      p.request.actionHash !== approval.actionHash ||
      approval.appServerEpoch !== this.appServerEpoch
    ) {
      throw new AgentError('APPROVAL_STALE', 'Native question is no longer current');
    }
    const validated = inputAnswers(answers, p.questions);
    const selected = p.nativeQuestions.map(q => {
      const id = String(q.id);
      const options = q.options as Array<Record<string, unknown>>;
      const option = options.find(o => o.label === validated[id]!.answers[0]);
      if (!option) throw new AgentError('INPUT_ANSWERS_INVALID', 'Select a native option');
      return { questionId: id, selectedOptionIds: [option.id] };
    });
    clearTimeout(p.timer);
    this.pending.delete(String(approval.nativeRequestId));
    p.resolve({ outcome: { outcome: 'answered', answers: selected } });
    await this.callbacks.onApprovalResolved(approval.nativeRequestId, this.appServerEpoch);
  }
}
