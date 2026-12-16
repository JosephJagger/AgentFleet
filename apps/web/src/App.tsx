import { Users } from "lucide-react";
import { projectSessionBlockReason } from "./lib/project-availability";
import { RouteLoadBoundary } from "./components/RouteLoadBoundary";
import { CodexOperationsPanel } from "./components/CodexOperationsPanel";
import { History as HistoryIcon } from "lucide-react";
import {AntigravityControls,AntigravityShortcut} from './components/AntigravityControls';
import {useAntigravityPreferences} from './lib/antigravity-preferences';
import { FileAttachmentDraft } from "./components/FileAttachmentDraft";
import { ProjectImagePolicy } from "./components/ProjectImagePolicy";
import { DirectoryReminders } from "./components/DirectoryReminders";
import type { DirectoryProject } from "./lib/types";
import { ArchiveProvider } from "./components/PanelArchives";
import { SearchMessageContext } from "./components/SearchMessageContext";
import { TurnUsage } from "./components/TurnUsage";
import { isWorktree, sessionLocation } from "./lib/project-tree";
import {ComposerCommandPalette,type CommandPaletteHandle} from "./components/ComposerCommandPalette";
import {antigravityComposerCommands,claudeComposerCommands,grokComposerCommands,parseComposerCommand,type ComposerCommand} from "./lib/composer-commands";
import {sessionConnectionHint,useSessionSyncRefresh} from "./lib/session-connectivity";
import { isAcpProvider, type ProviderId } from "./lib/provider-catalog";
import { matchesRuntimeTarget, runtimeRollout } from "./lib/runtime-rollout";
import { HostSessions } from "./components/HostSessions";
import { hostSessionGroups, preferredHostSession, rememberedHostSession, rememberHostSession } from "./lib/host-session-selection";
import { preserveBuzhoushanStream } from "./lib/buzhoushan-stream";
import { isConversationEvent } from "./lib/buzhoushan-events";
import { BuzhoushanBroadcastControl, BuzhoushanBroadcastStatus } from "./components/BuzhoushanBroadcast";
import { displayName } from "./lib/display-name";
import { useBuzhoushanDesktop } from "./lib/buzhoushan";
import { useTheme } from "./lib/theme";
import { createProgressPolls } from "./lib/progress-poll";
import { ProgressScope, RuntimeProgress } from "./components/RuntimeProgress";
import { QueuedPromptEditor } from "./components/QueuedPromptEditor";
import { PanelVoiceLauncher as PanelVoiceControl } from "./components/PanelVoiceLauncher";
import { UserMessage } from "./components/UserMessage";
import type { ComponentProps } from "react";
import { parseOutputSchema } from "./lib/output-schema";
import { CodexOutputPanel } from "./components/CodexOutputPanel";
import { SessionWorkspace, type WorkspaceShortcut } from "./components/SessionWorkspace";
import { WorktreeFields, worktreeBranchError, worktreeBranchInput } from "./components/WorktreeFields";
import { ProjectWorktrees } from "./components/ProjectWorktrees";
import { startLaneSession } from "./lib/worktrees";
import { useClaudePreferences, type ClaudeSettings } from "./lib/claude-preferences";
import { grokTurnSettings, useGrokPreferences, type GrokSettings } from "./lib/grok-preferences";
import { ClaudeControls } from "./components/ClaudeControls";
import { GrokControls } from "./components/GrokControls";
import { agentName } from "./lib/agent-provider";
import { AgentPicker } from "./components/AgentPicker";
import { writingAIErrorMessage } from "./lib/writing-assistance";
import { WorldClocks } from "./components/WorldClocks";
import { hasLiveTransport, onlineFirst } from "./lib/machine-order";
import { MarkdownMessage, preloadMarkdownMessage } from "./components/LazyMessage";
import { allowAssetPreload } from "./lib/panel-bootstrap";
import { SessionActions, useSessionActionsVisited } from "./components/SessionActions";
import { useMobileViewport } from "./lib/mobile-viewport";
import { ATTACHMENT_ACCEPT, createFileDraftStore, FileDraftContext, useFileDraft } from "./lib/file-drafts";
import { RuntimeModeSelect } from "./components/RuntimeModeSelect";
import { RuntimeSettingsShortcut } from "./components/RuntimeSettingsShortcut";
import type { RuntimeSummary } from "./components/CodexSettingsPanel";
import { UsageButton } from "./components/UsageButton";
import { LanguageSwitcher } from "./components/LanguageSwitcher";
import { ThemeEmblem, ThemeSwitcher } from "./components/ThemeSwitcher";
import { wordSpace, count, t, locale, systemText, useLocale } from "./i18n";
import { SessionConfiguration, type ConfigurationRequest } from "./components/SessionConfiguration";
import { FavoriteAction } from "./components/SessionFavorite";
import { FleetStatus, RelayState } from "./components/FleetStatus";
import { NativeSessionDeletion } from "./components/NativeSessionDeletion";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock3,
  Code2,
  Copy,
  FileDiff,
  FolderGit2,
  FolderOpen,
  FileUp,
  GitBranch,
  ImagePlus,
  Lightbulb,
  Paperclip,
  Puzzle,
  Target,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  MessageSquareText,
  MonitorDot,
  OctagonX,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Radio,
  Send,
  Search,
  Server,
  Settings,
  Settings2,
  Share2,
  ShieldCheck,
  Sparkles,
  Square,
  TerminalSquare,
  Trash2,
  Unplug,
  UserRoundCheck,
  X,
} from "lucide-react";
import { FormEvent, ReactNode, createContext, lazy, memo, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, subscribeToFleet, versionAtLeast } from "./lib/api";
import type { VolatileUpdate } from "./lib/api";
import { SessionRecovery } from "./components/SessionRecovery";
import { OperationReceipts, commandPending, receiptStatus } from "./components/OperationReceipts";
import { WorkspaceCatalog } from "./components/WorkspaceCatalog";
import { SessionOwnershipBadge } from "./components/SessionOwnershipBadge";
import { DiscoveryStatus } from "./components/DiscoveryStatus";
import { CodexSettingsPanel, type RuntimeChoice } from "./components/CodexSettingsPanel";
import { SessionPermissions } from "./components/PermissionPanel";
import { CommandExecution } from "./components/CommandExecution";
import { MessageImages } from "./components/MessageImages";
import { GeneratedImage } from "./components/GeneratedImage";
import { useImageDraft } from "./lib/image-drafts";
import { conversationTimelineItems, createTimelineProjection, sendPreviewState, type SendPreview } from "./lib/timeline-items";
import { pageItems } from "./lib/pagination";
import { commandMutationId, mergeCommandReceipts, mergePolledReceipts, rememberCommandReceipt } from "./lib/command-mutation";
import { useTimelineWindow } from "./lib/timeline-window";
import { ConversationViewport } from "./components/ConversationViewport";
import { CodexInputCard } from "./components/CodexInputCard";
import { NativeSessionActions, type NativeOperation } from "./components/NativeSessionActions";
import { CodexInspectionPanel } from "./components/CodexInspectionPanel";
import type { CodexSettings } from "./lib/codex-settings";
type TurnSettings = CodexSettings | ClaudeSettings | GrokSettings;
import { codexCommands, coverageLabels, initInstructions, parseCodexCommand } from "./lib/codex-commands";
import { CodexCommandGuide } from "./components/CodexCommandGuide";
import { sessionPath, useSessionDraft } from "./lib/session-workspace";
import { referenceIdFromText, type SessionReferenceIdentity } from "./lib/session-references";
import { useAutoSizeTextarea } from "./lib/auto-size-textarea";
import { useCompletionPreferences } from "./lib/completion-preferences";
import { useWritingMemory } from "./lib/writing-assistance";
import { mergeWritingSuggestions, useChineseNLP } from "./lib/writing-nlp";
import { CompletionSurface } from "./components/CompletionSurface";
import { SessionWritingPreferencesPanel } from "./components/WritingPreferencesPanel";
import type { PromptCompletion } from "./lib/prompt-completions";
import { routeFromPath, routePath, type AppRoute, type View } from "./lib/navigation";
import type {
  Approval,
  PendingCommit,
  CodexCompatibilityProfile,
  Dashboard,
  FleetSession,
  Machine,
  Project,
  WorktreeOverview,
  SessionDetail,
  TimelineEvent,
} from "./lib/types";
import { ApiError } from "./lib/types";

let cachedCompletions: typeof import("./lib/prompt-completions") | undefined;
const LoginPage = lazy(async () => {
  const [module] = await Promise.all([import("./components/LoginPage"), import("virtual:login-base.css")]);
  return { default: module.LoginPage };
});
const CreateProjectDialog = lazy(() => import("./components/CreateProjectDialog").then(module => ({ default: module.CreateProjectDialog })));
const GlobalSessionSearch = lazy(() => import("./components/GlobalSessionSearch").then(module => ({default: module.GlobalSessionSearch})));
const PairMachineDialog = lazy(() => import("./components/PairMachineDialog").then(module => ({default: module.PairMachineDialog})));
const GrokNativePanel = lazy(() => import("./components/GrokNativePanel").then(module => ({ default: module.GrokNativePanel })));
const BuzhoushanActivity = lazy(() => import("./components/BuzhoushanActivity").then(module => ({ default: module.BuzhoushanActivity })));
const BuzhoushanScreensaver = lazy(() => import("./components/BuzhoushanScreensaver").then(module => ({default: module.BuzhoushanScreensaver})));
const NativeVoice = lazy(() => import("./components/NativeVoicePanel").then(m => ({default:m.NativeVoicePanel})));
function NativeVoicePanel(props: ComponentProps<typeof NativeVoice>) {
  const visited = useSessionActionsVisited();
  return visited ? <RouteLoadBoundary><Suspense fallback={null}><NativeVoice {...props}/></Suspense></RouteLoadBoundary> : null;
}
const HandoffContext = createContext<((body: string) => void) | undefined>(undefined);
const SessionHandoffDialog = lazy(() => import("./components/SessionHandoff").then(module => ({ default: module.SessionHandoffDialog })));
const SwarmBoard = lazy(() => import("./components/SwarmBoard").then(module => ({ default: module.SwarmBoard })));
const ConclusionTimeline = lazy(() => import("./components/ConclusionTimeline").then(module => ({ default: module.ConclusionTimeline })));
const AdminView = lazy(() => import("./components/AdminView").then(module => ({ default: module.AdminView })));
const SettingsView = lazy(() => import("./components/SettingsView").then(module => ({ default: module.SettingsView })));
const UsageView = lazy(() => import("./components/UsageView").then(module => ({ default: module.UsageView })));
const ScheduledTasksView = lazy(() => import("./components/ScheduledTasksView").then(module => ({ default: module.ScheduledTasksView })));
const HostsView = lazy(() => import("./components/HostsView").then(module => ({ default: module.HostsView })));

type Toast = { id: string; tone: "info" | "success" | "danger"; message: string };
const PROJECTS_PER_PAGE = 8;
const CATALOG_COLLAPSED_KEY = "agentfleet:workbench:catalog-collapsed";



function timeAgo(value?: string | null) {
  const relativeTime = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
  if (!value) return t("从未连接");
  const diff = new Date(value).getTime() - Date.now();
  const abs = Math.abs(diff);
  if (abs < 60_000) return relativeTime.format(Math.round(diff / 1000), "second");
  if (abs < 3_600_000) return relativeTime.format(Math.round(diff / 60_000), "minute");
  if (abs < 86_400_000) return relativeTime.format(Math.round(diff / 3_600_000), "hour");
  return relativeTime.format(Math.round(diff / 86_400_000), "day");
}

function shortId(value?: string | null) {
  if (!value) return "—";
  return value.length > 13 ? `${value.slice(0, 7)}…${value.slice(-4)}` : value;
}

function normalizedSchemaHash(value?: string | null) {
  return value?.toLowerCase().replace(/^sha256:/, "") ?? "";
}

function validationTime(value: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return t("尚未发布");
  return `${new Intl.DateTimeFormat(locale(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(timestamp)} UTC`;
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError) return error.code === "SESSION_RECONCILING" ? t("会话正在恢复状态，请稍候再发送") : error.message;
  if (error instanceof Error) return error.message;
  return t("操作未完成，请重试");
}

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const temporary = document.createElement("textarea");
  temporary.value = value;
  temporary.setAttribute("readonly", "");
  temporary.style.position = "fixed";
  temporary.style.opacity = "0";
  document.body.appendChild(temporary);
  temporary.select();
  const copied = document.execCommand("copy");
  temporary.remove();
  if (!copied) throw new Error(t("浏览器未允许复制，请手动选中命令"));
}

function volatileDiff(value: string): TimelineEvent["diff"] {
  if (!value) return null;
  const lines = value.split("\n");
  return {
    additions: lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length,
    deletions: lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length,
    files: new Set(lines.filter((line) => line.startsWith("diff --git "))).size || 1,
  };
}

function StatusDot({ tone = "muted", pulse = false }: { tone?: "live" | "warning" | "danger" | "muted"; pulse?: boolean }) {
  return <span className={`status-dot status-dot--${tone}${pulse ? " status-dot--pulse" : ""}`} aria-hidden="true" />;
}

function IconButton({ label, children, onClick, className = "", disabled = false, type = "button" }: { label: string; children: ReactNode; onClick?: () => void; className?: string; disabled?: boolean; type?: "button" | "submit" }) {
  return (
    <button className={`icon-button ${className}`} aria-label={label} title={label} onClick={onClick} type={type} disabled={disabled}>
      {children}
    </button>
  );
}

function NavText({ full, compact }: { full: string; compact: string }) {
  return <><span className="nav-label-full">{t(full)}</span><span className="nav-label-compact" aria-hidden="true">{t(compact)}</span></>;
}


export function MachineRail({ machines, sessions, connected, selectedId, onSelect, onPair, onSession, onHost }: { machines: Machine[]; sessions: FleetSession[]; connected: boolean; selectedId?: string; onSelect: (id: string) => void; onPair: () => void; onSession: (id: string) => void; onHost: (id: string) => void }) {
  const track = useRef<HTMLDivElement>(null);
  const desktop = useBuzhoushanDesktop();
  const [edges, setEdges] = useState({overflow:false, start:true, end:true});
  const hostOrder = onlineFirst(machines).map(machine=>machine.id).join(",");
  useEffect(() => {
    const list = track.current;
    if (!list || !desktop) return;
    const measure = () => setEdges(previous => {
      const next = {overflow:list.scrollWidth > list.clientWidth + 1, start:list.scrollLeft <= 1, end:list.scrollLeft + list.clientWidth >= list.scrollWidth - 1};
      return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    for (const child of list.children) observer.observe(child);
    list.addEventListener("scroll", measure, {passive:true});
    return () => {observer.disconnect();list.removeEventListener("scroll", measure);};
  }, [desktop, hostOrder]);
  useEffect(() => {
    const list = track.current;
    const active = list?.querySelector<HTMLElement>(".machine-link--active");
    if (!desktop || !list || !active) return;
    const bounds = list.getBoundingClientRect(), item = active.getBoundingClientRect();
    if (item.left < bounds.left) list.scrollLeft += item.left - bounds.left;
    else if (item.right > bounds.right) list.scrollLeft += item.right - bounds.right;
  }, [selectedId, desktop, hostOrder]);
  useEffect(() => {
    if (desktop) return;
    const reveal = () => {
      const list = track.current;
      const active = list?.querySelector<HTMLElement>(".machine-link--active");
      if (list && active && list.scrollWidth > list.clientWidth) list.scrollLeft = active.offsetLeft - list.clientWidth / 2 + active.clientWidth / 2;
    };
    reveal();
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, [selectedId, desktop]);
  const scrollHosts = (direction:number) => {
    const list = track.current;
    list?.scrollBy({left:direction * list.clientWidth * .8, behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
  };
  return (
    <aside className="machine-rail">
      <div className="rail-heading">
        <div>
          <div className="eyebrow">{t("已连接的设备")}</div>
          <h2>{t("我的主机")}</h2>
        </div>
        <RelayState connected={connected}/>
        <IconButton label={t("配对新主机")} onClick={onPair}><Plus size={17} /></IconButton>
      </div>
      {desktop && edges.overflow && <button className="buzhou-host-scroll" type="button" aria-label={t("向左查看更多主机")} disabled={edges.start} onClick={()=>scrollHosts(-1)}>‹</button>}
      <div ref={track} className="rail-track" aria-label={t("已配对主机")}>
        {machines.length === 0 ? (
          <button className="rail-empty" onClick={onPair} type="button">
            <span className="rail-node rail-node--empty"><Plus size={15} /></span>
            <strong>{t("连接第一台主机")}</strong>
            <small>Linux · macOS · Windows</small>
          </button>
        ) : onlineFirst(machines).map((machine) => {
          const live = machine.reachability === "live";
          const transportConnected = hasLiveTransport(machine);
          const warning = machine.compatibility !== "compatible";
          return (
            <button
              type="button"
              key={machine.id}
              className={`machine-link${selectedId === machine.id ? " machine-link--active" : ""}`}
              title={displayName(machine.name)}
              aria-pressed={selectedId === machine.id}
              onClick={() => onSelect(machine.id)}
            >
              <span className={`rail-node${transportConnected ? " rail-node--live" : ""}${live && (machine.capacity === "busy" || machine.capacity === "saturated") ? " rail-node--running" : ""}`}><Server size={15} /></span>
              <span className="machine-link__copy">
                <strong>{displayName(machine.name)}</strong>
                <small>{live ? machine.maintenance ? t("维护中 · 等待安全重启") : machine.capacity === "busy" || machine.capacity === "saturated" ? t("正在执行") : t("在线可用") : machine.reachability === "connecting" ? t("正在初始化") : machine.reachability === "reconciling" ? t("正在同步") : machine.reachability === "reconnecting" ? t("正在重连") : t("不可达 · {0}", timeAgo(machine.lastSeenAt))}</small>
              </span>
              {warning ? <AlertTriangle className="machine-warning" size={15} /> : <StatusDot tone={transportConnected ? "live" : "muted"} pulse={live && (machine.capacity === "busy" || machine.capacity === "saturated")} />}
            </button>
          );
        })}
      </div>
      {desktop && edges.overflow && <button className="buzhou-host-scroll" type="button" aria-label={t("向右查看更多主机")} disabled={edges.end} onClick={()=>scrollHosts(1)}>›</button>}
      <div className="rail-footer">
        <FleetStatus machines={machines} sessions={sessions} connected={connected} onSession={onSession} onMachine={onHost} utility={<ThemeSwitcher />} />
      </div>
    </aside>
  );
}

export function CompatibilityProfileCard({ machine, profile }: { machine: Machine; profile: CodexCompatibilityProfile }) {
  const compatible = machine.compatibility === "compatible";
  const pending = machine.compatibility === "unknown";
  const readOnly = machine.compatibility === "degraded_read_only";
  const tone = compatible ? "verified" : pending || readOnly ? "pending" : "blocked";
  const title = compatible ? t("当前运行版本兼容") : pending ? t("等待兼容验证") : readOnly ? t("当前运行时只读") : t("未通过兼容验证");
  const summary = compatible
    ? t("当前版本已通过对应协议验证，升级进度单独显示。")
    : machine.compatibilityReason ? systemText(machine.compatibilityReason) : pending ? t("等待主机上报运行版本与协议验证结果。") : t("请查看当前运行版本的验证依据。");
  const targetVerified = profile.validationStatus === "verified";
  const atTarget = compatible && targetVerified && matchesRuntimeTarget(machine, profile.managedCodexVersion, profile.schemaHash);
  const comparison = !targetVerified ? t("目标待验证") : atTarget ? t("已达目标") : machine.codexVersion === profile.managedCodexVersion ? t("协议待核验") : t("版本不同");
  const rollout = runtimeRollout(machine, profile.managedCodexVersion, profile.schemaHash, targetVerified);
  const [evidenceOpen, setEvidenceOpen] = useState(!compatible);
  useEffect(() => setEvidenceOpen(!compatible), [machine.id, compatible]);

  return (
    <section className={`compatibility-card compatibility-card--${tone}`} aria-label={t("Codex 兼容档案")}>
      <div className="compatibility-card__head">
        <span className="compatibility-card__seal">
          {compatible ? <ShieldCheck size={19} /> : <AlertTriangle size={18} />}
        </span>
        <div className="compatibility-card__copy">
          <div className="compatibility-card__title"><strong>{title}</strong></div>
          <p>{summary}</p>
        </div>
        <div className="compatibility-card__stamp">
          <span>{t("最近上报")}</span>
          <strong>{machine.lastSeenAt ? validationTime(machine.lastSeenAt) : t("未上报")}</strong>
        </div>
      </div>
      <div className="schema-trace" aria-label={t("当前运行与托管目标")}>
        <div className="schema-trace__endpoint">
          <span>{t("Agent 实际使用")}</span>
          <strong>Codex {machine.codexVersion}</strong>
        </div>
        <div className={`schema-trace__link schema-trace__link--${atTarget && compatible ? "match" : "pending"}`}>
          <span />
          {atTarget && compatible ? <Check size={14} /> : <ArrowRight size={14} />}
          <span />
          <small>{comparison}</small>
        </div>
        <div className="schema-trace__endpoint schema-trace__endpoint--target">
          <span>{t("托管目标")}</span>
          <strong>Codex {profile.managedCodexVersion}</strong>
        </div>
      </div>
      <div className={`compatibility-card__rollout${rollout.failed ? " compatibility-card__rollout--failed" : ""}`} aria-label={t("托管更新状态")}>
        <strong>{rollout.label}</strong>
        {rollout.error && <p>{systemText(rollout.error)}</p>}
        {machine.reachability !== "live" && <p>{t("主机离线，以上为最后上报状态，尚未确认当前版本。")}</p>}
        {machine.reachability === "live" && machine.codexProfile?.source !== "host" && !atTarget && <p>{t("可在主机设置中检查并更新；先更新连接服务，再在空闲时应用 Codex。")}</p>}
      </div>
      <p className="compatibility-card__runtime-note">
        {t("此处显示 AgentFleets 实际使用的 Codex。来源为宿主机时会直接使用本机程序；来源为托管时使用独立运行时，两者版本可以不同。")}</p>
      <details className="compatibility-evidence" open={evidenceOpen} onToggle={(event) => setEvidenceOpen(event.currentTarget.open)}>
        <summary>{t("查看验证依据")}<ChevronRight size={15} /></summary>
        <dl>
          <div><dt>{t("当前运行协议摘要")}</dt><dd><code>{machine.schemaHash || t("未上报")}</code></dd></div>
          <div><dt>{t("托管目标协议摘要")}</dt><dd><code>sha256:{normalizedSchemaHash(profile.schemaHash) || t("未发布")}</code></dd></div>
          <div><dt>{t("兼容验证规则")}</dt><dd>{t("按当前运行版本对应的已验证协议核验；与新目标版本不同不代表不兼容。")}</dd></div>
          <div><dt>{t("摘要说明")}</dt><dd>{t("这里是接口协议摘要，不是安装包文件校验结果。")}</dd></div>
          <div><dt>{t("托管目标档案")}</dt><dd><code>{profile.profileVersion}</code></dd></div>
          <div><dt>{t("托管目标验证时间")}</dt><dd>{targetVerified ? validationTime(profile.lastValidatedAt) : t("目标待验证")}</dd></div>
          <div><dt>{t("自动升级规则")}</dt><dd>{t("仅在新版本验证通过并晋升为托管目标后自动切换")}</dd></div>
        </dl>
      </details>
    </section>
  );
}

export function MachineSummaryHeader({ machine, onAliasChange, onConfigure, provider = "codex", onProviderChange, showUsage = true }: {
  showUsage?: boolean;
  onConfigure?: () => void;
  machine: Machine;
  onAliasChange: (alias: string | null) => Promise<void>;
  provider?: ProviderId;
  onProviderChange?: (provider: ProviderId) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(machine.displayAlias ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setEditing(false);
    setDraft(machine.displayAlias ?? "");
  }, [machine.id, machine.displayAlias]);

  async function saveAlias(event: FormEvent) {
    event.preventDefault();
    const alias = draft.trim();
    setBusy(true);
    try {
      await onAliasChange(alias && alias !== machine.hostname ? alias : null);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="machine-summary">
      <div className="machine-summary__identity">
        <span className="machine-os">{machine.os} · {machine.arch}</span>
        {editing ? (
          <form className="machine-alias-form" onSubmit={(event) => void saveAlias(event)}>
            <input aria-label={t("主机显示名称")} value={draft} maxLength={80} onChange={(event) => setDraft(event.target.value)} placeholder={displayName(machine.hostname)} autoFocus />
            <IconButton label={t("保存主机名称")} type="submit" disabled={busy}><Check size={15} /></IconButton>
            <IconButton label={t("取消修改")} disabled={busy} onClick={() => { setDraft(machine.displayAlias ?? ""); setEditing(false); }}><X size={15} /></IconButton>
          </form>
        ) : (
          <div className="machine-name-line">
            <h1 title={displayName(machine.name)}>{displayName(machine.name)}</h1>
            <IconButton label={t("修改主机显示名称")} onClick={() => setEditing(true)}><Pencil size={14} /></IconButton>
            {onProviderChange && <AgentPicker value={provider} claudeInstalled={machine.agentRuntimes?.claude?.installed === true} runtimes={machine.agentRuntimes} allowInstalledCatalogs onChange={onProviderChange} />}
            {onConfigure && <IconButton label={t("主机设置")} onClick={onConfigure}><Settings size={17} /></IconButton>}
          </div>
        )}
        {machine.displayAlias && <span className="machine-hostname">hostname · {displayName(machine.hostname)}</span>}
      </div>
      <div className="machine-summary__actions">
        {showUsage && <UsageButton scope="machine" id={machine.id} provider={provider}/>}
        <div className="machine-summary__facts"><span><GitBranch size={14} />{count(machine.discovery?.discoveredProjects ?? machine.projects.length, "个项目")} </span><span>{machine.reachability === "live" ? t("在线") : machine.reachability === "connecting" ? t("正在初始化") : machine.reachability === "reconciling" ? t("正在同步") : machine.reachability === "reconnecting" ? t("正在重连") : t("等待连接")}</span></div>
      </div>
    </section>
  );
}


function StatePill({ session, machine }: { session: FleetSession; machine?: Machine | undefined }) {
  const { state } = session;
  if (state.unknownFreeze) return <span className="state-pill state-pill--danger"><AlertTriangle size={13} />{t("结果待核验")}</span>;
  if (state.waitReason === "approval") return <span className="state-pill state-pill--warning"><KeyRound size={13} />{t("等待确认")}</span>;
  if (state.waitReason === "user_input") return <span className="state-pill state-pill--warning"><MessageSquareText size={13} />{t("等待回答")}</span>;
  if (state.currentTurn === "in_progress") return <span className="state-pill state-pill--live"><Activity size={13} />{t("执行中")}</span>;
  if (machine?.reachability === "connecting") return <span className="state-pill">{t("正在初始化")}</span>;
  if (machine?.reachability === "reconciling" && state.reachability === "unreachable") return <span className="state-pill">{t("正在同步")}</span>;
  if (state.reachability === "unreachable") return <span className="state-pill"><Unplug size={13} />{t("主机不可达")}</span>;
  if (state.threadRuntime === "idle") return <span className="state-pill"><CircleDot size={13} />{t("空闲")}</span>;
  return <span className="state-pill">{{ none: t("尚未开始"), in_progress: t("执行中"), completed: t("已完成"), interrupted: t("已停止"), failed: t("未完成"), unknown: t("状态待确认") }[state.currentTurn]}</span>;
}

export function SessionList({ sessions, projects, selectedId, machineId, onSelect, onCreate }: { sessions: FleetSession[]; projects: Project[]; selectedId?: string; machineId?: string; onSelect: (id: string) => void; onCreate: () => void }) {
  const visible = machineId ? sessions.filter((session) => session.machineId === machineId) : sessions;
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set());
  const [projectPage, setProjectPage] = useState(0);
  const selectedProjectId = selectedId === undefined
    ? undefined
    : sessions.find((session) => session.id === selectedId)?.projectId;
  const groups = useMemo(() => {
    const projectsById = new Map(projects.map((project) => [project.id, project]));
    const grouped = new Map<string, FleetSession[]>();
    for (const session of visible) grouped.set(session.projectId, [...(grouped.get(session.projectId) ?? []), session]);
    return [...grouped.entries()].map(([projectId, projectSessions]) => ({
      projectId,
      project: projectsById.get(projectId),
      sessions: projectSessions.sort((left, right) => Date.parse(right.lastActivityAt) - Date.parse(left.lastActivityAt)),
      latest: Math.max(...projectSessions.map((session) => Date.parse(session.lastActivityAt))),
    })).sort((left, right) => right.latest - left.latest);
  }, [projects, visible]);
  const totalProjectPages = Math.max(1, Math.ceil(groups.length / PROJECTS_PER_PAGE));
  const safeProjectPage = Math.min(projectPage, totalProjectPages - 1);
  const projectPageStart = safeProjectPage * PROJECTS_PER_PAGE;
  const pagedGroups = groups.slice(projectPageStart, projectPageStart + PROJECTS_PER_PAGE);
  const selectedProjectIndex = selectedProjectId === undefined
    ? -1
    : groups.findIndex((group) => group.projectId === selectedProjectId);
  useEffect(() => {
    setProjectPage(0);
    setExpandedProjects(new Set());
  }, [machineId]);
  useEffect(() => {
    if (projectPage < totalProjectPages) return;
    setProjectPage(totalProjectPages - 1);
  }, [projectPage, totalProjectPages]);
  useEffect(() => {
    if (selectedProjectId === undefined) return;
    setExpandedProjects((current) => {
      if (current.has(selectedProjectId)) return current;
      const next = new Set(current);
      next.add(selectedProjectId);
      return next;
    });
    if (selectedProjectIndex >= 0) setProjectPage(Math.floor(selectedProjectIndex / PROJECTS_PER_PAGE));
  }, [selectedId, selectedProjectId, selectedProjectIndex]);
  return (
    <section className="session-list-panel">
      <div className="section-heading">
        <div>

          <h2>{machineId ? t("项目与会话") : t("所有项目与会话")}</h2>
        </div>
        <button className="button button--quiet" type="button" onClick={onCreate}><Plus size={15} />{t("新会话")}</button>
      </div>
      {visible.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state__glyph"><MessageSquareText size={24} /></div>
          <h3>{t("还没有发现 Codex 会话")}</h3>
          <p>{t("主机配对成功后，Agent 会自动读取 Codex 会话并按项目归类；也可以立即创建一个新会话。")}</p>
          <button className="button button--primary" type="button" onClick={onCreate}>{t("创建会话")}</button>
        </div>
      ) : (
        <div className="project-session-list">
          {pagedGroups.map((group) => {
            const collapsed = !expandedProjects.has(group.projectId);
            const sessionListId = `project-sessions-${group.projectId}`;
            return (
              <section className={`project-session-group${collapsed ? " project-session-group--collapsed" : ""}`} key={group.projectId}>
                <button
                  type="button"
                  className="project-session-group__heading"
                  aria-expanded={!collapsed}
                  aria-controls={sessionListId}
                  onClick={() => setExpandedProjects((current) => {
                    const next = new Set(current);
                    if (next.has(group.projectId)) next.delete(group.projectId);
                    else next.add(group.projectId);
                    return next;
                  })}
                >
                  <span className="project-session-group__icon"><FolderGit2 size={16} /></span>
                  <span className="project-session-group__copy"><strong>{displayName(group.project?.alias ?? group.sessions[0]?.projectAlias ?? t("未知项目"))}</strong><span>{displayName(group.project?.pathHint ?? t("项目路径未上报"))}</span></span>
                  {group.project?.gitBranch && <span className="project-branch"><GitBranch size={11} />{group.project.gitBranch}</span>}
                  <span className="project-session-count">{count(group.sessions.length, "个会话")} </span>
                  <ChevronRight className="project-session-toggle" size={17} aria-hidden="true" />
                </button>
                {!collapsed && <div className="session-list" id={sessionListId}>
                  {group.sessions.map((session) => (
                    <button type="button" key={session.id} className={`session-row${selectedId === session.id ? " session-row--active" : ""}`} onClick={() => onSelect(session.id)}>
                      <div className="session-row__top">
                        <strong>{displayName(session.title)}</strong>
                        <span className="session-time">{timeAgo(session.lastActivityAt)}</span>
                      </div>
                      <div className="session-row__meta"><span>{displayName(session.machineName)}</span><span>·</span><span className="mono">{shortId(session.nativeThreadId)}</span></div>
                      <div className="session-row__bottom"><StatePill session={session} /><span className={`history-mark history-mark--${session.state.history}`}>{session.state.history.replace("_", " ")}</span><SessionOwnershipBadge ownership={session.state.ownership} /></div>
                      <ChevronRight className="row-chevron" size={17} />
                    </button>
                  ))}
                </div>}
              </section>
            );
          })}
          {totalProjectPages > 1 && (
            <nav className="project-pagination" aria-label={t("项目分页")}>
              <span className="project-pagination__range">
                {projectPageStart + 1}–{Math.min(projectPageStart + PROJECTS_PER_PAGE, groups.length)} / {count(groups.length, "个项目")} </span>
              <span className="project-pagination__actions">
                <button type="button" aria-label={t("上一页")} disabled={safeProjectPage === 0} onClick={() => setProjectPage((page) => Math.max(0, page - 1))}><ChevronLeft size={16} /></button>
                {pageItems(safeProjectPage + 1, totalProjectPages).map((item, index) => item === "ellipsis"
                  ? <span className="project-pagination__ellipsis" key={`ellipsis-${index}`} aria-hidden="true">…</span>
                  : <button type="button" className="project-pagination__number" key={item} aria-current={item === safeProjectPage + 1 ? "page" : undefined} aria-label={t("第 {0} 页", item)} onClick={() => setProjectPage(item - 1)}>{item}</button>)}
                <button type="button" aria-label={t("下一页")} disabled={safeProjectPage >= totalProjectPages - 1} onClick={() => setProjectPage((page) => Math.min(totalProjectPages - 1, page + 1))}><ChevronRight size={16} /></button>
              </span>
            </nav>
          )}
        </div>
      )}
    </section>
  );
}

function EventIcon({ event }: { event: TimelineEvent }) {
  if (event.type.includes("diff") || event.diff) return <FileDiff size={15} />;
  if (event.type.includes("command")) return <TerminalSquare size={15} />;
  if (event.type.includes("approval")) return <KeyRound size={15} />;
  if (event.actor === "agent") return <Code2 size={15} />;
  if (event.actor === "user") return <MessageSquareText size={15} />;
  return <Activity size={15} />;
}

export const Timeline = memo(function Timeline({ events, sessionId, provider, targetEventId, deferOlder = false }: {
  events: TimelineEvent[]; sessionId: string; provider?: string; targetEventId?: string; deferOlder?: boolean;
}) {
  const language = useLocale();
  const clock = useMemo(() => new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit" }), [language]);
  if (events.length === 0) return <div className="timeline-empty"><Clock3 size={19} />{t("发送消息后，{0} 的回复和操作进度会显示在这里。", agentName(provider))}</div>;
  return <div className="timeline">{events.map((event, index) => <TimelineRow key={event.id}
    event={event} sessionId={sessionId} provider={provider} clock={clock} target={event.id === targetEventId}
    defer={deferOlder && !targetEventId && index < events.length - 40} />)}</div>;
});

const TimelineRow = memo(function TimelineRow({ event, sessionId, provider, clock, target, defer }: {
  event: TimelineEvent; sessionId: string; provider?: string; clock: Intl.DateTimeFormat; target: boolean; defer: boolean;
}) {
  const handoff = useContext(HandoffContext);
  const windowed = useTimelineWindow(defer && !event.diagnosticGroup && event.payloadState !== "deleted" &&
    !event.images?.length && event.itemType !== "imageGeneration" && !event.type.endsWith(".delta") &&
    Boolean((event.actor === "agent" && event.body) || event.command || event.output));
  const className = `timeline-event timeline-event--${event.actor ?? "system"}`;
  if (windowed.height !== undefined) return <article ref={windowed.ref} className={className} data-scroll-anchor={event.id}
    data-windowed="" style={{ height: windowed.height, boxSizing: "border-box", overflow: "clip" }}>
    <span className="timeline-window-text">{event.title} {event.body} {event.command} {event.output}</span>
  </article>;
  const timestamp = Date.parse(event.occurredAt);
  const time = Number.isFinite(timestamp) ? clock.format(timestamp) : "";
  const group = event.diagnosticGroup;
  if (group) return <article className="timeline-event timeline-event--system" data-scroll-anchor={event.id}
    data-diagnostic-first={event.sessionSeq} data-diagnostic-last={group.lastSeq}>
    <span className="timeline-event__node"><EventIcon event={event} /></span>
    <details className="timeline-diagnostics">
      <summary><strong>{event.title} ({(group.lines.length + group.unreported).toLocaleString(locale())})</strong><time>{time}</time></summary>
      <ul>{group.lines.map((line, index) => <li key={index}>{line}</li>)}
        {group.unreported > 0 && <li>{t("未记录")} ({group.unreported.toLocaleString(locale())})</li>}
      </ul>
    </details>
  </article>;
  const deleted = event.payloadState === "deleted";
  const generatedImage = event.itemType === "imageGeneration";
  const markdown = !deleted && !generatedImage && event.actor === "agent" && event.body;
  return <article ref={windowed.ref} onClickCapture={windowed.retainControls} className={className} data-search-hit={target || undefined} data-scroll-anchor={event.id}>
    <span className="timeline-event__node"><EventIcon event={event} /></span>
    <div className="timeline-event__head">
      <strong>{displayName((event.title === "Codex" ? agentName(provider) : systemText(event.title?.replace(/^Codex/, agentName(provider)))) || (event.actor === "user" ? t("你") : event.actor === "agent" ? agentName(provider) : event.type))}</strong>
      {event.localSendStatus && <small role="status">{event.localSendStatus}</small>}
      <time>{time}</time>
      {handoff && markdown && event.itemType === "agentMessage" && <button type="button" className="icon-button handoff-trigger" aria-label={t("转交任务")} title={t("转交给其他智能体会话")} onClick={() => handoff(event.body!)}><Send size={14} /></button>}
      {event.type === "turn.completed" && <TurnUsage tokens={event.turnTokens} cacheHitRate={event.turnCacheHitRate} />}
    </div>
    {deleted ? <p className="deleted-copy">{t("正文已按保留策略删除")}</p> : generatedImage ? <GeneratedImage event={event} /> : markdown ?
      <div className={defer && typeof IntersectionObserver === "undefined" ? "timeline-deferred-body" : undefined}><MarkdownMessage body={markdown} sessionId={sessionId} streaming={event.type === "agent_message.delta"} /></div>
      : event.body ? event.actor === "user" ? <UserMessage body={event.body} /> : <p>{event.body}</p> : null}
    {!deleted && !generatedImage && Boolean(event.images?.length) && <MessageImages images={event.images!} />}
    {!deleted && (event.command || event.output) && <div className={defer && typeof IntersectionObserver === "undefined" ? "timeline-deferred-body" : undefined}><CommandExecution command={event.command} output={event.output} /></div>}
    {event.diff && <div className="diff-summary"><FileDiff size={14} />{count(event.diff.files, "个文件")} <b>+{event.diff.additions}</b> <i>−{event.diff.deletions}</i></div>}
  </article>;
});

export function ApprovalCard({ approval, provider, onDecide, busy, delayed }: { delayed?:boolean; approval: Approval; provider?: string; onDecide: (decision: "accept" | "decline") => void; busy: boolean }) {
  return (
    <section className={`approval-card approval-card--${approval.risk}`}>
      <div className="approval-card__head">
        <span className="approval-icon"><KeyRound size={18} /></span>
        <div><div className="eyebrow">{t("{0} 需要你确认", agentName(provider))}</div><h3>{approval.summary}</h3></div>
        <span className={`risk-label risk-label--${approval.risk}`}>{approval.risk === "high" ? t("高风险") : approval.risk === "medium" ? t("需确认") : t("低风险")}</span>
      </div>
      <dl className="approval-context">
        <div><dt>{t("主机 / 项目")}</dt><dd>{displayName(approval.machineName)} / {displayName(approval.projectAlias)}</dd></div>
        <div><dt>{t("工作目录")}</dt><dd title={approval.cwd}>{approval.cwd}</dd></div>
        <div><dt>{t("操作范围")}</dt><dd>{approval.planExit ? t("退出计划阶段，允许按计划修改文件和执行命令") : approval.grantScope === "turn" ? t("授权持续到本轮任务结束") : t("本次请求所列操作")}{t("，不更改主机默认权限")}</dd></div>
        {approval.networkTarget && <div><dt>{t("联网目标")}</dt><dd>{approval.networkTarget}</dd></div>}
        {!!approval.paths?.length && <div><dt>{t("访问路径")}</dt><dd>{approval.paths.join("、")}</dd></div>}
      </dl>
      {approval.planExit && <p>{t("选择计划模式不会直接授权开发。仅在你批准下方计划后，才进入执行阶段；自动审核也不会代替这次确认。")}</p>}
      {approval.planExit?.plan && <details><summary>{t("查看待批准的计划")}</summary><MarkdownMessage body={approval.planExit.plan} sessionId={approval.logicalSessionId} /></details>}
      {approval.command && <pre className="command-block"><span>$</span> {approval.command}</pre>}
      {approval.additionalPermissions && <pre className="command-block">{approval.additionalPermissions}</pre>}
      <div className="approval-actions">
        <button className="button button--danger-quiet" type="button" disabled={busy} onClick={() => onDecide("decline")}><X size={16} />{approval.planExit ? t("暂不执行，继续计划") : t("拒绝")}</button>
        <button className="button button--primary" type="button" disabled={busy} onClick={() => onDecide("accept")}><Check size={16} />{approval.planExit ? t("批准计划并开始执行") : approval.grantScope === "turn" ? t("仅本轮允许") : t("仅本次允许")}</button>
      </div>
      <p className="approval-foot">{delayed?t("此工具审批等待 5 秒后自动允许一次"):approval.planExit ? t("这是开始执行计划的授权，不是单次工具放行；后续工具仍受本轮权限和原生规则约束。") : t("只允许本次请求，不会保存长期放行规则。需要持续联网或部署，可在主机、项目或会话的执行权限中配置。")}</p>
    </section>
  );
}

type TurnAdditions = {
  outputSchema?: Record<string, unknown>;
  attachmentRefs?: string[];
  references?: Array<{ id: string; version: string }>;
  plugins?: Array<{ pluginId: string; pluginName: string }>;
  goal?: string;
};

export function SessionInspector({ onOpenSwarm, onOpenConclusions, onSearchSessions, searchVisit = 0, searchEventId, onReturnToLatest, machine, onOpenSession, detail, sendPreview, loading, onBrowseSessions, catalogExpanded, draftOwner, referenceCandidates = [], onLoadHistory, historyLoading, onRefresh, onClaim, onReleaseManagement,  onSend, onQueue, onSteer, onCancelQueued, onCancel, onApproval, onClose, onNewSession, onSchedule }: { onOpenSwarm?: (id:string)=>void; onOpenConclusions?: (id:string)=>void; onSearchSessions?: (query: string) => void; machine?: Machine; onOpenSession?: (id: string) => void;
  searchVisit?: number;
  searchEventId?: string;
  onReturnToLatest?: () => void;
  detail?: SessionDetail;
  sendPreview?: SendPreview;
  loading: boolean;
  draftOwner?: string;
  referenceCandidates?: FleetSession[];
  onBrowseSessions?: () => void;
  catalogExpanded?: boolean;
  onLoadHistory?: () => void;
  historyLoading?: boolean;
  onRefresh: () => void | Promise<void>;
  onClaim: () => Promise<void>;
  onContinueManaged: () => Promise<void>;
  onReleaseManagement: () => Promise<void>;
  onSend: (prompt: string, settings?: TurnSettings, images?: string[], additions?: TurnAdditions) => Promise<void>;
  onQueue: (prompt: string, settings?: TurnSettings, images?: string[], additions?: TurnAdditions) => Promise<void>;
  onSteer: (prompt: string, images?: string[], additions?: TurnAdditions) => Promise<void>;
  onCancelQueued: (queueItemId: string) => Promise<void>;
  onCancel: () => Promise<void>;
  onApproval: (decision: "accept" | "decline") => Promise<void>;
  onSchedule?: () => void;
  onClose?: () => void;
  onNewSession?: () => void;
}) {
  const buzhouDesktop = useBuzhoushanDesktop();
  useSessionSyncRefresh(detail,onRefresh);
  const [voiceActive, setVoiceActive] = useState(false);
  const [prompt, setPrompt] = useSessionDraft(draftOwner ?? "preview", detail?.session.id);
  const [completionFocused, setCompletionFocused] = useState(false);
  const writingSettings = useCompletionPreferences(draftOwner ?? "preview", detail?.session.id, Boolean(detail));
  const [completionPreferences] = writingSettings;
  const writingMemory = useWritingMemory(draftOwner ?? "preview", completionFocused ? detail?.session.id : undefined, detail?.events.at(-1)?.id);
  const [aiResult, setAIResult] = useState<{session:string;draft:string;suggestions:string[]}>();
  const [aiBusy, setAIBusy] = useState(false);
  const [aiMessage, setAIMessage] = useState("");
  const aiRequest = useRef<AbortController | null>(null);
  useEffect(() => { aiRequest.current?.abort(); setAIBusy(false); setAIResult(undefined); setAIMessage(""); }, [prompt, draftOwner, detail?.session.id, completionPreferences.suggestions]);
  useEffect(() => () => aiRequest.current?.abort(), []);
  const imageDraft = useImageDraft(draftOwner ?? "preview", detail?.session.id);
  const fileDraft = useFileDraft(detail?.session.id);
  const [selectedPlugins, setSelectedPlugins] = useState<Array<{ pluginId: string; pluginName: string }>>([]);
  const [outputSchemaDraft, setOutputSchemaDraft] = useSessionDraft(draftOwner ?? "preview", detail?.session.id, "output-schema");
  const [goal, setGoal] = useSessionDraft(draftOwner ?? "preview", detail?.session.id, "goal");
  type ReferenceCard = { key: string; sourceId: string; identity?: SessionReferenceIdentity; error?: string };
  const [referenceCards, setReferenceCards] = useState<ReferenceCard[]>([]);
  const [referencePicker, setReferencePicker] = useState(false);
  const [referenceSearch, setReferenceSearch] = useState("");
  const [referencePage, setReferencePage] = useState(1);
  const [referenceCursors, setReferenceCursors] = useState<Array<string | null>>([null]);
  const [referenceItems, setReferenceItems] = useState<FleetSession[]>([]);
  const [referenceTotal, setReferenceTotal] = useState(0);
  const [referenceNextCursor, setReferenceNextCursor] = useState<string | null>(null);
  const [referenceLoading, setReferenceLoading] = useState(false);
  const [referenceError, setReferenceError] = useState("");
  const [referenceLink, setReferenceLink] = useState("");
  const [referenceLinkError, setReferenceLinkError] = useState("");
  const referencePickerRef = useRef<HTMLDivElement | null>(null);
  const referenceListRef = useRef<HTMLDivElement | null>(null);
  const referencePages = Math.max(1, Math.ceil(referenceTotal / 10));
  const referenceSources = useRef(new Set<string>());
  const referenceControllers = useRef(new Map<string, AbortController>());
  const referenceActive = useRef(new Set<string>());
  useEffect(() => {
    const controllers = referenceControllers.current;
    const active = referenceActive.current;
    setReferenceCards([]);
    setReferencePicker(false);
    return () => { for (const controller of controllers.values()) controller.abort(); controllers.clear(); active.clear(); referenceSources.current.clear(); };
  }, [detail?.session.id]);
  useEffect(() => {
    if (!referencePicker) return;
    const dismiss = (event: PointerEvent) => { if (!referencePickerRef.current?.contains(event.target as Node)) setReferencePicker(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setReferencePicker(false); };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [referencePicker]);
  useEffect(() => {
    if (!referencePicker) return;
    const controller = new AbortController();
    setReferenceLoading(true); setReferenceError(""); setReferenceItems([]); setReferenceTotal(0); setReferenceNextCursor(null);
    const timer = window.setTimeout(() => {
      void api.sessions({ q: referenceSearch.trim() || undefined, cursor: referenceCursors[referencePage - 1], limit: 10 }, controller.signal)
        .then(page => { if (!controller.signal.aborted) { setReferenceItems(page.items); setReferenceTotal(page.total ?? page.items.length); setReferenceNextCursor(page.nextCursor); } })
        .catch(error => { if (!controller.signal.aborted) setReferenceError(errorMessage(error)); })
        .finally(() => { if (!controller.signal.aborted) setReferenceLoading(false); });
    }, referenceSearch ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [referencePicker, referenceSearch, referencePage, referenceCursors]);
  async function addReference(sourceId: string) {
    if (referenceSources.current.has(sourceId)) return;
    if (referenceSources.current.size >= 2) { setCommandMessage(t("一次最多引用两个会话")); return; }
    referenceSources.current.add(sourceId);
    const key = crypto.randomUUID();
    const controller = new AbortController();
    referenceControllers.current.set(key, controller);
    referenceActive.current.add(key);
    setReferenceCards(current => [...current, { key, sourceId }]);
    try {
      const identity = await api.sessionReferenceIdentity(sourceId, controller.signal);
      if (referenceActive.current.has(key) && !controller.signal.aborted) setReferenceCards(current => current.map(card => card.key === key ? { ...card, identity } : card));
    } catch (error) {
      if (referenceActive.current.has(key) && !controller.signal.aborted) setReferenceCards(current => current.map(card => card.key === key ? { ...card, error: errorMessage(error) } : card));
    } finally { referenceControllers.current.delete(key); }
  }
  function removeReference(key: string) {
    referenceActive.current.delete(key);
    referenceControllers.current.get(key)?.abort();
    const card = referenceCards.find(item => item.key === key);
    if (card) referenceSources.current.delete(card.sourceId);
    setReferenceCards(current => current.filter(item => item.key !== key));
  }
  function retryReference(key: string) {
    const card = referenceCards.find(item => item.key === key);
    if (!card) return;
    removeReference(key);
    // Let the deleted card leave state before adding a replacement.
    window.setTimeout(() => void addReference(card.sourceId), 0);
  }
  function addReferenceLink(value = referenceLink) {
    const sourceId = referenceIdFromText(value, window.location.origin);
    if (!sourceId) { setReferenceLinkError(t("请输入本站的会话链接")); return; }
    setReferenceLink("");
    setReferenceLinkError("");
    setReferencePicker(false);
    void addReference(sourceId);
  }
  function changeReferencePage(page: number) {
    if (page > referencePage && referenceNextCursor) setReferenceCursors(current => [...current.slice(0, referencePage), referenceNextCursor]);
    setReferencePage(page);
    if (referenceListRef.current) referenceListRef.current.scrollTop = 0;
  }

  const [configuration, setConfiguration] = useState<ConfigurationRequest>();
  const [workspaceShortcut, setWorkspaceShortcut] = useState<WorkspaceShortcut & { sessionId: string }>();
  const goalInput = useRef<HTMLInputElement>(null);
  const [runtimeChoice, setRuntimeChoice] = useState<RuntimeChoice>();
  const claudePrefs=useClaudePreferences(detail?.session.provider === "claude" ? detail.session.id : undefined,detail?.session.sessionSeq);
  const grokPrefs=useGrokPreferences(detail?.session.provider === "grok" ? detail.session.id : undefined, detail?.session.sessionSeq);
  const antigravityRuntime=machine?.agentRuntimes?.antigravity;
  const antigravityPrefs=useAntigravityPreferences((detail?.session.provider === "antigravity"||detail?.session.provider === "devin") ? detail.session.id : undefined,detail?.session.sessionSeq,detail?.session.provider=== "devin"?"devin":"antigravity",detail?.session.provider==="antigravity" && !detail.session.nativeThreadId && (antigravityRuntime?.modelCatalogReadAt ?? antigravityRuntime?.capabilities.models === true));
  const claudePlan=claudePrefs.settings.mode === "plan";
  const [claudeSettingsOpen,setClaudeSettingsOpen]=useState(0);
  const [grokSettingsOpen,setGrokSettingsOpen]=useState(0);
  const [modeSettingsRevision, setModeSettingsRevision] = useState(0);
  const [runtimeSummary, setRuntimeSummary] = useState<RuntimeSummary>();
  const [commandMessage, setCommandMessage] = useState("");
  const [handoff, setHandoff] = useState<{ sessionId: string; body: string }>();
  const sourceSessionId = detail?.session.id;
  const openHandoff = useCallback((body: string) => {
    if (sourceSessionId) setHandoff({ sessionId: sourceSessionId, body });
  }, [sourceSessionId]);
  useEffect(() => { setHandoff(current => current?.sessionId === sourceSessionId ? current : undefined); }, [sourceSessionId]);
  const [rawView, setRawView] = useState(false);
  const [nativeRequest, setNativeRequest] = useState<{ sessionId: string; action: NativeOperation; args: string; nonce: number }>();
  const [inspectionRequest, setInspectionRequest] = useState<{ sessionId: string; section: string; nonce: number }>();
  const settings = runtimeChoice?.sessionId === detail?.session.id ? runtimeChoice?.settings : undefined;
  const [taskBusy, setBusy] = useState(false);
  const [commandSaving,setCommandSaving]=useState(false);
  const busy=taskBusy||commandSaving;
  const [settingsEditing,setSettingsEditing]=useState(false);
  const [releaseConfirming, setReleaseConfirming] = useState(false);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const commandPalette=useRef<CommandPaletteHandle>(null);
  const [codexQuick,setCodexQuick]=useState<{sessionId:string;commands:ComposerCommand[]}>();
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const addMenu = useRef<HTMLDetailsElement>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [completionCaret, setCompletionCaret] = useState(0);
  const [activeCompletion, setActiveCompletion] = useState(0);
  const [dismissedCompletion, setDismissedCompletion] = useState("");
  const [composingPrompt, setComposingPrompt] = useState(false);
  const [completionSelectionEnd, setCompletionSelectionEnd] = useState(0);
  const closeAddMenu = () => {
    if (addMenu.current) addMenu.current.open = false;
    setAddMenuOpen(false);
  };
  const closeAddMenuAfterTouchChoice = () => {
    if (window.matchMedia?.("(max-width: 900px), (pointer: coarse)").matches) closeAddMenu();
  };
  const completionKey = `${prompt}\u0000${completionCaret}`;
  const completionVisible = !loading && !busy && completionFocused && !composingPrompt && completionSelectionEnd === completionCaret && dismissedCompletion !== completionKey;
  const chineseSuggestions = useChineseNLP(draftOwner ?? "preview", detail?.session.id, prompt, completionVisible && completionCaret === prompt.length && completionPreferences.suggestions && completionPreferences.nlp);
  const [completionEngine, setCompletionEngine] = useState(() => cachedCompletions);
  useEffect(() => {
    if (!completionFocused || completionEngine) return;
    let mounted = true;
    void import("./lib/prompt-completions").then(engine => { cachedCompletions = engine; if (mounted) setCompletionEngine(engine); }).catch(() => {});
    return () => { mounted = false; };
  }, [completionFocused, completionEngine]);
  const completions = useMemo(() => {
    if (!completionVisible || !completionEngine) return [];
    const { pluginCompletions, promptCompletions } = completionEngine;
    const plugins = pluginCompletions(prompt, completionCaret, detail?.session.plugins, selectedPlugins);
    if (plugins) return plugins;
    return mergeWritingSuggestions(promptCompletions(prompt, completionCaret, 10, writingMemory.value?.entries).filter(item => item.kind === "term" ? completionPreferences.terms : completionPreferences.suggestions), chineseSuggestions);
  }, [completionEngine, completionVisible, completionCaret, prompt, completionPreferences.terms, completionPreferences.suggestions, writingMemory.value, chineseSuggestions, detail?.session.plugins, selectedPlugins]);
  useAutoSizeTextarea(textArea, prompt, `${detail?.session.id ?? ""}:${loading}`);
  const lastSessionId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const nextId = detail?.session.id;
    if (!nextId || nextId === lastSessionId.current) return;
    lastSessionId.current = nextId;
    setConfiguration(undefined); setReleaseConfirming(false); setRawView(false); setCommandMessage(""); setSelectedPlugins([]); setClaudeSettingsOpen(0); setGrokSettingsOpen(0);
  }, [detail?.session.id, draftOwner]);
  useEffect(() => { setWorkspaceShortcut(undefined); }, [detail?.session.id]);
  useEffect(() => { setActiveCompletion(0); }, [completionKey, completionPreferences.terms, completionPreferences.suggestions]);
  useEffect(() => { setActiveCompletion(current => Math.min(current, Math.max(0, completions.length - 1))); }, [completions.length]);
  useEffect(() => { setCompletionFocused(false); setComposingPrompt(false); setCompletionCaret(0); setCompletionSelectionEnd(0); }, [detail?.session.id, draftOwner, loading]);
  useEffect(() => {
    if (!addMenuOpen) return;
    const dismissOutside = (event: PointerEvent) => { if (!addMenu.current?.contains(event.target as Node)) setAddMenuOpen(false); };
    const dismissWithKeyboard = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setAddMenuOpen(false);
      addMenu.current?.querySelector<HTMLElement>("summary")?.focus();
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissWithKeyboard);
    return () => { document.removeEventListener("pointerdown", dismissOutside); document.removeEventListener("keydown", dismissWithKeyboard); };
  }, [addMenuOpen]);

  function acceptCompletion(completion: PromptCompletion) {
    if (completion.memoryId && detail) void api.acceptWritingEntry(detail.session.id, completion.memoryId).catch(() => undefined);
    if (completion.plugin) setSelectedPlugins(current => current.some(item => item.pluginId === completion.plugin!.pluginId) ? current : [...current, completion.plugin!]);
    if (!completionEngine) return;
    const next = completionEngine.applyPromptCompletion(prompt, completion);
    setPrompt(next.value);
    setCompletionCaret(next.caret);
    setCompletionSelectionEnd(next.caret);
    setDismissedCompletion(`${next.value}\u0000${next.caret}`);
    requestAnimationFrame(() => {
      const input = textArea.current;
      if (input?.value === next.value) {
        input.focus();
        input.setSelectionRange(next.caret, next.caret);
      }
    });
  }

  // Typing and command-receipt updates do not change the conversation projection.
  const rawEvents = useMemo(() => rawView ? (detail?.events ?? []).filter(event => event.payloadState !== "deleted" && event.body) : [], [detail?.events, rawView]);
  const language = locale();
  const projectTimeline = useMemo(() => createTimelineProjection(conversationTimelineItems), [detail?.session.id, language]);
  const projectedEvents = useMemo(() => projectTimeline(detail?.events ?? []), [projectTimeline, detail?.events]);
  const previewSeq = detail?.session.sessionSeq;
  const previewState = useMemo(() => sendPreview && detail ? sendPreviewState(sendPreview, detail) : undefined, [sendPreview, detail]);
  const visibleEvents = useMemo(() => {
    if (!sendPreview || !previewState || previewState.resolved || previewSeq === undefined) return projectedEvents;
    return [...projectedEvents, {
      id: `local-send-${sendPreview.mutationId}`,
      sessionSeq: previewSeq,
      type: "local.user.send",
      itemType: "userMessage",
      actor: "user",
      body: sendPreview.prompt,
      occurredAt: sendPreview.occurredAt,
      localSendStatus: previewState.receipt ? receiptStatus(previewState.receipt).label : t("正在发送"),
    } satisfies TimelineEvent];
  }, [projectedEvents, sendPreview, previewState, previewSeq, language]);
  const conversationEvents = useMemo(() => visibleEvents.filter(isConversationEvent), [visibleEvents]);

  if (loading && (!buzhouDesktop || !detail)) return <aside className="inspector inspector--loading"><IconButton label={t("关闭会话详情")} className="inspector-back" onClick={onClose}><ChevronLeft size={22} /></IconButton><LoaderCircle className="spin" size={22} /><span>{t("正在读取会话")}</span></aside>;
  if (!detail) return <aside className="inspector inspector--empty"><MonitorDot size={27} /><h2>{onBrowseSessions ? <button type="button" className="buzhou-empty-select" aria-expanded={catalogExpanded} aria-controls="workbench-catalog" onClick={onBrowseSessions}>{t("选择一个会话")}</button> : t("选择一个会话")}</h2><p>{t("打开已有会话，或新建会话开始。")}</p></aside>;

  const { session, approval } = detail;
  const waitingForChoice = (session.provider ?? "codex") === "codex" && approval?.type === "user_input" &&
    approval.status === "pending";
  const lease = session.controlLease;
  const managed = session.state.ownership === "agentfleet_owned";
  const pendingCommand = (detail.commands ?? []).some(commandPending);
  const recoverySessionId=session.actions?.start?.recoverySessionId;
  const needsRecovery=session.state.unknownFreeze || (detail.commands??[]).some(c=>c.state==="unknown") || detail.queue.some(q=>q.state==="unknown");
  const canClaim = !pendingCommand && (session.actions?.claim?.allowed ?? (session.state.ownership === "claimable" && session.state.threadRuntime === "idle" && session.state.reachability === "live" && !session.state.unknownFreeze));
  const queueBusy = detail.queue.some((item) => item.state === "queued" || item.state === "dispatching" || item.state === "unknown");
  const canReleaseManagement = !pendingCommand && (session.actions?.release?.allowed ?? Boolean(detail.releaseManagementSupported && session.nativeThreadId && detail.writable && (!lease || lease.isMine) && session.state.threadRuntime === "idle" && !session.activeTurnId && approval?.status !== "pending" && !queueBusy && !session.state.unknownFreeze));
  const hasActiveTurn = Boolean(session.activeTurnId);
  const canSend = !hasActiveTurn && !pendingCommand && (session.actions?.start?.allowed ?? Boolean(detail.writable && (!lease || lease.isMine) && session.state.threadRuntime === "idle" && !session.state.unknownFreeze));
  const canCancel = !pendingCommand && (session.actions?.cancel?.allowed ?? Boolean(detail.writable && (!lease || lease.isMine) && session.state.currentTurn === "in_progress" && session.activeTurnId));
  // The command endpoint can wait for a routine sync, then validate the original turn.
  const waitingForTurnSync = managed && !needsRecovery && !machine?.maintenance &&
    session.state.reachability === "reconciling" && (detail.runtimeSyncUntil ?? 0) > Date.now() &&
    detail.writeBlockedReason === t("等待主机恢复在线并完成对账") && session.state.currentTurn === "in_progress" && hasActiveTurn;
  const mayWaitForSync = (action: "queue" | "steer") => waitingForTurnSync &&
    ["MACHINE_OFFLINE", "SESSION_RECONCILING"].includes(session.actions?.[action]?.reasonCode ?? "");
  const queueAfterSync = mayWaitForSync("queue");
  const steerAfterSync = mayWaitForSync("steer");
  const supportsSteer = (session.provider ?? "codex") === "codex" || session.actions?.steer?.allowed === true || steerAfterSync;
  const canQueueOrSteer = session.actions?.queue?.reasonCode !== "MACHINE_DRAINING" && Boolean(detail.writable && session.state.reachability === "live" && session.state.currentTurn === "in_progress" && session.activeTurnId);
  const connectionHint = sessionConnectionHint(detail);
  const composerHint = (queueAfterSync || steerAfterSync) ? t("提交后等待同步，轮次变化时保留草稿") : connectionHint && (!detail.writeBlockedReason || detail.writeBlockedReason === t("等待主机恢复在线并完成对账")) ? connectionHint : detail.writeBlockedReason;
  const provider = session.provider ?? "codex";
  const worktree = Boolean(session.projectPath && session.projectRepoRoot && session.projectPath !== session.projectRepoRoot);
  const slashCommand = parseComposerCommand(prompt) ?? parseCodexCommand(prompt);
  const manageUnavailable = session.actions?.manage?.allowed ? undefined : session.actions?.manage?.message ?? t("当前会话无法使用项目工具");
  const diffUnavailable = worktree
    ? session.state.reachability === "live" ? undefined : t("等待主机恢复在线并完成对账")
    : manageUnavailable;
  let outputSchema: Record<string, unknown> | undefined;
  let outputSchemaError = false;
  if ((session.provider ?? "codex") === "codex" && outputSchemaDraft.trim()) { try { outputSchema = parseOutputSchema(JSON.parse(outputSchemaDraft)); } catch { outputSchemaError = true; } }
  const additions: TurnAdditions | undefined = fileDraft.files.length || selectedPlugins.length || goal.trim() || referenceCards.length || outputSchema ? { ...(outputSchema ? { outputSchema } : {}), ...(fileDraft.files.length ? { attachmentRefs: fileDraft.files.map(file => file.uploadId!) } : {}), ...(referenceCards.length ? { references: referenceCards.filter(card => card.identity).map(card => ({ id: card.sourceId, version: card.identity!.version })) } : {}), ...(selectedPlugins.length ? { plugins: selectedPlugins } : {}), ...(goal.trim() ? { goal: goal.trim() } : {}) } : undefined;
  const referencesBlocked = referenceCards.some(card => card.error || !card.identity) || (referenceCards.length > 0 && !prompt.trim());
  const sendText = () => prompt.trim();
  const hasInput = Boolean(prompt.trim() || imageDraft.images.length || fileDraft.files.length || selectedPlugins.length);
  const imageBlocked = imageDraft.processing || fileDraft.blocked || (imageDraft.images.length > 0 && (!session.imageInputSupported || Boolean(slashCommand))) || (fileDraft.files.length > 0 && (!session.fileInputSupported || Boolean(slashCommand)));
  const sendSettings = session.provider === "claude" && claudePrefs.ready && session.collaborationModes?.includes("plan") ? claudePrefs.settings : session.provider === "grok" ? grokTurnSettings(grokPrefs) : undefined;
  const pendingAntigravitySettings = session.provider === "antigravity" && settingsEditing;
  const modeBlocked = pendingAntigravitySettings || (session.provider === "claude" && !claudePrefs.ready) || (session.provider === "grok" && !grokPrefs.ready);
  const modeHint = pendingAntigravitySettings ? t("请先保存或取消会话配置中的修改") : session.provider === "grok" ? t("请先读取 Grok 会话配置") : t("计划模式需要先确认模型配置");
  const needsImageSteerUpdate = session.provider === "antigravity" && (canQueueOrSteer || steerAfterSync) && supportsSteer && imageDraft.images.length > 0 && !versionAtLeast(machine?.agentVersion, "0.30.195");
  const inputStatusHint = waitingForChoice ? t("等待回答") : modeBlocked ? modeHint : referencesBlocked ? t("请写明任务并等待引用核验；失败时重试或删除卡片") : needsImageSteerUpdate ? t("带图追加需要更新主机连接服务。也可以将文字和图片一起加入队列。") : composerHint;

  async function runSlash(name: string, args = "") {
    setCommandMessage("");
    const command = codexCommands.find((item) => item.name === name);
    if (!command) { setCommandMessage(t("/{0} 未识别，未向宿主机发送。", name)); return; }
    if (command.action === "pending" || command.action === "terminal") { setCommandMessage(t("/{0} · {1}：{2} 未向宿主机发送。", name, coverageLabels[command.coverage], command.note)); return; }
    name = command.canonical ?? name;
    if (args.trim() && ["inspect", "copy", "diff", "subagents", "close", "help", "new"].includes(command.action)) { setCommandMessage(t("/{0} 当前只支持不带参数的面板入口。{1} 未发送附加参数。", name, command.note)); return; }
    if (["native", "inspect", "help"].includes(command.action)) {
      setConfiguration({ section: command.action === "help" ? "help" : "tools", nonce: Date.now() });
    }
    if (command.action === "help") {
      setPrompt(""); return;
    } else if (command.action === "draft") { setPrompt(`${t(initInstructions)}${args.trim() ? t("\n补充要求：{0}", args.trim()) : ""}`); setCommandMessage(t("项目指令任务已填入草稿；检查后点击发送才会执行，可能消耗模型额度。")); return;
    } else if (command.action === "raw") {
      if (args.trim() && !["on", "off"].includes(args.trim())) { setCommandMessage(t("用法：/raw、/raw on 或 /raw off。")); return; }
      setRawView(args.trim() === "on" ? true : args.trim() === "off" ? false : !rawView); setPrompt(""); return;
    }
    if (command.action === "permissions") {
      if (args.trim()) { setCommandMessage(t("/permissions 不带参数；请在执行权限中选择并保存配置。")); return; }
      setConfiguration({ section: "permissions", nonce: Date.now() });
      setCommandMessage(t("执行权限已展开。保存后，新提交的任务采用最新继承配置。"));
    } else if (command.action === "settings") {
      setConfiguration({ section: "settings", nonce: Date.now() });
      setCommandMessage(name === "plan" ? t("请在运行配置中选择计划模式；选择后，下一次发送时应用。") : t("运行配置已展开。模型未上报时不会猜测默认值。"));
    } else if (command.action === "copy") {
      const body = detail?.events.slice().reverse().find((event) => event.actor === "agent" && event.body && event.payloadState !== "deleted")?.body;
      if (!body) { setCommandMessage(t("当前已加载历史中没有可复制的回复。")); return; }
      try { await navigator.clipboard.writeText(body); setCommandMessage(t("已复制最后一条已同步回复。")); }
      catch { setCommandMessage(t("浏览器未允许复制，请手动选择回复内容。")); return; }
    } else if (command.action === "search") {
      onSearchSessions?.(args.trim());
      setPrompt(""); return;
    } else if (command.action === "diff" || command.action === "subagents") {
      const action = command.action;
      setWorkspaceShortcut(current => ({ sessionId: session.id, action, nonce: (current?.nonce ?? 0) + 1 }));
      setPrompt(""); return;
    } else if (command.action === "goal") {
      const objective = args.trim();
      if (objective.length > 2000) { setCommandMessage(t("目标最多 2000 个字符")); return; }
      if (objective) setGoal(objective);
      setAddMenuOpen(true);
      if (addMenu.current) addMenu.current.open = true;
      goalInput.current?.focus();
      setPrompt(""); return;
    } else if (command.action === "new") {
      if (!onNewSession) { setCommandMessage(t("请使用项目列表的新会话按钮。")); return; }
      onNewSession();
    } else if (command.action === "inspect") {
      setInspectionRequest({ sessionId: session.id, section: name === "debug-config" ? "config" : name === "ps" ? "terminals" : name, nonce: Date.now() });
      setPrompt(""); return;
    } else if (command.action === "native") {
      if (args.trim() && name !== "rename") { setCommandMessage(t("/{0} 当前不支持附加参数，请在操作区确认；未向宿主机发送。", name)); return; }
      setNativeRequest({ sessionId: session.id, action: name as NativeOperation, args, nonce: Date.now() });
      setPrompt(""); return;
    } else if (command.action === "close") onClose?.();
    setPrompt(args);
  }

  const quickCommands: ComposerCommand[] = session.provider==="claude"?claudeComposerCommands({settings:claudePrefs.settings,models:session.claudeModels??[],permissionModes:session.claudePermissionModes??[],ready:claudePrefs.ready,supported:!!session.collaborationModes?.includes("plan"),save:claudePrefs.save})
    :session.provider==="grok"?grokComposerCommands({settings:grokPrefs.settings,models:grokPrefs.models,options:grokPrefs.options,ready:grokPrefs.ready,save:grokPrefs.save})
    :session.provider==="antigravity"?antigravityComposerCommands({settings:antigravityPrefs.settings,options:antigravityPrefs.options,ready:antigravityPrefs.ready,supported:antigravityPrefs.supported,save:antigravityPrefs.save})
    :(session.provider??"codex")==="codex"?(codexQuick?.sessionId===session.id?codexQuick.commands:["model","effort","plan","fast","personality","summary"].map(name=>({name,description:name,choices:[],unavailable:t("会话配置尚未读取，请重试。")}))):[];
  const providerCommands = provider === "grok" ? grokPrefs.commands : provider === "antigravity" ? antigravityPrefs.commands : [];
  const panelCommands: ComposerCommand[] = codexCommands.flatMap(command => {
    const { name, action, label, note, coverage } = command;
    if (action === "search" ? !onSearchSessions : provider !== "codex") return [];
    const shortcut = action === "search" || action === "subagents" || action === "diff" || action === "goal";
    const native = action === "native" ? session.actions?.[name as NativeOperation] : undefined;
    let unavailable: string | undefined;
    if (action === "pending" || action === "terminal") unavailable = t("/{0} · {1}：{2} 未向宿主机发送。", name, coverageLabels[coverage], note);
    if (action === "native" && (!native?.allowed || pendingCommand)) unavailable = native?.message ?? t("当前会话状态无法执行此操作");
    if (action === "inspect" && !session.actions?.inspect?.allowed) unavailable = session.actions?.inspect?.message ?? t("此主机尚未报告查询能力，请更新连接服务。");
    if (action === "subagents") unavailable = manageUnavailable;
    if (action === "diff") unavailable = diffUnavailable;
    if (action === "new" && !onNewSession) unavailable = t("请使用项目列表的新会话按钮。");
    if (action === "close" && !onClose) unavailable = t("当前会话状态无法执行此操作");
    return [{ name, description: `${label} · ${coverageLabels[coverage]}`, hint: note, unavailable, ...(shortcut ? { execute: (args: string) => void runSlash(name, args) } : {}) }];
  });
  const nativeCommands: ComposerCommand[] = providerCommands.map(command => ({
    ...command,
    unavailable: hasActiveTurn ? t("请等本轮结束后再发送原生命令。") : modeBlocked ? modeHint : !canSend ? composerHint ?? t("请先检查会话连接与执行状态") : undefined,
  }));
  const localCommands = [
    ...quickCommands.map(command => settingsEditing ? { ...command, unavailable: t("请先保存或取消会话配置中的修改") } : command),
    ...panelCommands.filter(command => command.name !== "help" && !quickCommands.some(quick => quick.name === command.name)),
    { name: "help", description: t("命令清单与支持范围") },
  ];
  const composerCommands = [...localCommands, ...nativeCommands.filter(command => !localCommands.some(local => local.name === command.name))];
  const currentCommand = composerCommands.find(command => command.name === slashCommand?.name);
  const forwardsNative = !!currentCommand && nativeCommands.includes(currentCommand) && !currentCommand.unavailable;
  const isLocalCommand = !!slashCommand && !forwardsNative;
  const paletteActive = !!slashCommand;
  const keyboardHint = paletteActive ? t("↑ ↓ 选择 · Tab / Enter 确认 · Esc 收起") : inputStatusHint || (canSend ? t("Tab 补全 · Enter 发送 · Ctrl / ⌘ + Enter 换行") : canQueueOrSteer ? (supportsSteer ? t("任务执行中，可追加本轮或加入队列") : t("任务执行中，可加入队列")) : t("请先检查会话连接与执行状态"));
  const touchHint = currentCommand?.choices ? t("选择选项后保存，仅用于此会话") : inputStatusHint || (canSend || canQueueOrSteer ? t("回车换行") : t("请先检查会话连接与执行状态"));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (commandPalette.current?.submit()) return;
    if (busy) return;
    if (slashCommand && !forwardsNative) {
      if (!slashCommand.name) return;
      if (currentCommand?.unavailable) { setCommandMessage(currentCommand.unavailable); return; }
      if (currentCommand?.execute) { currentCommand.execute(slashCommand.args); return; }
      if (provider === "codex") await runSlash(slashCommand.name, slashCommand.args);
      else setCommandMessage(provider === "claude"
        ? t("此 Claude Code 终端命令尚未接入面板，请在宿主机使用；未作为聊天消息发送。")
        : t("/{0} 未识别，未向宿主机发送。", slashCommand.name));
      return;
    }
    if (imageBlocked || referencesBlocked || modeBlocked || outputSchemaError) return;
    if (!hasInput || !canSend) return;
    setBusy(true);
    try {
      if (additions) await onSend(sendText(), sendSettings, imageDraft.images.length ? imageDraft.images : undefined, additions);
      else await onSend(sendText(), sendSettings, imageDraft.images.length ? imageDraft.images : undefined);
      setCommandMessage("");
      setPrompt("");
      imageDraft.clear();
      fileDraft.clear(); setSelectedPlugins([]); referenceCards.forEach(card => removeReference(card.key));
      textArea.current?.focus();
    } catch (error) {
      setCommandMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const aiOptimizeButton = completionPreferences.suggestions && <button type="button" className="button button--secondary composer-ai-button" aria-label={aiBusy ? t("正在优化…") : t("优化表达")} title={t("保留原意，让描述更清晰、专业")} disabled={aiBusy || busy || !prompt.trim() || prompt.trimStart().startsWith("/")} onClick={async()=>{
            const controller = new AbortController(); aiRequest.current?.abort(); aiRequest.current=controller; setAIBusy(true); setAIMessage("");
            try {
              const settings = await api.writingAI();
              if (controller.signal.aborted) return;
              if (!settings.enabled || !settings.configured) { setAIMessage(t("请先在设置中配置 AI 理解；基础补全与自动学习仍可使用")); return; }
              const result = await api.writingSuggestions(session.id,prompt,controller.signal);
              if (!controller.signal.aborted) { setAIResult({session:session.id,draft:prompt,suggestions:result.suggestions}); if(!result.suggestions.length)setAIMessage(t("暂无更合适的表达，保留当前草稿")); }
            } catch (error) { if(!controller.signal.aborted)setAIMessage(writingAIErrorMessage(error)); }
            finally { if(!controller.signal.aborted)setAIBusy(false); }
          }}>{aiBusy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}<span className="composer-action-label composer-action-label--full" aria-hidden="true">{aiBusy ? t("正在优化…") : t("优化表达")}</span><span className="composer-action-label composer-action-label--compact" aria-hidden="true">{aiBusy ? t("优化中") : t("优化")}</span></button>;

  return (
    <HandoffContext.Provider value={openHandoff}>
    <aside className="inspector">
      <header className="inspector-head inspector-head--compact">
        <IconButton label={t("关闭会话详情")} className="inspector-back" onClick={onClose}><ChevronLeft size={22} /></IconButton>
        <div className="session-heading">
          <h2 title={displayName(session.title)}>{displayName(session.title)}</h2>
        <div className="eyebrow inspector-context" title={displayName(`${session.machineName} · ${agentName(session.provider)} · ${sessionLocation(session)}`)}>{displayName(session.machineName)} · {agentName(session.provider)} · {displayName(sessionLocation(session))}</div>
        </div>
          <div className="session-facts">
            {waitingForChoice ? <span className="state-pill" role="status">{t("等待回答")}</span> : <StatePill session={session} machine={machine} />}
            <span className={`history-mark history-mark--${session.state.history}`}>{{ complete: t("完整历史"), partial: t("部分历史"), summary_only: t("历史摘要"), metadata_only: t("仅会话信息"), unavailable: t("历史暂不可用") }[session.state.history]}</span>
            {session.actions?.start?.reasonCode === "MACHINE_DRAINING" && <span role="status">{t("主机正在维护，等待安全重启；当前任务可继续，暂不接受新任务")}</span>}
            {buzhouDesktop && <UsageButton key={`header-quota:${session.machineId}:${session.provider}`} scope="machine" id={session.machineId} provider={session.provider} compactQuota/>}
            <div className="session-call-actions"><UsageButton scope="session" id={session.id} provider={session.provider}/>

            </div>
          </div>
        <div className="inspector-head__actions">
      {!managed && (
        <div title={canClaim ? t("同步主机上的历史，继续原来的 {0} 会话", agentName(session.provider)) : systemText(session.actions?.claim?.message) || t("正在检查这个会话是否支持继续操作")} className={`share-strip${canClaim ? " share-strip--ready" : ""}`}>
          <span className="share-strip__icon"><Share2 size={16} /></span>
          <div>
            <strong>{session.historyMode !== "unknown" ? t("宿主机共享会话") : t("仅可查看的宿主机会话")}</strong>
            <span>{canClaim ? t("同步主机上的历史，继续原来的 {0} 会话", agentName(session.provider)) : systemText(session.actions?.claim?.message) || (session.state.threadRuntime === "active" ? t("请先结束宿主机正在运行的任务") : t("正在检查这个会话是否支持继续操作"))}</span>
          </div>
            <button className="button button--share" type="button" disabled={!canClaim || busy} onClick={async () => { setBusy(true); try { await onClaim(); } finally { setBusy(false); } }}>{busy ? <LoaderCircle className="spin" size={15} /> : <Share2 size={15} />}{wordSpace()}{t("接管并同步")}</button>
        </div>
      )}


      {(session.provider ?? "codex") === "codex" && <SessionWorkspace key={`workspace:${session.id}`} session={session} commands={detail.commands ?? []} onChanged={onRefresh} worktree={worktree} shortcut={workspaceShortcut?.sessionId === session.id ? workspaceShortcut : undefined}/> }
      {onOpenSession && session.projectId && <ProjectWorktrees key={`worktrees:${session.projectId}`} projectId={session.projectId} machine={machine} currentSession={{ title: session.title, provider: session.provider ?? "codex", id: session.id, ...(session.state.ownership !== "agentfleet_owned" ? { forkBlocked: t("请先接管并同步这个会话，再复制到工作树") } : session.activeTurnId || session.state.currentTurn === "in_progress" ? { forkBlocked: t("当前会话正在执行，完成后才能复制") } : {}) }} title={displayName(`${session.projectAlias ?? ""} · ${session.machineName ?? ""}`)} onOpenSession={onOpenSession} />}
          <button type="button" className="button button--quiet session-config-trigger" aria-haspopup="dialog" aria-label={t("会话配置")} title={t("会话配置")} onClick={() => setConfiguration({ section: "all", nonce: Date.now() })}><Settings2 size={18} /><span className="buzhou-full-label">{t("会话配置")}</span><span className="buzhou-focus-label" aria-hidden="true">{t("配置")}</span></button>
          <SessionActions>
            <a className="button button--quiet" href={routePath({view:"conclusions",sessionId:session.id})} onClick={event=>{
              if (onOpenConclusions && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                event.preventDefault(); onOpenConclusions(session.id);
              }
            }}><HistoryIcon size={16}/>{t("结论时间轴")}</a>
            {session.provider === "antigravity" && <a className="button button--quiet" href={routePath({view:"swarm",sessionId:session.id})} onClick={event=>{
              if (onOpenSwarm && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                event.preventDefault(); onOpenSwarm(session.id);
              }
            }}><Users size={16}/>{t("Swarm 看板")}</a>}
            {!needsRecovery && !recoverySessionId && session.state.ownership === "agentfleet_owned" && (session.nativeThreadId || pendingCommand) && <SessionRecovery key={`manual-recovery:${session.id}`} machineId={session.machineId} sessionId={session.id} online={detail.hostOnline === true} onChanged={onRefresh} />}
      {(session.provider ?? "codex") === "codex" && managed && <NativeVoicePanel menuEntry key={`voice:${draftOwner}:${session.id}`} sessionId={session.id} activeTurnId={session.activeTurnId} canStart={session.actions?.start?.allowed !== false && !session.activeTurnId && !busy && !pendingCommand} onActiveChange={setVoiceActive} />}
      {managed && (
        <div title={lease && !lease.isMine ? t("其他账号正在操作") : detail.releaseManagementBlockedReason || t("可从面板继续会话")} className={`lease-strip${releaseConfirming ? " lease-strip--confirming" : ""}${lease?.isMine ? " lease-strip--mine" : ""}${(!lease || lease.isMine) && detail.releaseManagementSupported && !releaseConfirming ? " lease-strip--ready" : ""}`}>
          <span className="lease-strip__icon"><UserRoundCheck size={16} /></span>
          <div>
            <strong>{lease && !lease.isMine ? t("其他账号正在操作") : t("可从面板继续会话")}</strong>
            <span>{!detail.releaseManagementSupported ? detail.releaseManagementBlockedReason : releaseConfirming ? t("等待主机释放面板写入占用；主机会话、本地和云端历史都会保留。有后台任务时不会强制交接") : lease && !lease.isMine ? t("等待对方操作结束后继续") : t("可在其他设备继续，执行中的任务保持运行。")}</span>
          </div>
          <div className="lease-strip__actions">
            {(lease && !lease.isMine || !detail.releaseManagementSupported) && <small>{lease && !lease.isMine ? t("其他账号正在操作") : t("已接管")}</small>}
            {detail.releaseManagementSupported && (releaseConfirming ? (
              <>
                <button type="button" disabled={busy} onClick={() => setReleaseConfirming(false)}>{t("保留接管")}</button>
                <button className="release-management" type="button" disabled={!canReleaseManagement || busy} onClick={async () => { setBusy(true); try { await onReleaseManagement(); setReleaseConfirming(false); } finally { setBusy(false); } }}>{busy ? <LoaderCircle className="spin" size={14} /> : <Unplug size={14} />}{wordSpace()}{t("确认取消")}</button>
              </>
            ) : (
              <button className="release-management" type="button" title={!canReleaseManagement ? detail.releaseManagementBlockedReason ?? t("请先等待当前操作结束") : t("退出面板接管，保留两端会话与历史")} disabled={!canReleaseManagement || busy} onClick={() => setReleaseConfirming(true)}><Unplug size={14} />{t("取消接管")}</button>
            ))}
          </div>
        </div>
      )}
            <button type="button" className="button button--quiet" onClick={async () => { try { await navigator.clipboard.writeText(new URL(sessionPath(session.id), window.location.origin).href); setCommandMessage(t("已复制会话链接")); } catch { setCommandMessage(t("浏览器未允许复制会话链接")); } }}><Copy size={16} />{t("复制会话链接")}</button>
            {onSchedule && <button type="button" className="button button--quiet" onClick={onSchedule}><Clock3 size={16}/>{t("定时执行")}</button>}
            <button type="button" className="button button--quiet" onClick={onRefresh}><RefreshCw size={16} />{t("刷新会话")}</button>
            <NativeSessionDeletion key={`delete:${draftOwner}:${session.id}`} session={session} commands={detail.commands ?? []} pending={pendingCommand} onChanged={onRefresh} />
          </SessionActions>
        </div>
      </header>
      {(needsRecovery || recoverySessionId) && <div className="freeze-banner"><AlertTriangle size={17} /><div><strong>{recoverySessionId && recoverySessionId!==session.id ? t("同一目录的会话需要处理") : t("上一次任务的结果尚未确认")}</strong><SessionRecovery key={`${draftOwner}:${session.id}`} machineId={session.machineId} sessionId={session.id} online={detail.hostOnline === true} onChanged={onRefresh} relatedSessionId={recoverySessionId} onOpenSession={onOpenSession} /></div></div>}
      <ProjectImagePolicy key={`${draftOwner}:${session.projectId}`} projectId={session.projectId}>
      {searchEventId ? <SearchMessageContext key={`${session.id}:${searchEventId}:${searchVisit}`} session={session} eventId={searchEventId} onReturnToLatest={onReturnToLatest!} renderEvents={(events,targetId)=><Timeline events={events} sessionId={session.id} provider={session.provider} targetEventId={targetId}/>} /> : <ConversationViewport key={`${draftOwner}:${session.id}`} events={rawView ? rawEvents : visibleEvents}>{detail.historyPage?.nextBeforeSeq != null && <button className="catalog-more" type="button" disabled={historyLoading} onClick={onLoadHistory}>{historyLoading ? t("正在读取更早记录…") : t("加载更早记录")}</button>}{rawView ? <pre className="codex-raw-view" aria-label={t("已同步内容纯文本")}>{rawEvents.length ? rawEvents.map(event => <span key={event.id} data-scroll-anchor={event.id}>{event.actor}{"\n"}{event.body}{"\n\n"}</span>) : t("尚无已同步正文")}</pre> : <Timeline events={visibleEvents} sessionId={session.id} provider={session.provider} deferOlder />}</ConversationViewport>}
      {approval?.status === "pending" && (approval.type === "user_input"
        ? <CodexInputCard key={`${draftOwner}:${approval.id}`} request={approval} agent={agentName(session.provider)} onChanged={onRefresh} />
        : <ApprovalCard delayed={approval.assistedAuto} approval={approval} provider={session.provider} busy={busy} onDecide={async (decision) => { setBusy(true); try { await onApproval(decision); } finally { setBusy(false); } }} />)}
      {buzhouDesktop ? <RouteLoadBoundary><Suspense fallback={null}><BuzhoushanActivity key={`activity:${draftOwner}:${session.id}`} detail={detail} conversation={<ConversationViewport events={conversationEvents}><Timeline events={conversationEvents} sessionId={session.id} provider={session.provider} deferOlder/></ConversationViewport>}/></Suspense></RouteLoadBoundary> : (session.provider??"codex")==="codex" && <RuntimeProgress key={`progress:${session.id}:${session.activeTurnId??"none"}`} sessionId={session.id} active={Boolean(session.activeTurnId)||session.state.currentTurn==="in_progress"||session.state.unknownFreeze} initial={detail.progress}/>}
      </ProjectImagePolicy>
      <OperationReceipts commands={detail.commands ?? []} mode="outstanding" />

      {detail.queue.some((item) => item.state === "queued" || item.state === "dispatching" || item.state === "unknown") && (
        <section className="turn-queue" aria-label={t("待执行队列")}>
          <div className="turn-queue__head"><strong>{t("待执行队列")}</strong><span>{t("按控制面接受顺序")}</span></div>
          {detail.queue.filter((item) => item.state === "queued" || item.state === "dispatching" || item.state === "unknown").map((item, index) => (
            <div className="turn-queue__item" key={item.id}>
              <span className="turn-queue__position">{index + 1}</span>
              <div><strong>{item.state === "unknown" ? t("结果待核验，不会自动重发") : item.state === "dispatching" ? (item.waitingForHost ? t("等待主机同步后派发") : t("正在派发")) : item.prompt}</strong><span>{item.mine ? t("当前浏览器") : t("其他浏览器")} · {t("{0} 前有效", new Date(item.expiresAt).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }))}</span></div>
              {item.state === "queued" && <div className="workspace-actions">{[[-1, "上移"], [1, "下移"]].map(([delta, label]) => {
                const waiting = detail.queue.filter(q => q.state === "queued");
                const position = waiting.findIndex(q => q.id === item.id); const next = position + Number(delta);
                return <button type="button" key={label} disabled={busy || next < 0 || next >= waiting.length} onClick={async () => {
                  const ids = waiting.map(q => q.id); [ids[position], ids[next]] = [ids[next], ids[position]];
                  setBusy(true); try { await api.reorderQueuedTurns(session.id, session.queueVersion, ids); onRefresh(); } catch (e) { setCommandMessage((e as Error).message); } finally { setBusy(false); }
                }}>{t(String(label))}</button>;
              })}<QueuedPromptEditor sessionId={session.id} itemId={item.id} prompt={item.prompt} version={session.queueVersion} onChanged={onRefresh}/><button type="button" disabled={busy} onClick={async () => { setBusy(true); try { await onCancelQueued(item.id); } finally { setBusy(false); } }}>{t("取消")}</button></div>}
            </div>
          ))}
        </section>
      )}

      {(session.provider ?? "codex") === "codex" && session.nativeThreadId && <CodexOperationsPanel key={`native-queue:${session.id}`} session={session} commands={detail.commands ?? []} onChanged={onRefresh} queueOnly initialOperation="nativeQueue.read" title="原生待执行队列（实验）" />}

      <SessionConfiguration key={`config:${draftOwner}:${session.id}`} request={configuration} title={displayName(session.title)} onClose={() => setConfiguration(undefined)}>
        {configuration && commandMessage && <p className="codex-command-message" role="status">{systemText(commandMessage)}</p>}
        <OperationReceipts commands={detail.commands ?? []} mode="recent" />
        {session.provider==="grok"&&<RouteLoadBoundary><Suspense fallback={null}><GrokNativePanel key={session.id} session={session} commands={detail.commands??[]} supported={grokPrefs.nativeManagement} onChanged={onRefresh} onCompose={draft=>{setPrompt(prompt.trim()?`${prompt}\n\n${draft}`:draft);setConfiguration(undefined);requestAnimationFrame(()=>textArea.current?.focus());}}/></Suspense></RouteLoadBoundary>}
        {(session.provider ?? "codex") === "codex" && <CodexSettingsPanel key={`${draftOwner}:${session.id}:${modeSettingsRevision}`} sessionId={session.id} observed={session.runtimeSettings} onChange={setRuntimeChoice} onSummary={setRuntimeSummary} onCommands={setCodexQuick} />}
        {(session.provider ?? "codex") === "codex" && <SessionPermissions open={!!configuration} key={`permissions:${session.id}`} sessionId={session.id} observed={session.runtimeSettings} />}
        {(session.provider === "antigravity"||session.provider === "devin") && <AntigravityControls machine={machine} provider={session.provider==="devin"?"Devin":"Antigravity"} key={session.id} newAntigravitySession={session.provider==="antigravity" && !session.nativeThreadId} prefs={antigravityPrefs} disabled={busy} onEditingChange={setSettingsEditing}/>}
        <SessionWritingPreferencesPanel key={`writing:${draftOwner}:${session.id}`} settings={writingSettings} />
        {(session.provider ?? "codex") === "codex" && <details className="composer-tools session-config-section" key={`tools:${draftOwner}:${session.id}`}><summary><span>{t("更多工具与命令")}<small>{t("原生会话操作、环境查询与命令说明")}</small></span></summary><p>{t("重命名、归档、环境查询和 / 命令。日常对话直接在下方发送消息即可。")}</p>
          <NativeSessionActions key={`native:${draftOwner}:${session.id}`} session={session} request={nativeRequest?.sessionId === session.id ? nativeRequest : undefined} pending={pendingCommand} onChanged={onRefresh} />
          <CodexOutputPanel value={outputSchemaDraft} error={outputSchemaError} onChange={setOutputSchemaDraft} />
          <CodexInspectionPanel key={`inspect:${draftOwner}:${session.id}`} session={session} commands={detail.commands ?? []} request={inspectionRequest?.sessionId === session.id ? inspectionRequest : undefined} onChanged={onRefresh} />
          <CodexCommandGuide key={`commands:${draftOwner}:${session.id}`} />
        </details>}
        <details className="session-sync-details session-config-section"><summary><span>{t("同步详情")}<small>{t("查看会话同步状态的排查信息")}</small></span></summary><p className="mono">seq {session.sessionSeq} · epoch {session.contentEpoch}</p></details>
      </SessionConfiguration>
      <form className="composer" onSubmit={event => { void submit(event); }}>
        {!configuration && commandMessage && <p className="codex-command-message" role="status">{systemText(commandMessage)}</p>}
        {(!managed || (lease && !lease.isMine && !canQueueOrSteer)) && <div className="composer-lock"><LockKeyhole size={14} />{!managed ? systemText(detail.writeBlockedReason) : t("其他窗口正在控制，草稿会保存在当前会话")}</div>}
        {voiceActive && <p className="composer-mode" role="status">{t("通话中可直接发送文字和图片；任务执行中可追加本轮，或排队稍后执行。")}</p>}
        {hasActiveTurn && <div className="composer-mode"><Activity size={14} />{supportsSteer ? t("{0} 正在处理：可补充当前任务，或排到下一轮", agentName(session.provider)) : t("{0} 正在处理：可排到下一轮", agentName(session.provider))}</div>}
        {isAcpProvider(session.provider) && session.provider !== "grok" && session.provider !== "cursor" && <p className="composer-mode">{t("权限沿用主机上的原生设置；需要确认时在面板处理。")}</p>}
        {(session.provider === "antigravity"||session.provider === "devin") && <AntigravityShortcut provider={session.provider==="devin"?"Devin":"Antigravity"} prefs={antigravityPrefs} onOpen={()=>setConfiguration({section:"settings",nonce:Date.now()})}/>}
        {session.provider === "grok" && <GrokControls observed={grokPrefs.observed} controls={grokPrefs.grokControls} xSearchSupported={grokPrefs.xSearchSupported} allowStartup={grokPrefs.canConfigureStartup} key={session.id} options={grokPrefs.options} models={grokPrefs.models} settings={grokPrefs.settings} ready={grokPrefs.ready} error={grokPrefs.error} onReload={grokPrefs.reload} onSave={grokPrefs.save} onEditingChange={setSettingsEditing} disabled={busy} openRequest={grokSettingsOpen}/>}
        {session.provider === "claude" && <ClaudeControls key={session.id} permissionModes={session.claudePermissionModes ?? []} models={session.claudeModels ?? []} settings={claudePrefs.settings} ready={claudePrefs.ready} error={claudePrefs.error} onReload={claudePrefs.reload} onSave={claudePrefs.save} onEditingChange={setSettingsEditing} disabled={busy || !session.collaborationModes?.includes("plan")} openRequest={claudeSettingsOpen}/>}

        {(session.provider ?? "codex") === "codex" && <RuntimeSettingsShortcut sessionId={session.id} summary={runtimeSummary} observed={session.runtimeSettings} running={session.state.currentTurn === "in_progress" && Boolean(session.activeTurnId)} activeTurnId={session.activeTurnId} goal={goal.trim() || undefined} onClearGoal={() => setGoal("")} onOpen={() => setConfiguration({ section: "settings", nonce: Date.now() })}/>}
        {referenceCards.length > 0 && <div className="session-reference-cards" aria-label={t("复用的会话")}>
          {referenceCards.map(card => { const source = card.identity; const candidate = referenceCandidates.find(item => item.id === card.sourceId); const failed = Boolean(card.error); return <article className="session-reference-card" key={card.key}>
            <div className="session-reference-card__head"><strong>{displayName(source?.title ?? candidate?.title ?? card.sourceId)}</strong><button type="button" aria-label={t("删除引用卡片")} onClick={() => removeReference(card.key)}><X size={15} /></button></div>
            <small>{displayName(source ? `${source.host} · ${source.project}` : candidate ? `${candidate.machineName} · ${candidate.projectAlias}` : t("正在读取会话"))}</small>
            <small>{t("发送后由 {0} 按任务查阅可读历史；不预先生成摘要", agentName(session.provider))}</small>
            {failed ? <p role="alert">{card.error}</p> : source ? <span role="status">{t("引用已就绪")}{source.incomplete ? ` · ${t("部分历史未同步")}` : ""}</span> : <span role="status">{t("正在核验会话")}</span>}
            {failed && <button type="button" className="button button--secondary" onClick={() => retryReference(card.key)}>{t("重试")}</button>}
          </article>; })}
        </div>}
        {referencePicker && <div ref={referencePickerRef} className="session-reference-picker" role="dialog" aria-label={t("复用会话")}>
          <div className="session-reference-picker__head"><div><strong>{t("复用会话")}</strong><small>{t("选择会话或粘贴链接，添加引用卡片")}</small></div><button type="button" aria-label={t("关闭")} onClick={() => setReferencePicker(false)}><X size={18}/></button></div>
          <div className="session-reference-picker__search"><label htmlFor="reference-session-search">{t("浏览会话")}</label><input id="reference-session-search" aria-label={t("搜索会话")} value={referenceSearch} onChange={event => { setReferenceSearch(event.target.value); setReferencePage(1); setReferenceCursors([null]); referenceListRef.current && (referenceListRef.current.scrollTop = 0); }} placeholder={t("搜索主机、项目或会话")}/></div>
          <div ref={referenceListRef} className="session-reference-picker__list" role="group" aria-label={t("会话列表")}>{referenceLoading ? <p role="status">{t("正在加载会话")}</p> : referenceError ? <p role="alert">{referenceError}</p> : referenceItems.length ? referenceItems.map(item => <button type="button" key={item.id} onClick={() => { setReferencePicker(false); void addReference(item.id); }}><b title={displayName(item.title)}>{displayName(item.title)}</b><small>{displayName(item.machineName)} · {agentName(item.provider)} · {displayName(item.projectAlias)}</small></button>) : <p>{t("没有匹配的会话")}</p>}</div>
          <div className="session-reference-picker__footer"><span>{t("共 {0} 个会话", referenceTotal)}{referencePages > 1 && <> · {t("第 {0} / {1} 页", referencePage, referencePages)}</>}</span>{referencePages > 1 && <div><button type="button" aria-label={t("上一页")} disabled={referenceLoading || referencePage === 1} onClick={() => changeReferencePage(referencePage - 1)}><ChevronLeft size={17}/></button><button type="button" aria-label={t("下一页")} disabled={referenceLoading || !referenceNextCursor} onClick={() => changeReferencePage(referencePage + 1)}><ChevronRight size={17}/></button></div>}</div>
          <div className="session-reference-picker__link"><label htmlFor="reference-session-link">{t("粘贴会话链接")}</label><div><input id="reference-session-link" value={referenceLink} onChange={event => { setReferenceLink(event.target.value); setReferenceLinkError(""); }} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addReferenceLink(); } }} placeholder={`${window.location.origin}/sessions/…`} aria-invalid={Boolean(referenceLinkError)} aria-describedby={referenceLinkError ? "reference-session-link-error" : undefined}/><button type="button" disabled={!referenceLink.trim()} onClick={() => addReferenceLink()}>{t("添加引用")}</button></div>{referenceLinkError && <small id="reference-session-link-error" role="alert">{referenceLinkError}</small>}</div>
        </div>}
        <div className="composer-input">
        {aiMessage && <p className="image-draft-notice" role="status">{aiMessage}</p>}
        {aiResult?.session === session.id && aiResult.draft === prompt && <div className="writing-ai-results prompt-completions" role="group" aria-label={t("AI 表达建议")}>{aiResult.suggestions.map(suggestion=><button type="button" data-kind="rewrite" key={suggestion} onMouseDown={event=>event.preventDefault()} onClick={()=>{setPrompt(suggestion);setAIResult(undefined);textArea.current?.focus();}}><span className="prompt-completion__kind">{t("表达优化")} · AI</span><code>{suggestion}</code><small>{t("点击采用")}</small></button>)}</div>}
        {imageDraft.images.length > 0 && <MessageImages images={imageDraft.images} onRemove={imageDraft.remove} disabled={busy || imageDraft.processing} />}
        {(fileDraft.files.length > 0 || selectedPlugins.length > 0) && <div className="attachment-drafts" aria-label={t("待发送附件")}>
          {fileDraft.files.map(file => <FileAttachmentDraft key={file.id} file={file} busy={fileDraft.processing} onRemove={() => fileDraft.remove(file.id)} onRetry={() => void fileDraft.retry(file.id)} />)}
          {selectedPlugins.map(plugin => <span className="attachment-chip attachment-chip--plugin" key={plugin.pluginId}><Puzzle size={14} /><span>{plugin.pluginName}</span><button type="button" aria-label={t("移除 {0}", plugin.pluginName)} onClick={() => setSelectedPlugins(current => current.filter(item => item.pluginId !== plugin.pluginId))}><X size={13} /></button></span>)}
        </div>}
        {imageDraft.processing && <p className="image-draft-notice" role="status">{t("正在处理图片…")}</p>}
        {fileDraft.processing && <p className="image-draft-notice" role="status">{t("正在上传附件，完成后即可发送。单个文件最多 50 MiB。")}</p>}
        {imageDraft.error && <p className="image-draft-notice" role="alert">{systemText(imageDraft.error)}</p>}
        {fileDraft.error && <p className="image-draft-notice" role="alert">{systemText(fileDraft.error)}</p>}
        {imageDraft.images.length > 0 && <p className="image-draft-notice">{!session.imageInputSupported ? t("当前智能体暂不可接收图片，请检查其原生版本、模型及主机连接服务") : slashCommand ? t("图片请搭配普通消息发送，不与 / 命令一起执行") : t("点击预览 · 最多 4 张")}</p>}
        {completions.length > 0 && <CompletionSurface anchor={textArea}><div className={`prompt-completions-shell${completions.some(item => item.kind === "rewrite") ? " prompt-completions-shell--rewrite" : ""}`}><div className="prompt-completions" role="listbox" id="prompt-completions" aria-label={completions[0]?.kind === "plugin" ? t("插件") : t("编程提示语补全")}>
          <div className="prompt-completions__head" role="presentation">{completions[0]?.kind === "plugin" ? <Puzzle size={14} aria-hidden="true" /> : <Code2 size={14} aria-hidden="true" />}<span>{completions[0]?.kind === "plugin" ? t("插件") : t("输入建议")}</span><kbd>Tab</kbd><span className="prompt-completions__touch">{t("点击采用")}</span></div>
          {completions.map((completion, index) => <button
            type="button"
            role="option"
            data-kind={completion.kind}
            aria-selected={index === activeCompletion}
            id={`prompt-completion-${index}`}
            className={index === activeCompletion ? "prompt-completion--active" : ""}
            key={`${completion.kind}:${completion.label}`}
            tabIndex={-1}
            title={completion.label}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => acceptCompletion(completion)}
            onMouseEnter={() => setActiveCompletion(index)}
          ><span className="prompt-completion__kind">{completion.kind === "plugin" ? t("插件") : completion.kind === "term" ? t("术语") : completion.kind === "rewrite" ? t("表达优化") : t("提示语")}</span><code>{completion.label}</code><small>{t(completion.detail)}</small></button>)}
        </div><button type="button" className="prompt-completions-dismiss" aria-label={t("收起补全建议")} title={t("收起补全建议")} onMouseDown={event => event.preventDefault()} onClick={() => { setDismissedCompletion(completionKey); textArea.current?.focus(); }}><X size={16} aria-hidden="true" /></button></div></CompletionSurface>}
        <ComposerCommandPalette key={`${draftOwner}:${session.id}`} ref={commandPalette} anchor={textArea} prompt={prompt} commands={composerCommands} onPrompt={setPrompt} onApplied={()=>setCommandMessage("")} label={t("{0} 命令",agentName(session.provider))} disabled={taskBusy} onBusy={setCommandSaving}/>
        <textarea
          ref={textArea}
          aria-label={t("发送给 {0} 的消息", agentName(session.provider))}
          aria-autocomplete="list"
          aria-controls={completions.length > 0 ? "prompt-completions" : undefined}
          aria-activedescendant={completions.length > 0 ? `prompt-completion-${activeCompletion}` : undefined}
          placeholder={canSend ? t("告诉 {0} 下一步做什么…", agentName(session.provider)) : hasActiveTurn ? t("补充当前任务，或写入下一轮队列…") : t("先写下想法，恢复可用后手动发送…")}
          value={prompt}
          onChange={(event) => { setPrompt(event.target.value); setCompletionFocused(true); setCompletionCaret(event.target.selectionStart); setCompletionSelectionEnd(event.target.selectionEnd); setDismissedCompletion(""); }}
          onFocus={() => setCompletionFocused(true)}
          onBlur={() => { if (!window.matchMedia?.("(max-width: 900px), (pointer: coarse)").matches) setCompletionFocused(false); }}
          onCompositionStart={() => setComposingPrompt(true)}
          onCompositionEnd={(event) => { setComposingPrompt(false); setCompletionCaret(event.currentTarget.selectionStart); setCompletionSelectionEnd(event.currentTarget.selectionEnd); }}
          onSelect={(event) => { setCompletionCaret(event.currentTarget.selectionStart); setCompletionSelectionEnd(event.currentTarget.selectionEnd); }}
          onPaste={event => { if (busy) return; const value = event.clipboardData.getData("text/plain").trim(); const sourceId = referenceIdFromText(value, window.location.origin); if (sourceId) { event.preventDefault(); void addReference(sourceId); } else void imageDraft.onPaste(event); }}
          disabled={busy}
          rows={1}
          onKeyDown={(event) => {
            if (composingPrompt || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (commandPalette.current?.keydown(event)) return;
            if (completions.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setActiveCompletion((current) => (current + (event.key === "ArrowDown" ? 1 : completions.length - 1)) % completions.length);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setDismissedCompletion(completionKey);
                return;
              }
              if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault();
                acceptCompletion(completions[activeCompletion] ?? completions[0]);
                return;
              }
              if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && (completions[activeCompletion] ?? completions[0])?.kind === "plugin") {
                event.preventDefault();
                acceptCompletion(completions[activeCompletion] ?? completions[0]);
                return;
              }
            }
            if (event.key !== "Enter") return;
            // On a touch keyboard Return inserts a line; the visible Send button submits.
            if (window.matchMedia?.("(max-width: 900px), (pointer: coarse)").matches && !event.ctrlKey && !event.metaKey) return;
            if ((event.ctrlKey || event.metaKey) && !event.altKey) {
              event.preventDefault();
              const input = event.currentTarget;
              const caret = input.selectionStart + 1;
              const nextPrompt = input.value.slice(0, input.selectionStart) + "\n" + input.value.slice(input.selectionEnd);
              setPrompt(nextPrompt);
              requestAnimationFrame(() => {
                if (textArea.current === input && input.value === nextPrompt) input.setSelectionRange(caret, caret);
              });
            } else if (!event.shiftKey && !event.altKey && !event.metaKey && (canSend)) {
              event.preventDefault();
              if (!event.repeat) event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="composer-actions">
          <span className="composer-keyboard-hint" title={keyboardHint}>{keyboardHint}</span>
          <span className="composer-touch-hint" title={touchHint}>{touchHint}</span>
          <div className="composer-button-group">
          <input ref={imageInput} className="composer-image-input" type="file" accept="image/png,image/jpeg,image/webp" multiple aria-label={t("选择要发送的图片")} onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void imageDraft.addFiles(files); }} />
          <input ref={fileInput} className="composer-image-input" type="file" accept={ATTACHMENT_ACCEPT} multiple aria-label={t("选择要发送的文件")} onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void fileDraft.add(files); }} />
          <input ref={(node) => { folderInput.current = node; if (node) { node.setAttribute("webkitdirectory", ""); node.setAttribute("accept", ATTACHMENT_ACCEPT); } }} className="composer-image-input" type="file" multiple aria-label={t("选择要发送的文件夹")} onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void fileDraft.add(files); }} />
          <details ref={addMenu} open={addMenuOpen} onToggle={event => setAddMenuOpen(event.currentTarget.open)} className="composer-add-menu"><summary className="button button--secondary composer-add-trigger" aria-label={t("添加内容")} aria-expanded={addMenuOpen} title={t("添加内容")}><Plus size={19} /></summary><div className="composer-add-popover">
            <div className="composer-add-popover__head"><strong>{t("添加")}</strong><button type="button" className="composer-add-popover__close" aria-label={t("关闭")} onClick={closeAddMenu}><X size={19} /></button></div>
            {(session.provider ?? "codex") === "codex" && session.collaborationModes?.includes("default") && <div className="composer-mode-field"><Lightbulb size={17} aria-hidden="true"/><RuntimeModeSelect sessionId={session.id} summary={runtimeSummary} running={hasActiveTurn} onSaved={() => setModeSettingsRevision(n => n + 1)}/></div>}
            <button type="button" disabled={busy || !session.fileInputSupported || fileDraft.processing} onClick={() => { closeAddMenu(); fileInput.current?.click(); }}><FileUp size={17} /><span><b>{t("文件")}</b><small>{t("支持 PDF、XLSX、UTF-8 文本、源码与配置")}</small></span></button>
            <button type="button" disabled={busy || !session.fileInputSupported || fileDraft.processing} onClick={() => { closeAddMenu(); folderInput.current?.click(); }}><FolderOpen size={17} /><span><b>{t("文件夹")}</b><small>{t("逐个校验支持类型，最多 32 个文件")}</small></span></button>
            {!isAcpProvider(session.provider) && <button type="button" onClick={() => { closeAddMenu(); setReferencePage(1); setReferenceCursors([null]); setReferenceSearch(""); setReferenceLink(""); setReferenceLinkError(""); setReferencePicker(true); }}><Copy size={17} /><span><b>{t("复用会话")}</b><small>{t("添加会话引用，由 {0} 按需查阅", agentName(session.provider))}</small></span></button>}
            <button type="button" disabled={busy || imageDraft.processing || imageDraft.images.length >= 4} onClick={() => { closeAddMenu(); imageInput.current?.click(); }}><ImagePlus size={17} /><span><b>{t("图片")}</b><small>{t("作为多模态图片发送")}</small></span></button>
            {session.provider === "claude" && <button type="button" onClick={()=>{closeAddMenu();setClaudeSettingsOpen(n=>n+1);}}><Code2 size={17}/><span><b>{t("Claude Code 设置")}</b><small>{t("模型 · 思考强度 · 计划模式")}</small></span></button>}
            {session.provider === "grok" && <button type="button" onClick={()=>{closeAddMenu();setGrokSettingsOpen(n=>n+1);}}><Code2 size={17}/><span><b>{t("Grok Build 设置")}</b><small>{t("模型 · 思考强度 · 工具审批 · 任务模式")}</small></span></button>}
            <label className="composer-add-field"><Target size={17} /><span><b>{t("目标")}</b><small>{t("设置要持续追求的会话目标")}</small><input ref={goalInput} value={goal} maxLength={2000} placeholder={t("输入目标…")} onChange={event => setGoal(event.target.value)} /></span></label>
            {session.provider === "claude" && session.collaborationModes?.includes("plan") && <button type="button" disabled={hasActiveTurn || !claudePrefs.ready} aria-pressed={claudePlan} onClick={() => { closeAddMenuAfterTouchChoice(); void claudePrefs.save({...claudePrefs.settings,mode:claudePlan?"default":"plan"}).catch(error=>setCommandMessage(errorMessage(error))); }}><Lightbulb size={17} /><span><b>{t("计划模式")}</b><small>{claudePlan ? t("已开启；下一轮按计划模式运行") : t("先分析并制定计划")}</small></span><i className={claudePlan ? "active" : ""} /></button>}
            {(session.provider ?? "codex") === "codex" && (session.plugins?.length ?? 0) > 0 && <><strong className="composer-add-section">{t("插件")}</strong><div className="composer-plugin-list">{session.plugins!.map(plugin => { const selected = selectedPlugins.some(item => item.pluginId === plugin.pluginId); return <button type="button" aria-pressed={selected} className={selected ? "selected" : ""} key={plugin.pluginId} onClick={() => { setSelectedPlugins(current => selected ? current.filter(item => item.pluginId !== plugin.pluginId) : [...current, plugin]); closeAddMenuAfterTouchChoice(); }}><Puzzle size={17} /><span><b>{plugin.pluginName}</b></span></button>; })}</div></>}
          </div></details>
          {isLocalCommand ? <button className="button button--primary" type="submit" disabled={busy}>{t("确认")}</button> : hasActiveTurn ? (
            <div className="active-turn-actions">
              <div className="composer-primary-pair">{aiOptimizeButton}
              {canCancel && <button className="button button--stop" type="button" aria-label={t("停止任务")} disabled={busy} onClick={async () => { setBusy(true); try { await onCancel(); } finally { setBusy(false); } }}><Square size={14} fill="currentColor" /><span className="composer-action-label composer-action-label--full" aria-hidden="true">{t("停止任务")}</span><span className="composer-action-label composer-action-label--compact" aria-hidden="true">{t("停止")}</span></button>}
              </div><button className="button button--secondary" type="button" aria-label={t("加入队列")} disabled={!(canQueueOrSteer || queueAfterSync || voiceActive && canSend) || Boolean(slashCommand) || !hasInput || imageBlocked || referencesBlocked || modeBlocked || outputSchemaError || busy || pendingCommand || (session.actions?.queue?.allowed === false && !queueAfterSync)} onClick={async () => { setBusy(true); try { if (additions) await onQueue(sendText(), sendSettings, imageDraft.images.length ? imageDraft.images : undefined, additions); else await onQueue(sendText(), sendSettings, imageDraft.images.length ? imageDraft.images : undefined); setCommandMessage(""); setPrompt(""); imageDraft.clear(); fileDraft.clear(); setSelectedPlugins([]); referenceCards.forEach(card => removeReference(card.key)); } catch (error) { setCommandMessage(errorMessage(error)); } finally { setBusy(false); } }}><Plus size={14} /><span className="composer-action-label composer-action-label--full" aria-hidden="true">{t("加入队列")}</span><span className="composer-action-label composer-action-label--compact" aria-hidden="true">{t("排队")}</span></button>
              {supportsSteer && hasActiveTurn && <button className="button button--primary" type="button" aria-label={t("追加本轮")} disabled={waitingForChoice || needsImageSteerUpdate || !(canQueueOrSteer || steerAfterSync) || Boolean(slashCommand) || !hasInput || imageBlocked || referencesBlocked || busy || pendingCommand || (session.actions?.steer?.allowed === false && !steerAfterSync)} onClick={async () => { setBusy(true); try { if (additions) { const { outputSchema: _outputSchema, ...steerAdditions } = additions; await onSteer(sendText(), imageDraft.images.length ? imageDraft.images : undefined, steerAdditions); } else await onSteer(sendText(), imageDraft.images.length ? imageDraft.images : undefined); setCommandMessage(""); setPrompt(""); imageDraft.clear(); fileDraft.clear(); setSelectedPlugins([]); referenceCards.forEach(card => removeReference(card.key)); } catch (error) { setCommandMessage(errorMessage(error)); } finally { setBusy(false); } }}><ArrowRight size={14} /><span className="composer-action-label composer-action-label--full" aria-hidden="true">{t("追加本轮")}</span><span className="composer-action-label composer-action-label--compact" aria-hidden="true">{t("追加")}</span></button>}
            </div>
          ) : <div className="composer-primary-pair">{aiOptimizeButton}{canCancel ? (
            <button className="button button--stop" type="button" aria-label={t("停止任务")} disabled={busy} onClick={async () => { setBusy(true); try { await onCancel(); } finally { setBusy(false); } }}><Square size={14} fill="currentColor" /><span className="composer-action-label composer-action-label--full" aria-hidden="true">{t("停止任务")}</span><span className="composer-action-label composer-action-label--compact" aria-hidden="true">{t("停止")}</span></button>
          ) : (
            <button className="button button--primary" disabled={busy || (!paletteActive && (!canSend || !hasInput || imageBlocked || referencesBlocked || modeBlocked || outputSchemaError))}>{busy ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}{wordSpace()}{t("发送")}</button>
          )}</div>}
          </div>
        </div>
        </div>
      </form>
      {handoff?.sessionId === session.id && <RouteLoadBoundary><Suspense fallback={null}>
        <SessionHandoffDialog source={session} body={handoff.body} machine={machine} onClose={() => setHandoff(undefined)}
          onOpenSession={onOpenSession} onToast={(_tone, message) => setCommandMessage(message)} />
      </Suspense></RouteLoadBoundary>}
    </aside>
    </HandoffContext.Provider>
  );
}

export function ApprovalsView({ approvals, pendingCommits = [], onDismiss, onMute, onNew, onOpen, onBack }: { approvals: Approval[]; pendingCommits?: PendingCommit[]; onDismiss?: (item: PendingCommit) => Promise<void>; onMute?: (item: PendingCommit) => Promise<void>; onNew?: (item: PendingCommit, project: DirectoryProject) => void; onOpen: (id: string) => void; onBack: () => void }) {
  return (
    <section className="wide-view">
      <div className="wide-view__heading"><div><h1>{t("待处理")}</h1><p>{t("查看需要确认的操作和问题。")}</p></div><KeyRound size={31} /></div>
      <div className="request-explainer"><div><strong>{t("确认操作")}</strong><p>{t("需要你允许的命令或文件修改。你可以只允许这一次，也可以拒绝。")}</p></div><div><strong>{t("回答问题")}</strong><p>{t("Codex 需要了解你的选择或补充要求，例如计划模式中的提问。")}</p></div></div>
      {approvals.length === 0 ? <div className="wide-empty request-empty"><Check size={30} /><h2>{t("暂无待处理事项")}</h2><p>{t("有新的确认请求或问题时，会在这里提醒你。")}</p><button type="button" className="button button--primary" onClick={onBack}>{t("返回工作台")}</button></div> : (
        <div className="approval-grid">{approvals.map((approval) => <button type="button" key={approval.id} className="approval-preview" onClick={() => onOpen(approval.logicalSessionId)}><span className={`risk-stripe risk-stripe--${approval.risk}`} /><div><span className="request-kind">{approval.type === "user_input" ? t("需要回答") : t("需要确认")}</span><div className="eyebrow">{displayName(approval.machineName)} · {displayName(approval.projectAlias)}</div><h3>{approval.summary}</h3><p>{approval.command || approval.paths?.join(", ")}</p><span className="request-open">{t("打开会话处理 →")}</span></div><ChevronRight size={18} /></button>)}

        </div>
      )}
      <DirectoryReminders items={pendingCommits} onDismiss={onDismiss} onMute={onMute} onOpen={onOpen} onNew={onNew}/>
    </section>
  );
}

export function RemoveMachineDialog({ machine, onClose, onRemoved, onToast }: {
  machine?: Machine;
  onClose: () => void;
  onRemoved: () => Promise<void>;
  onToast: (tone: Toast["tone"], message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [copied, setCopied] = useState(false);
  const windows = machine?.os.toLowerCase().includes("windows") || machine?.os.toLowerCase().includes("win32");
  const macos = machine?.os.toLowerCase().includes("mac") || machine?.os.toLowerCase().includes("darwin");
  const uninstallCommand = useMemo(() => {
    if (windows) return `$i=Join-Path $env:TEMP 'agentfleet-install.ps1'; Invoke-WebRequest '${new URL("/install.ps1", location.origin).toString()}' -OutFile $i; & $i -Mode Uninstall -Purge`;
    const installer = macos ? "/install-macos" : "/install";
    return `curl -fsSL '${new URL(installer, location.origin).toString()}' | sh -s -- --uninstall --purge`;
  }, [windows, macos]);
  useEffect(() => {
    setBusy(false);
    setRemoved(false);
    setCopied(false);
  }, [machine?.id]);
  if (!machine) return null;

  async function remove() {
    setBusy(true);
    try {
      await api.removeMachine(machine!.id);
      setRemoved(true);
      await onRemoved();
      onToast("success", t("主机 {0} 已从控制面移除", machine!.name));
    } catch (error) {
      onToast("danger", errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <section className="modal remove-machine-modal" role="dialog" aria-modal="true" aria-labelledby="remove-machine-title">
        <div className="modal-head">
          <div><h2 id="remove-machine-title">{removed ? t("控制面已移除主机") : t("移除主机")}</h2></div>
          <button className="icon-button" aria-label={t("关闭")} title={t("关闭")} onClick={onClose} disabled={busy} type="button"><X size={18} /></button>
        </div>
        {removed ? (
          <>
            <div className="remove-machine-result"><Check size={18} /><div><strong>{displayName(machine.name)} {wordSpace()}{t("已断开并隐藏")}</strong><span>{t("在该主机执行下面命令，可停止服务并删除 AgentFleets 程序、身份和连接数据。Codex 会话与项目文件不会被删除。")}</span></div></div>
            <div className="uninstall-command"><code>{uninstallCommand}</code><button className="button button--quiet" type="button" onClick={async () => { try { await copyText(uninstallCommand); setCopied(true); } catch (error) { onToast("danger", errorMessage(error)); } }}><Copy size={15} />{copied ? t("已复制") : t("复制卸载命令")}</button></div>
            <div className="modal-actions"><button className="button button--primary" type="button" onClick={onClose}>{t("完成")}</button></div>
          </>
        ) : (
          <>
            <div className="remove-machine-warning"><AlertTriangle size={19} /><div><strong>{t("将立即吊销")}{wordSpace()}{displayName(machine.name)}</strong><span>{t("Agent 会断开，相关项目、会话和待审批项将从活动面板隐藏。云端审计记录仍会保留。")}</span></div></div>
            <div className="remove-machine-facts"><span>{t("主机")}</span><strong>{displayName(machine.name)}</strong><span>{t("系统")}</span><strong>{machine.os} · {machine.arch}</strong><span>{t("项目")}</span><strong>{machine.projects.length} {wordSpace()}{t("个")}</strong></div>
            <div className="modal-actions"><button className="button button--quiet" type="button" onClick={onClose} disabled={busy}>{t("取消")}</button><button className="button button--danger" type="button" onClick={() => void remove()} disabled={busy}>{busy ? <LoaderCircle className="spin" size={15} /> : <Trash2 size={15} />}{busy ? t("正在移除") : t("确认移除主机")}</button></div>
          </>
        )}
      </section>
    </div>
  );
}

export function CreateSessionDialog({ open, machines, selectedMachineId, initialProject, provider = initialProject?.provider ?? "codex", onClose, onCreate, onToast }: { open: boolean; machines: Machine[]; selectedMachineId?: string; initialProject?: Project; provider?: ProviderId; onClose: () => void; onCreate: (machineId: string, projectId: string, title: string, worktree?: { provider: ProviderId; base: string; branch?: string; name?: string; setup: boolean }) => Promise<void>; onToast: (tone: Toast["tone"], message: string) => void }) {
  const writableMachines = machines.filter((machine) => machine.reachability === "live" && machine.compatibility === "compatible" && machine.identity === "paired");
  const initialMachine = writableMachines.find((machine) => machine.id === selectedMachineId) ?? writableMachines[0];
  const [machineId, setMachineId] = useState(initialMachine?.id ?? "");
  const [projectId, setProjectId] = useState(initialMachine?.projects[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [projectOptions, setProjectOptions] = useState<Project[]>([]);
  const [worktree, setWorktree] = useState(false);
  const [worktreeInfo, setWorktreeInfo] = useState<WorktreeOverview>();
  const [worktreeBase, setWorktreeBase] = useState("");
  const [worktreeBranch, setWorktreeBranch] = useState("");
  const [worktreeSetup, setWorktreeSetup] = useState(false);
  const [worktreeError, setWorktreeError] = useState("");
  useEffect(() => {
    setWorktreeInfo(undefined); setWorktreeError(""); setWorktreeBranch(""); setWorktreeSetup(false);
    if (!open || !worktree || !projectId) return;
    const controller = new AbortController();
    void api.worktrees(projectId, controller.signal).then(info => { if (controller.signal.aborted) return; setWorktreeInfo(info); setWorktreeBase(info.current ?? info.branches[0] ?? ""); })
      .catch(error => { if (!controller.signal.aborted) setWorktreeError(errorMessage(error)); });
    return () => controller.abort();
  }, [open, worktree, projectId]);
  useEffect(() => { if (open) { const machine = writableMachines.find((item) => item.id === (initialProject?.machineId ?? selectedMachineId)) ?? writableMachines[0]; setMachineId(machine?.id ?? ""); setProjectId(initialProject?.id ?? machine?.projects[0]?.id ?? ""); setTitle(""); setWorktree(false); setWorktreeBranch(""); setWorktreeSetup(false); } }, [open, selectedMachineId, initialProject?.id, provider]);
  useEffect(() => {
    if (!open || !machineId) return;
    const controller = new AbortController();
    const inScope = (project: Project) => project.machineId === machineId && (project.provider ?? "codex") === provider;
    const knownProjects = (machines.find((machine) => machine.id === machineId)?.projects ?? []).filter(inScope);
    const initial = initialProject && inScope(initialProject) ? initialProject : undefined;
    const seed = initial && !knownProjects.some((item) => item.id === initial.id)
      ? [initial, ...knownProjects] : knownProjects;
    // Existing dashboard projects are usable while the rest of the catalog loads.
    setProjectOptions(seed);
    setProjectId((current) => seed.some((item) => item.id === current) ? current : seed[0]?.id ?? "");
    const loadProjects = async () => {
      const projects = new Map<string, Project>();
      const seen = new Set<string>();
      let cursor: string | null = null;
      do {
        const page = await api.projects({ machineId, provider, limit: 100, ...(cursor ? { cursor } : {}) }, controller.signal);
        if (controller.signal.aborted) return;
        for (const project of page.items) if (inScope(project)) projects.set(project.id, project);
        const items = [...projects.values(), ...seed.filter((item) => !projects.has(item.id))];
        setProjectOptions(items);
        setProjectId((current) => items.some((item) => item.id === current) ? current : items[0]?.id ?? "");
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error(t("项目列表加载未完成，请重新打开创建会话窗口"));
        if (cursor) seen.add(cursor);
      } while (cursor);
      const items = initial && !projects.has(initial.id) ? [initial, ...projects.values()] : [...projects.values()];
      setProjectOptions(items);
      setProjectId((current) => items.some((item) => item.id === current) ? current : items[0]?.id ?? "");
    };
    void loadProjects().catch((error) => { if (!controller.signal.aborted) onToast("danger", errorMessage(error)); });
    return () => controller.abort();
  }, [open, machineId, initialProject?.id, provider]);
  const selectableProjects = projectOptions.filter(project => project.machineId === machineId && (project.provider ?? "codex") === provider);
  const selectedProject = selectableProjects.find(project => project.id === projectId);
  const blocked = projectSessionBlockReason(writableMachines.find(machine => machine.id === machineId), provider);
  if (!open) return null;
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}><section className="modal modal--compact" role="dialog" aria-modal="true" aria-labelledby="new-session-title"><div className="modal-head"><div><h2 id="new-session-title">{t("创建会话")}</h2></div><IconButton label={t("关闭")} disabled={busy} onClick={onClose}><X size={18} /></IconButton></div>{writableMachines.length === 0 ? <div className="modal-empty"><Unplug size={24} /><h3>{t("没有可用主机")}</h3><p>{t("连接在线主机并完成项目发现后，可以创建会话。")}</p></div> : <form className="stack-form" onSubmit={async (event) => { event.preventDefault(); if (blocked || !machineId || !selectedProject || !title.trim() || busy || (worktree && (!worktreeInfo || !worktreeBase || worktreeBranchError(worktreeInfo, worktreeBranch)))) return; setBusy(true); try { await onCreate(machineId, projectId, title.trim(), worktree ? { provider, base: worktreeBase, setup: worktreeSetup, ...worktreeBranchInput(worktreeInfo!, worktreeBranch) } : undefined); onClose(); } catch (error) { onToast("danger", errorMessage(error)); } finally { setBusy(false); } }}><label><span>{t("主机")}</span><select value={machineId} onChange={(event) => { setMachineId(event.target.value); setProjectId(""); setProjectOptions([]); }}>{writableMachines.map((item) => <option key={item.id} value={item.id}>{displayName(item.name)}</option>)}</select></label><label><span>{t("项目")}</span><select value={projectId} title={selectedProject?.pathHint} onChange={(event) => setProjectId(event.target.value)} required>{selectableProjects.map((project) => <option key={project.id} value={project.id}>{displayName(project.alias)} · {isWorktree(project) ? t("工作树") : t("主目录")}{isWorktree(project) && project.gitBranch ? ` · ${project.gitBranch}` : ""} · {displayName(project.pathHint)}</option>)}</select></label><label><span>{t("会话名称")}</span><input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t("例如：修复结算页测试")} required autoFocus /></label>
          <fieldset className="worktree-toggle"><legend>{t("工作目录")}</legend>
            <label className="checkbox-row"><input type="checkbox" checked={worktree} onChange={(event) => setWorktree(event.target.checked)} /><span>{t("使用独立工作目录（新建工作树）")}</span></label>
            <p className="subtle">{t("适合并行开发：新会话使用独立目录和新分支，原项目保留。")}</p>
            {worktree && (worktreeError ? <p className="catalog-error" role="alert">{systemText(worktreeError)}</p> : !worktreeInfo ? <p className="subtle" role="status">{t("正在读取分支…")}</p> : <>
              <WorktreeFields overview={worktreeInfo} disabled={busy} value={{ base: worktreeBase, branch: worktreeBranch, setup: worktreeSetup }} onChange={value => { setWorktreeBase(value.base); setWorktreeBranch(value.branch); setWorktreeSetup(value.setup); }} />
            </>)}
          </fieldset>
          <p className="subtle">{blocked ?? (worktree ? t("将从所选分支新建独立的工作树和分支，会话在其中执行，不与其他会话排队。") : t("会话在所选主机和项目中执行。"))}</p><button className="button button--primary button--full" disabled={busy || !selectedProject || Boolean(blocked) || (worktree && (!worktreeInfo || !worktreeBase || Boolean(worktreeBranchError(worktreeInfo, worktreeBranch))))}>{busy ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}{wordSpace()}{busy && worktree ? t("正在创建工作树…") : worktree ? t("创建工作树和新会话") : t("创建会话")}</button></form>}</section></div>;
}


function dashboardSession(data?: Dashboard, id?: string) {
  if (!data || !id) return undefined;
  return data.sessions.find(session => session.id === id) ?? data.activitySessions?.find(session => session.id === id);
}

function App({ initialDashboard, initialReadAt = -Infinity }: { initialDashboard?: Dashboard; initialReadAt?: number } = {}) {
  useLocale();
  const liveTheme = useTheme() === "buzhoushan";
  const buzhouDesktop = useBuzhoushanDesktop();
  const [broadcastCanvas,setBroadcastCanvas]=useState(()=>{if(new URLSearchParams(location.search).get("broadcast")==="1")return true;try{return localStorage.getItem("agentfleet.buzhoushan.broadcast-canvas")==="true";}catch{return false;}});
  useEffect(()=>{try{localStorage.setItem("agentfleet.buzhoushan.broadcast-canvas",String(broadcastCanvas));}catch{/* Optional layout preference. */}},[broadcastCanvas]);
  const [streamFocus,setStreamFocus] = useState(() => { if(new URLSearchParams(location.search).get("broadcast")==="1")return true;try { return localStorage.getItem("agentfleet.buzhoushan.focus") === "true"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("agentfleet.buzhoushan.focus", String(streamFocus)); } catch { /* Optional local layout preference. */ } }, [streamFocus]);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [narrowWorkbench, setNarrowWorkbench] = useState(() => window.matchMedia?.("(max-width: 900px)").matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 900px)");
    if (!media) return;
    const sync = () => setNarrowWorkbench(media.matches);
    media.addEventListener?.("change", sync);
    sync();
    return () => media.removeEventListener?.("change", sync);
  }, []);
  const [desktopCatalogCollapsed, setCatalogCollapsed] = useState(() => {
    try { return localStorage.getItem(CATALOG_COLLAPSED_KEY) === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(CATALOG_COLLAPSED_KEY, String(desktopCatalogCollapsed)); } catch { /* Layout still works when browser storage is unavailable. */ }
  }, [desktopCatalogCollapsed]);
  const catalogCollapsed = !narrowWorkbench && desktopCatalogCollapsed;
  const [dashboard, setDashboard] = useState<Dashboard | undefined>(initialDashboard);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [registrationSource, setRegistrationSource] = useState<Project>();
  const [authKnown, setAuthKnown] = useState(Boolean(initialDashboard));
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [route, setRoute] = useState(() => routeFromPath(location.pathname, location.search));
  const view = route.view;
  const routeRef = useRef(route);
  const [machineProviders, setMachineProviders] = useState<Record<string, ProviderId>>({});
  const [hostProviderFilters, setHostProviderFilters] = useState<Record<string, ProviderId | "all">>({});
  const [selectedMachineId, setSelectedMachineId] = useState<string | undefined>(() => route.machineId ?? dashboardSession(initialDashboard, route.sessionId)?.machineId ?? initialDashboard?.machines[0]?.id);
  const [selectedSessionId, setSelectedSessionId] = useState<string | undefined>(view === "fleet" ? route.sessionId : undefined);
  const [detail, setDetail] = useState<SessionDetail>();
  const [sendPreview, setSendPreview] = useState<SendPreview>();
  useEffect(() => {
    if (!sendPreview || detail?.session.id !== sendPreview.sessionId || !sendPreviewState(sendPreview, detail).resolved) return;
    setSendPreview(current => current === sendPreview ? undefined : current);
  }, [detail, sendPreview]);
  const [detailLoading, setDetailLoading] = useState(Boolean(selectedSessionId));
  const [connected, setConnected] = useState(false);
  const [globalSearch, setGlobalSearch] = useState<string>();
  const [searchVisit, setSearchVisit] = useState(0);
  useEffect(()=>{
    if(!dashboard)return;
    const open=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!event.isComposing&&!event.altKey){event.preventDefault();setGlobalSearch(current=>current===undefined?'':undefined);}};
    window.addEventListener('keydown',open);return()=>window.removeEventListener('keydown',open);
  },[Boolean(dashboard)]);
  const [pairOpen, setPairOpen] = useState(false);
  const [pairVisited, setPairVisited] = useState(false);
  useEffect(() => { if (pairOpen) setPairVisited(true); }, [pairOpen]);
  const [createOpen, setCreateOpen] = useState(false);
  const [createProject, setCreateProject] = useState<Project>();
  const [settingsMachineId, setSettingsMachineId] = useState<string>();
  const [schedulePrefill, setSchedulePrefill] = useState<{projectId?:string;sessionId?:string}>({});
  const [historyLoading, setHistoryLoading] = useState(false);
  // Keep bootstrap callbacks stable. applyDashboard empties this store before
  // switching the signed-in user or client session, including logout.
  const fileDrafts = useMemo(createFileDraftStore, []);
  useEffect(() => () => fileDrafts.reset(), [fileDrafts]);
  const progressPolls = useMemo(createProgressPolls, [dashboard?.user.id, dashboard?.user.clientSessionId]);
  const progressScope = useMemo(() => ({ polls: progressPolls, broadcast: buzhouDesktop && broadcastCanvas && view === "fleet" }),
    [progressPolls, buzhouDesktop, broadcastCanvas, view]);
  const [removeMachine, setRemoveMachine] = useState<Machine>();
  useMobileViewport();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dashboardRef = useRef(dashboard);
  const detailRef = useRef(detail);
  const selectedSessionRef = useRef(selectedSessionId);
  const lastWorkspace = useRef<{machineId:string;sessionId:string}|undefined>(undefined);
  const detailRequest = useRef<{ generation: number; controller?: AbortController }>({ generation: 0 });
  // Recently opened sessions: reopening paints instantly and fetches only events after the cursor.
  const detailCache = useRef(new Map<string, SessionDetail>());
  const inFlightDetail = useRef<{ id: string; promise: Promise<void>; queued: boolean } | undefined>(undefined);
  const dashboardRequest = useRef(0);
  const lastDashboardRead = useRef(initialReadAt);
  const syncFleet = useRef<(() => void) | undefined>(undefined);
  const deferredDetail = useRef(false);
  const dashboardRefresh = useRef({ running: false, queued: false });
  dashboardRef.current = dashboard;
  detailRef.current = detail;
  useEffect(() => {
    if (!detail) return;
    const cache = detailCache.current;
    cache.delete(detail.session.id); cache.set(detail.session.id, detail);
    while (cache.size > 6) cache.delete(cache.keys().next().value as string);
  }, [detail]);
  selectedSessionRef.current = selectedSessionId;

  const applyDashboard = useCallback((next: Dashboard | undefined) => {
    const previousUser = dashboardRef.current?.user;
    if (previousUser?.id !== next?.user.id || previousUser?.clientSessionId !== next?.user.clientSessionId) {
      fileDrafts.reset();
      detailCache.current.clear();
      detailRequest.current.controller?.abort();
      detailRequest.current.generation += 1;
      detailRef.current = undefined;
      lastWorkspace.current = undefined;
      setDetail(undefined);
      setSendPreview(undefined);
      setDetailLoading(Boolean(next && selectedSessionRef.current));
      if (!next) dashboardRequest.current += 1;
    }
    dashboardRef.current = next;
    setDashboard(next);
  }, [fileDrafts]);

  const applyRoute = useCallback((next: AppRoute) => {
    routeRef.current = next;
    setRoute(next);
    if (next.eventId) setSearchVisit(value => value + 1);
    const id = next.view === "fleet" ? next.sessionId : undefined;
    if (id !== selectedSessionRef.current) {
      selectedSessionRef.current = id;
      detailRequest.current.controller?.abort();
      detailRequest.current.generation += 1;
      setSelectedSessionId(id);
      const cached = id ? detailCache.current.get(id) : undefined;
      setDetail(cached);
      setDetailLoading(Boolean(id) && !cached);
    }
    const session = id ? detailCache.current.get(id)?.session ?? dashboardSession(dashboardRef.current, id) : undefined;
    setSelectedMachineId((current) => next.machineId ?? session?.machineId ?? (id ? undefined : ["security", "approvals"].includes(next.view) ? current : dashboardRef.current?.machines[0]?.id));
  }, []);

  const navigate = useCallback((next: AppRoute, replace = false) => {
    if(next.view==="fleet" && !next.sessionId)lastWorkspace.current=undefined;
    const path = routePath(next);
    if (location.pathname + location.search !== path || location.hash) history[replace ? "replaceState" : "pushState"](history.state, "", path);
    applyRoute(next);
  }, [applyRoute]);

  const goBindAuthenticator = useCallback(() => navigate({view:"security",section:"security"}), [navigate]);

  const selectSession = useCallback((id?: string) => {
    navigate({ view: "fleet", ...(id ? { sessionId: id } : { machineId: selectedMachineId }) });
  }, [navigate, selectedMachineId]);

  const selectMachine = useCallback((id: string) => {
    const data=dashboardRef.current;
    const route=routeRef.current;
    const currentId=route.sessionId;
    const currentHost=currentId && (detailRef.current?.session.id===currentId?detailRef.current.session.machineId:
      (data?.activitySessions??data?.sessions)?.find(session=>session.id===currentId)?.machineId);
    if(route.view==="fleet" && currentHost===id)return;
    if(route.view!=="hosts" && data) {
      const groups=hostSessionGroups(data.activitySessions??data.sessions,data.machines.find(m=>m.id===id));
      const chosen=preferredHostSession(groups,rememberedHostSession(`${data.user.id}:${data.user.clientSessionId}`,id));
      if(chosen) {navigate({view:"fleet",sessionId:chosen});return;}
    }
    navigate({ view: routeRef.current.view === "hosts" ? "hosts" : "fleet", machineId: id });
  }, [navigate]);

  function setView(next: View) {
    const previous=lastWorkspace.current;
    if(next==="fleet" && previous && (previous.machineId===selectedMachineId || routeRef.current.view==="security")){
      navigate({view:"fleet",sessionId:previous.sessionId});
      return;
    }
    navigate({ view: next, ...(["fleet", "hosts", "usage"].includes(next) ? { machineId: selectedMachineId } : {}) });
  }

  useEffect(() => {
    // Browser history restores state only; it must never rewrite the visited URL.
    const pop = () => applyRoute(routeFromPath(location.pathname, location.search));
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [applyRoute]);

  const toast = useCallback((tone: Toast["tone"], message: string) => {
    const id = crypto.randomUUID();
    setToasts((items) => [...items, { id, tone, message }]);
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 4200);
  }, []);

  const loadDashboard = useCallback(async function refreshDashboard(silent = false): Promise<void> {
    if (dashboardRefresh.current.running) { dashboardRefresh.current.queued = true; return; }
    dashboardRefresh.current.running = true;
    const generation = ++dashboardRequest.current;
    const startedAt = Date.now();
    try {
      const next = await api.dashboard();
      if (generation !== dashboardRequest.current) return;
      applyDashboard(next);
      lastDashboardRead.current = startedAt;
      setAuthKnown(true);
      setConnectionFailed(false);
      const selected = dashboardSession(next, selectedSessionRef.current);
      setSelectedMachineId((current) => routeRef.current.machineId ?? selected?.machineId ?? (current && next.machines.some((machine) => machine.id === current) ? current : next.machines[0]?.id));
    } catch (error) {
      if (generation !== dashboardRequest.current) return;
      if (error instanceof ApiError && error.status === 401) {
        applyDashboard(undefined);
        setAuthKnown(true);
        setConnectionFailed(false);
      } else {
        // Network failures do not establish an unauthenticated state. In
        // particular, refreshing during a VPN switch must not show sign-in.
        setConnectionFailed(true);
        if (!silent && dashboardRef.current) toast("danger", errorMessage(error));
      }
    } finally {
      dashboardRefresh.current.running = false;
      if (dashboardRefresh.current.queued) {
        dashboardRefresh.current.queued = false;
        void refreshDashboard(true);
      }
    }
  }, [applyDashboard, toast]);

  const loadDetail = useCallback(async function refreshDetail(id?: string, silent = false): Promise<void> {
    if (!dashboardRef.current || id !== selectedSessionRef.current) return;
    const active = inFlightDetail.current;
    if (id && active?.id === id && !detailRequest.current.controller?.signal.aborted) {
      active.queued = true;
      return active.promise;
    }
    detailRequest.current.controller?.abort();
    const generation = ++detailRequest.current.generation;
    if (!id) { setDetail(undefined); setDetailLoading(false); return; }
    const controller = new AbortController();
    detailRequest.current.controller = controller;
    if (!silent) setDetailLoading(true);
    const pending = { id, promise: Promise.resolve(), queued: false };
    inFlightDetail.current = pending;
    pending.promise = (async () => {
      try {
        const previous = detailRef.current?.session.id === id ? detailRef.current : detailCache.current.get(id);
        const incoming = previous?.session.id === id ? await api.session(id, controller.signal, previous) : await api.session(id, controller.signal);
        if (generation === detailRequest.current.generation && id === selectedSessionRef.current && incoming.session.id === id) {
          setSelectedMachineId(incoming.session.machineId);
          setDetail((current) => {
            const snapshot = preserveBuzhoushanStream(current, incoming);
            const next = current?.session.id === incoming.session.id
              ? { ...snapshot, commands: mergeCommandReceipts(current.commands ?? [], incoming.commands ?? []) } : snapshot;
            if (current?.session.cloudImageRevision !== next.session.cloudImageRevision) return next;
            if (!current || current.session.id !== next.session.id || current.session.contentEpoch !== next.session.contentEpoch || current.session.projectionEpoch !== next.session.projectionEpoch || !current.events.length || !next.events.length) return next;
            const firstNew = next.events[0].sessionSeq;
            if (current.events.at(-1)!.sessionSeq < firstNew - 1) return next;
            const older = current.events.filter((event) => event.sessionSeq < firstNew && !event.id.startsWith("volatile-"));
            return older.length ? { ...next, events: [...older, ...next.events], historyPage: { ...next.historyPage!, nextBeforeSeq: current.historyPage?.nextBeforeSeq ?? null } } : next;
          });
        }
      } catch (error) {
        if (!controller.signal.aborted && generation === detailRequest.current.generation) {
          if (error instanceof ApiError && (error.code === "SESSION_DELETED" || error.code === "PANEL_RESOURCE_DELETED")) {
            fileDrafts.discard(id);
            detailCache.current.delete(id);
            toast("info", error.code === "SESSION_DELETED" ? t("主机已确认删除，会话已从面板移除。") : t("已永久删除"));
            navigate({view:"fleet",machineId:detailRef.current?.session.machineId});
          } else if (error instanceof ApiError && error.status === 401) {
            applyDashboard(undefined);
          } else if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
            fileDrafts.discard(id);
            const wasCached = detailCache.current.delete(id);
            setDetail(undefined);
            if (!silent || wasCached) toast("danger", errorMessage(error));
          } else if (!silent) toast("danger", errorMessage(error));
        }
      } finally {
        if (generation === detailRequest.current.generation) setDetailLoading(false);
        if (inFlightDetail.current === pending) inFlightDetail.current = undefined;
        if (pending.queued && generation === detailRequest.current.generation && id === selectedSessionRef.current) void refreshDetail(id, true);
      }
    })();
    return pending.promise;
  }, [applyDashboard, navigate, toast, fileDrafts]);

  const applyVolatile = useCallback((update: VolatileUpdate) => {
    setDetail((current) => {
      if (!current || current.session.id !== update.logicalSessionId) return current;
      const id = `volatile-${update.eventType}-${update.nativeTurnId}-${update.nativeItemId ?? "turn"}`;
      const delta = typeof update.payload.delta === "string" ? update.payload.delta : "";
      const diffText = typeof update.payload.diff === "string" ? update.payload.diff : "";
      const existing = current.events.find((event) => event.id === id);
      const bounded = (value: string) => value.length > 128_000 ? value.slice(-128_000) : value;
      const next: TimelineEvent = {
        id,
        sessionSeq: current.session.sessionSeq + 1,
        type: update.eventType,
        nativeTurnId: update.nativeTurnId,
        nativeItemId: update.nativeItemId ?? undefined,
        nativeThreadId: current.session.nativeThreadId ?? undefined,
        occurredAt: existing?.occurredAt ?? new Date().toISOString(),
        actor: update.eventType === "agent_message.delta" ? "agent" : "system",
        title: update.eventType === "agent_message.delta" ? `${agentName(detailRef.current?.session.provider)} · ${t("实时")}` : update.eventType === "command_output.delta" ? t("命令输出 · 实时") : t("变更预览 · 实时"),
        body: update.eventType === "agent_message.delta" ? bounded(`${existing?.body ?? ""}${delta}`) : update.eventType === "turn_diff.delta" ? t("正在接收最终变更…") : null,
        output: update.eventType === "command_output.delta" ? bounded(`${update.payload.replace === true ? "" : existing?.output ?? ""}${delta}`) : null,
        diff: update.eventType === "turn_diff.delta" ? volatileDiff(diffText) : null,
        payloadState: "present",
      };
      return {
        ...current,
        events: existing
          ? current.events.map((event) => event.id === id ? next : event)
          : [...current.events, next],
      };
    });
  }, []);

  useEffect(() => { if (!initialDashboard) void loadDashboard(); }, [loadDashboard, initialDashboard]);
  useEffect(() => {
    if (!connectionFailed) return;
    const reconnect = () => { if (document.visibilityState !== "hidden") void loadDashboard(true); };
    const timer = window.setInterval(reconnect, 5_000);
    // Startup has no authenticated workspace to run the foreground reconciler.
    if (!dashboard) {
      window.addEventListener("online", reconnect);
      window.addEventListener("focus", reconnect);
    }
    return () => { window.clearInterval(timer); window.removeEventListener("online", reconnect); window.removeEventListener("focus", reconnect); };
  }, [connectionFailed, dashboard?.user.id, loadDashboard]);
  useEffect(() => {
    // The collection URL selects a default once, then records its stable ID.
    // Explicit missing/deleted IDs stay visible instead of silently selecting another host.
    if (dashboard && selectedMachineId && !route.machineId && !route.sessionId && ["fleet", "hosts", "usage"].includes(route.view) && /^\/(hosts|workbench|usage)\/?$/.test(location.pathname)) {
      navigate({ view: route.view, machineId: selectedMachineId }, true);
    }
  }, [dashboard, selectedMachineId, route, navigate]);
  useEffect(() => {
    const summary = dashboardSession(dashboardRef.current, selectedSessionId);
    if (allowAssetPreload() && (route.view === "conclusions" || (summary && summary.sessionSeq > 0))) preloadMarkdownMessage();
  }, [selectedSessionId, route.view]);
  useEffect(() => {
    // Background deep links omit history during bootstrap. Leave the matching
    // detail read to the foreground reconciler as well.
    deferredDetail.current = Boolean(selectedSessionId && document.visibilityState === "hidden");
    if (dashboard && !deferredDetail.current) void loadDetail(selectedSessionId, Boolean(selectedSessionId && detailCache.current.has(selectedSessionId)));
  }, [dashboard?.user.id, dashboard?.user.clientSessionId, selectedSessionId]);
  useEffect(() => {
    if (!dashboard) return;
    let detailTimer: number | undefined;
    let pendingSessionId: string | undefined;
    let reconcileTimer: number | undefined;
    let lastReconcile = -Infinity;
    let firstSocketOpen = true;
    const visible = () => document.visibilityState !== "hidden";
    const scheduleReconcile = (networkRestored = false) => {
      if (!visible() || reconcileTimer !== undefined || (!networkRestored && !deferredDetail.current && Date.now() - lastReconcile < 1500)) return;
      // Focus, visibility and socket open can all describe the same resume.
      reconcileTimer = window.setTimeout(() => {
        reconcileTimer = undefined;
        if (!visible()) return;
        lastReconcile = Date.now();
        window.clearTimeout(detailTimer);
        detailTimer = undefined;
        void loadDashboard(true);
        const id = selectedSessionRef.current;
        const silent = !deferredDetail.current || Boolean(id && detailCache.current.has(id));
        deferredDetail.current = false;
        void loadDetail(id, silent);
      }, 100);
    };
    const unsubscribe = subscribeToFleet(() => {
      const id = selectedSessionRef.current;
      const focused = detailRef.current?.session.id === id ? detailRef.current?.session : dashboardSession(dashboardRef.current, id);
      return focused ? [focused] : [];
    }, (change) => {
      if (!visible()) return;
      if (change?.type === "machine.changed") {
        const machine = change.machine;
        if (machine) setDashboard(current => current ? { ...current, machines: current.machines.map(m => m.id === machine.id ? machine : m) } : current);
        return;
      }
      if (!change) {
        // This subscription starts after the initial dashboard read. A quick
        // first handshake also sends a snapshot for the selected session.
        const freshInitialRead = firstSocketOpen && Date.now() - lastDashboardRead.current < 1500;
        firstSocketOpen = false;
        if (!freshInitialRead) scheduleReconcile();
        return;
      }
      // Real session notifications must still refresh after a resume read has
      // started, including approvals arriving without a new history sequence.
      const id = selectedSessionRef.current;
      if (!id || (change.logicalSessionId && change.logicalSessionId !== id) || reconcileTimer !== undefined) return;
      if (detailTimer !== undefined && pendingSessionId === id) return;
      window.clearTimeout(detailTimer);
      pendingSessionId = id;
      detailTimer = window.setTimeout(() => {
        detailTimer = undefined;
        if (visible() && selectedSessionRef.current === id) void loadDetail(id, true);
      }, 750);
    }, setConnected, applyVolatile);
    syncFleet.current = unsubscribe.syncSubscriptions;
    const onResume = () => scheduleReconcile();
    const onOnline = () => scheduleReconcile(true);
    const reconcile = window.setInterval(onResume, 30_000);
    window.addEventListener("focus", onResume);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.clearTimeout(detailTimer);
      window.clearTimeout(reconcileTimer);
      window.clearInterval(reconcile);
      window.removeEventListener("focus", onResume);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onResume);
      syncFleet.current = undefined;
      unsubscribe();
    };
  }, [dashboard?.user.id, dashboard?.user.clientSessionId, loadDashboard, loadDetail, applyVolatile]);
  // Switch subscriptions after starting the detail read so the first
  // revision can be compared against that request. Unknown sessions join
  // when detail arrives, without keeping the old stream alive meanwhile.
  useEffect(() => { syncFleet.current?.(); }, [selectedSessionId, detail?.session.id, dashboard?.sessions]);
  const pollingSessionId = detail?.commands?.some(command => commandPending(command) || command.state === "unknown")
    ? detail.session.id : undefined;
  useEffect(() => {
    if (!pollingSessionId) return;
    const id = pollingSessionId;
    const controller = new AbortController();
    let checking = false;
    const refresh = async () => {
      if (checking || document.visibilityState === "hidden" || detailRef.current?.session.id !== id) return;
      const tracked = (detailRef.current.commands ?? []).filter(command => commandPending(command) || command.state === "unknown");
      if (!tracked.length) return;
      checking = true;
      try {
        // Receipts must settle even if history is slow, unavailable, or streaming.
        const updates = await api.commandReceipts(id, tracked.map(command => command.id), controller.signal);
        const snapshot = detailRef.current;
        if (controller.signal.aborted || selectedSessionRef.current !== id || snapshot?.session.id !== id || !snapshot.commands) return;
        const merged = mergePolledReceipts(snapshot.commands, updates);
        if (merged === snapshot.commands) return;
        setDetail(current => {
          if (current?.session.id !== id || !current.commands) return current;
          const commands = current.commands === snapshot.commands ? merged : mergePolledReceipts(current.commands, updates);
          return commands === current.commands ? current : { ...current, commands };
        });
        // A changed receipt can affect the turn, queue, lease or approvals.
        void loadDetail(id, true);
      } catch { /* Keep the actual pending state and retry this read, never resend. */ }
      finally { checking = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 3_000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [pollingSessionId, loadDetail]);

  const selectedMachine = useMemo(() => dashboard?.machines.find((machine) => machine.id === selectedMachineId), [dashboard, selectedMachineId]);
  // Pin the project and provider on the first catalog request. Waiting for
  // detail here aborts an unpinned request and can briefly query the wrong host.
  const displayedSession = detail && detail.session.id === selectedSessionId ? detail.session : undefined;
  const catalogSession = displayedSession ?? dashboardSession(dashboard, selectedSessionId);
  const selectedProvider = catalogSession && catalogSession.machineId === selectedMachineId
    ? catalogSession.provider ?? "codex" : machineProviders[selectedMachineId ?? ""] ?? "codex";
  const providerMachines = dashboard?.machines.filter(machine => selectedProvider === "codex" || machine.agentRuntimes?.[selectedProvider]?.installed).map(machine => ({ ...machine, projects: machine.projects.filter(project => (project.provider ?? "codex") === selectedProvider) })) ?? [];
  function selectProvider(provider: ProviderId) {
    if (!selectedMachineId || provider !== "codex" && !selectedMachine?.agentRuntimes?.[provider]?.installed) return;
    setMachineProviders(current => ({ ...current, [selectedMachineId]: provider }));
    navigate({ view: "fleet", machineId: selectedMachineId });
  }

  useEffect(()=>{
    if(displayedSession)lastWorkspace.current={machineId:displayedSession.machineId,sessionId:displayedSession.id};
    if(dashboard && displayedSession) rememberHostSession(`${dashboard.user.id}:${dashboard.user.clientSessionId}`,displayedSession.machineId,displayedSession.id);
  },[dashboard?.user.id,dashboard?.user.clientSessionId,displayedSession?.id,displayedSession?.machineId]);
  useEffect(() => {
    if (!displayedSession) return;
    const provider = displayedSession.provider ?? "codex";
    setMachineProviders(current => current[displayedSession.machineId] === provider ? current : { ...current, [displayedSession.machineId]: provider });
  }, [displayedSession?.id, displayedSession?.provider]);

  if (!authKnown) return <main className="boot-screen"><span className="brand-glyph"><Radio size={19} /></span><LoaderCircle className="spin" size={22} /><span role="status">{t(connectionFailed ? "正在重新连接" : "正在接入 Control Plane")}</span>{connectionFailed && <button type="button" onClick={() => void loadDashboard(true)}>{t("重试")}</button>}</main>;
  if (!dashboard) return <RouteLoadBoundary><Suspense fallback={<p role="status">{t("正在加载…")}</p>}><LoginPage appleWeb={api.loginAppleWeb?.()} onLogin={(next) => { applyDashboard(next); const session = next.sessions.find((item) => item.id === selectedSessionRef.current); setSelectedMachineId(routeRef.current.machineId ?? session?.machineId ?? next.machines[0]?.id); }} /></Suspense></RouteLoadBoundary>;

  // A mutation receipt confirms submission; refreshing history must not hold the composer or dialog open.
  async function refreshAll() { await Promise.all([loadDashboard(true), loadDetail(selectedSessionId, true)]); }
  async function refreshCatalogAfterArchive() {
    setCatalogRevision(value => value + 1);
    await refreshAll();
  }
  async function loadEarlierHistory() {
    const current = detailRef.current;
    if (!current || current.historyPage?.nextBeforeSeq == null || historyLoading) return;
    const id = current.session.id, beforeSeq = current.historyPage.nextBeforeSeq;
    setHistoryLoading(true);
    try {
      const page = await api.history(id, beforeSeq);
      setDetail((latest) => {
        if (!latest || latest.session.id !== id || latest.historyPage?.nextBeforeSeq !== beforeSeq ||
            latest.session.contentEpoch !== page.contentEpoch || latest.session.projectionEpoch !== page.projectionEpoch) return latest;
        const loadedIds = new Set(latest.events.map(event => event.id));
        const events = [...page.events.filter(event => !loadedIds.has(event.id)), ...latest.events].sort((left, right) => left.sessionSeq - right.sessionSeq);
        return { ...latest, events, historyPage: { ...latest.historyPage!, nextBeforeSeq: page.nextBeforeSeq } };
      });
    } catch (error) { toast("danger", errorMessage(error)); } finally { setHistoryLoading(false); }
  }
  function openCreate(project?: Project) { setCreateProject(project); setCreateOpen(true); }
  async function submitCommand(input: Parameters<typeof api.command>[1], onSubmit?: (mutationId: string) => void) {
    if (!dashboard || !detail || detail.session.id !== selectedSessionRef.current) throw new Error(t("会话已切换，请在当前会话重试"));
    const sessionId = detail.session.id;
    const { id: userId, clientSessionId } = dashboard.user;
    const storageKey = `agentfleet.mutation:${userId}:${sessionId}`;
    const signature = JSON.stringify({ ...input, clientMutationId: undefined });
    let clientMutationId = input.clientMutationId;
    try {
      clientMutationId = commandMutationId(sessionStorage, storageKey, signature, clientMutationId, detailRef.current?.commands ?? []);
    } catch { /* Some browsers deny access to sessionStorage itself. */ }
    onSubmit?.(clientMutationId);
    const commandInput = { ...input, clientMutationId };
    const heldLease = input.type === "turn.start" ? detail.session.controlLease : undefined;
    const result = await (heldLease ? api.command(sessionId, commandInput, heldLease) : api.command(sessionId, commandInput));
    const currentUser = dashboardRef.current?.user;
    if (currentUser?.id !== userId || currentUser.clientSessionId !== clientSessionId) return result;
    try { rememberCommandReceipt(sessionStorage, storageKey, clientMutationId, result.command.id); } catch { /* Storage unavailable. */ }
    if (result.command.id) setDetail((current) => current?.session.id === sessionId ? {
      ...current, commands: mergeCommandReceipts(current.commands ?? [], [result.command, ...(current.commands ?? []).filter((command) => command.id !== result.command.id)]),
    } : current);
    return result;
  }
  async function claimSession() {
    if (!detail || !selectedSessionId || !detail.session.nativeThreadId) return;
    try {
      await submitCommand({
        type: "thread.claim",
        payload: {},
        clientMutationId: crypto.randomUUID(),
        precondition: {
          nativeThreadId: detail.session.nativeThreadId,
          threadControlVersion: detail.session.threadControlVersion,
          expectedActiveTurnId: null,
          projectLeaseVersion: detail.session.projectLeaseVersion,
        },
      });
      toast("info", t("接管请求已提交，可在操作进度中查看主机结果"));
      void refreshAll();
    } catch (error) {
      toast("danger", errorMessage(error));
      throw error;
    }
  }
  async function continueInManagedSession() {
    if (!detail || detail.session.historyMode !== "paginated") return;
    const source = detail.session;
    try {
      const result = await api.createSession(source.machineId, source.projectId, t("{0} · 新会话", source.title));
      if(routeRef.current.sessionId===source.id){setSelectedMachineId(source.machineId);selectSession(result.session.id);}
      toast("success", t("已在同项目新建会话，不继承旧会话上下文"));
      void loadDashboard(true);
    } catch (error) {
      toast("danger", errorMessage(error));
      throw error;
    }
  }
  async function releaseManagement() {
    if (!detail || !selectedSessionId || !detail.session.nativeThreadId) return;
    try {
      await submitCommand({
        type: "thread.release",
        payload: {},
        clientMutationId: crypto.randomUUID(),
        precondition: {
          nativeThreadId: detail.session.nativeThreadId,
          threadControlVersion: detail.session.threadControlVersion,
          expectedActiveTurnId: null,
          projectLeaseVersion: detail.session.projectLeaseVersion,
        },
      });
      toast("info", t("正在等待主机释放面板写入占用，请以操作回执为准"));
      void refreshAll();
    } catch (error) {
      toast("danger", errorMessage(error));
      throw error;
    }
  }
  async function sendPrompt(prompt: string, settings?: TurnSettings, images?: string[], additions?: TurnAdditions) {
    if (!detail) throw new Error(t("会话已切换，请在当前会话重试"));
    const session = detail.session;
    if (session.provider !== "grok" && session.provider !== "antigravity" && (parseComposerCommand(prompt) || parseCodexCommand(prompt))) {
      throw new Error(t("请使用面板命令入口；未将斜杠命令作为聊天消息发送。"));
    }
    let preview: SendPreview | undefined;
    try {
      await submitCommand({
        type: "turn.start",
        payload: { prompt, ...(images?.length ? { images } : {}), ...additions, ...(settings ? { settings } : {}) },
        clientMutationId: crypto.randomUUID(),
        precondition: {
          executionSegmentId: session.executionSegmentId,
          threadControlVersion: session.threadControlVersion,
          expectedActiveTurnId: null,
          projectLeaseVersion: session.projectLeaseVersion,
        },
      }, mutationId => {
        preview = {
          sessionId: session.id,
          contentEpoch: session.contentEpoch,
          mutationId,
          prompt,
          occurredAt: new Date().toISOString(),
        };
        setSendPreview(preview);
      });
      void loadDetail(session.id, true);
    } catch (error) {
      if (preview) setSendPreview(current => current === preview ? undefined : current);
      toast("danger", errorMessage(error));
      throw error;
    }
  }
  async function queuePrompt(prompt: string, settings?: TurnSettings, images?: string[], additions?: TurnAdditions) { if (parseComposerCommand(prompt) || parseCodexCommand(prompt)) throw new Error(t("请使用面板命令入口；未将斜杠命令作为聊天消息发送。")); if (!detail) throw new Error(t("会话已切换，请在当前会话重试")); try { await submitCommand({ type: "turn.queue", payload: { prompt, ...(images?.length ? { images } : {}), ...additions, ...(settings ? { settings } : {}) }, clientMutationId: crypto.randomUUID(), expiresInSeconds: 3600, precondition: { executionSegmentId: detail.session.executionSegmentId, threadControlVersion: detail.session.threadControlVersion, expectedActiveTurnId: detail.session.activeTurnId ?? null, projectLeaseVersion: detail.session.projectLeaseVersion, queueVersion: detail.session.queueVersion } }); toast("info", t("排队请求已提交，请查看操作进度")); void refreshAll(); } catch (error) { toast("danger", errorMessage(error)); throw error; } }
  async function steerPrompt(prompt: string, images?: string[], additions?: TurnAdditions) { if (parseComposerCommand(prompt) || parseCodexCommand(prompt)) throw new Error(t("请使用面板命令入口；未将斜杠命令作为聊天消息发送。")); if (!detail?.session.activeTurnId) return; try { await submitCommand({ type: "turn.steer", payload: { prompt, ...(images?.length ? { images } : {}), ...additions }, clientMutationId: crypto.randomUUID(), precondition: { nativeTurnId: detail.session.activeTurnId, turnControlVersion: detail.session.turnControlVersion } }); toast("info", t("追加请求已提交，等待主机确认")); void refreshAll(); } catch (error) { toast("danger", errorMessage(error)); throw error; } }
  async function cancelQueuedTurn(queueItemId: string) { if (!detail) return; try { await api.cancelQueuedTurn(detail.session.id, queueItemId); toast("info", t("队列项已取消")); void refreshAll(); } catch (error) { toast("danger", errorMessage(error)); throw error; } }
  async function cancelTurn() { if (!detail?.session.activeTurnId) return; try { await submitCommand({ type: "turn.cancel", payload: {}, clientMutationId: crypto.randomUUID(), precondition: { nativeTurnId: detail.session.activeTurnId, turnControlVersion: detail.session.turnControlVersion } }); toast("info", t("停止请求已提交，等待主机确认")); void refreshAll(); } catch (error) { toast("danger", errorMessage(error)); throw error; } }
  async function decideApproval(decision: "accept" | "decline") { const approval = detail?.approval; if (!approval) return; try { await api.decideApproval(approval.id, { decision, approvalVersion: approval.approvalVersion, actionHash: approval.actionHash, appServerEpoch: approval.appServerEpoch }); toast(decision === "accept" ? "success" : "info", decision === "accept" ? approval.planExit ? t("已批准计划执行") : t("已仅本次允许") : approval.planExit ? t("已拒绝开始执行，保留计划阶段") : t("已拒绝操作")); void refreshAll(); } catch (error) { toast("danger", errorMessage(error)); throw error; } }
  async function updateMachineAlias(alias: string | null) { if (!selectedMachine) return; try { await api.updateMachineAlias(selectedMachine.id, alias); toast("success", alias ? t("主机显示名称已改为 {0}", alias) : t("已恢复显示真实 hostname")); await loadDashboard(true); } catch (error) { toast("danger", errorMessage(error)); throw error; } }

  const pendingCount = dashboard.stats.approvals;
  const catalogVisible = !catalogCollapsed && !(buzhouDesktop && streamFocus) && !(narrowWorkbench && (displayedSession || detailLoading))
    && !(selectedSessionId && detailLoading && !catalogSession);

  async function dismissCommit(item: PendingCommit) {
    if (!item.dismissalToken) return;
    await api.dismissPendingCommit(item.id, item.dismissalToken);
    dashboardRequest.current++; // Ignore an older dashboard response already in flight.
    setDashboard(current => current ? { ...current, pendingCommits: current.pendingCommits?.filter(row => row.id !== item.id || row.dismissalToken !== item.dismissalToken) } : current);
    await loadDashboard(true);
  }
  async function muteDirectory(item: PendingCommit) {
    await api.setDirectoryReminderEnabled(item.id, false);
    dashboardRequest.current++;
    setDashboard(current => current ? { ...current, pendingCommits: current.pendingCommits?.filter(row => row.id !== item.id) } : current);
    await loadDashboard(true);
  }
  function createForDirectory(item: PendingCommit, project: DirectoryProject) {
    const existing=dashboard!.machines.flatMap(m=>m.projects).find(p=>p.id===project.id);
    if(existing){openCreate(existing);return;}
    void api.projects({machineId:item.machineId,provider:project.provider,includeProjectId:project.id}).then(page=>{
      const found=page.items.find(p=>p.id===project.id);if(found)openCreate(found);else toast("danger",t("提醒已变化，请刷新后重试"));
    }).catch(error=>toast("danger",errorMessage(error)));
  }
  function openApproval(sessionId: string) { selectSession(sessionId); }
  function openScheduled(projectId?: string, sessionId?: string) {
    setSchedulePrefill({ projectId, sessionId });
    setView("scheduled");
  }

  return (
    <FileDraftContext.Provider value={fileDrafts}><ProgressScope.Provider value={progressScope}><FavoriteAction.Provider value={async (id, enabled) => {
      try {
        await api.setFavorite(id, enabled);
        setCatalogRevision(value => value + 1);
        await loadDashboard(true);
      } catch (error) { toast("danger", errorMessage(error)); }
    }}><ArchiveProvider goBind={goBindAuthenticator} onChanged={refreshCatalogAfterArchive}><div className={`app-shell${buzhouDesktop && view === "fleet" && broadcastCanvas ? " buzhou-broadcast" : ""}${buzhouDesktop && view === "fleet" && streamFocus ? " buzhou-focus" : ""}${view === "fleet" && (displayedSession || detailLoading) ? " app-shell--conversation" : ""}`}>
      <header className="topbar">
        <div className="brand-lockup"><span className="brand-glyph"><ThemeEmblem /></span><span>AgentFleets</span></div>
        <WorldClocks side="left" />
        <nav className="primary-nav" aria-label={t("主导航")}>
          <button aria-current={view === "fleet" ? "page" : undefined} aria-label={t("工作台")} className={view === "fleet" ? "active" : ""} onClick={() => { setView("fleet"); }}><MonitorDot size={16} /><NavText full="工作台" compact="工作" /></button>
          <button aria-current={view === "hosts" ? "page" : undefined} aria-label={t("主机")} className={view === "hosts" ? "active" : ""} onClick={() => { setView("hosts"); }}><Server size={16} /><NavText full="主机" compact="主机" /></button>
          {(pendingCount > 0 || !!dashboard.pendingCommits?.length || view === "approvals") && <button aria-current={view === "approvals" ? "page" : undefined} aria-label={pendingCount > 0 ? `${t("待处理")} ${pendingCount}` : t("待处理")} className={view === "approvals" ? "active" : ""} onClick={() => { setView("approvals"); }}><KeyRound size={16} /><NavText full="待处理" compact="待办" />{pendingCount > 0 && <span className="nav-count">{pendingCount}</span>}</button>}
          <button aria-current={view === "scheduled" ? "page" : undefined} aria-label={t("定时任务")} className={view === "scheduled" ? "active" : ""} onClick={() => openScheduled()}><Clock3 size={16}/><NavText full="定时任务" compact="定时" /></button>
          <button aria-current={view === "usage" ? "page" : undefined} aria-label={t("消耗")} className={view === "usage" ? "active" : ""} onClick={() => { setView("usage"); }}><BarChart3 size={16} /><NavText full="消耗" compact="消耗" /></button>
          <button aria-current={view === "security" ? "page" : undefined} aria-label={t("设置")} className={view === "security" ? "active" : ""} onClick={() => { setSettingsMachineId(undefined); setView("security"); }}><Settings size={16} /><NavText full="设置" compact="设置" /></button>
          {dashboard.user.platformAdmin === true && <button aria-current={view === "admin" ? "page" : undefined} aria-label={t("管理")} className={view === "admin" ? "active" : ""} onClick={() => setView("admin")}><ShieldCheck size={16} /><NavText full="管理" compact="管理" /></button>}
        </nav>
        <WorldClocks side="right" />
        <div className="topbar-actions"><button type="button" className="global-search-trigger" aria-label={t("全局会话搜索")} title={t("全局会话搜索")+" (Ctrl / ⌘ K)"} onClick={()=>setGlobalSearch('')}><Search size={17}/><span>{t("搜索")}</span><kbd>⌘ / Ctrl K</kbd></button>{buzhouDesktop && view === "fleet" && <BuzhoushanBroadcastControl enabled={broadcastCanvas} onChange={setBroadcastCanvas}/>} {buzhouDesktop && view === "fleet" && <button type="button" className="buzhou-focus-toggle" aria-pressed={streamFocus} title={t("聚焦任务与过程；不会隐藏对话和输出中的敏感内容")} onClick={()=>setStreamFocus(!streamFocus)}>{streamFocus?t("退出直播聚焦"):t("直播聚焦")}</button>}<PanelVoiceControl liveInteractions={liveTheme} machines={dashboard.machines} onOpenSession={id=>{setView("fleet");selectSession(id);}}/><LanguageSwitcher compact /><span className="account-label">{displayName(dashboard.user.displayName)}</span><IconButton label={t("退出登录")} onClick={async () => { try { await api.logout(); window.dispatchEvent(new Event("agentfleet:logout")); applyDashboard(undefined); setConnected(false); } catch (error) { toast("danger", errorMessage(error)); } }}><LogOut size={16} /></IconButton></div>
      </header>
      <RouteLoadBoundary key={view}>
      <Suspense fallback={<section className="wide-view" role="status">{t("正在加载…")}</section>}>
      {view === "swarm" && route.sessionId ? <SwarmBoard key={dashboard.user.id + ":" + route.sessionId} sessionId={route.sessionId} onReturn={()=>selectSession(route.sessionId)}/> : view === "conclusions" && route.sessionId ? <ConclusionTimeline key={dashboard.user.id + ":" + route.sessionId} sessionId={route.sessionId} onReturn={()=>selectSession(route.sessionId)}/> : view === "fleet" ? <div className={`fleet-layout${catalogCollapsed ? " fleet-layout--catalog-collapsed" : ""}`}>
        <MachineRail machines={dashboard.machines} sessions={dashboard.activitySessions ?? dashboard.sessions} connected={connected && !connectionFailed} selectedId={selectedMachineId} onSession={selectSession} onHost={id => navigate({ view: "hosts", machineId: id })} onSelect={selectMachine} onPair={() => setPairOpen(true)} />
        <main className="fleet-main">
          <div className="catalog-toggle-bar"><button type="button" className="catalog-search-trigger" title={t("跨主机搜索会话与正文")} aria-label={t("跨主机搜索会话与正文")} aria-haspopup="dialog" onClick={()=>setGlobalSearch('')}><Search size={17} aria-hidden="true"/><span>{t("跨主机搜索会话与正文")}</span></button><button type="button" className="catalog-toggle" aria-label={catalogCollapsed ? t("展开项目与会话") : t("收起项目与会话")} title={catalogCollapsed ? t("展开项目与会话") : t("收起项目与会话，让对话更宽")} aria-expanded={!catalogCollapsed} aria-controls="workbench-catalog" onClick={() => setCatalogCollapsed((value) => !value)}>{catalogCollapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}<span>{catalogCollapsed ? t("展开") : t("收起列表")}</span></button></div>
          <div id="workbench-catalog" className="fleet-catalog-content" role="region" aria-label={t("项目与会话列表")} tabIndex={0}>
          {selectedMachine && <><MachineSummaryHeader key={JSON.stringify([dashboard.user.id, dashboard.user.clientSessionId])} machine={selectedMachine} showUsage={catalogVisible} onAliasChange={updateMachineAlias} provider={selectedProvider} onProviderChange={selectProvider} onConfigure={() => setView("hosts")} />{selectedMachine.discovery?.state !== "ready" && <DiscoveryStatus discovery={selectedMachine.discovery} />}</>}
          {route.machineId && !selectedMachine ? <section role="status"><h1>{t("该主机不存在或已移除")}</h1><p>{t("请从左侧选择其他主机，或添加新主机。")}</p></section> : <WorkspaceCatalog
            key={JSON.stringify([dashboard.user.id, dashboard.user.clientSessionId])}
            machineId={selectedMachineId} provider={selectedProvider} selectedSession={catalogSession}
            visible={catalogVisible} knownProjects={selectedMachine?.projects} knownSessions={dashboard.sessions} activitySessions={dashboard.activitySessions}
            reconciledAt={dashboard.serverTime} refreshKey={JSON.stringify([catalogRevision, selectedMachine?.name])}
            onSelect={selectSession} onCreate={openCreate} onCreateProject={() => { setRegistrationSource(undefined); setCreateProjectOpen(true); }}
            onConfigureProject={project => { setRegistrationSource(project); setCreateProjectOpen(true); }}
            onSchedule={project => openScheduled(project.id)} />}
          </div>
        </main>
        <HostSessions key={`${dashboard.user.id}:${dashboard.user.clientSessionId}`} machine={selectedMachine} provider={hostProviderFilters[selectedMachineId ?? ""] ?? "all"} onProviderChange={provider=>{
          if(!selectedMachineId)return;
          setHostProviderFilters(current=>({...current,[selectedMachineId]:provider}));
          // This picker filters session choices; only selecting a session navigates.
        }} sessions={dashboard.activitySessions ?? dashboard.sessions} selectedId={selectedSessionId} detail={detail} onSelect={selectSession} onBrowse={()=>{setStreamFocus(false);setCatalogCollapsed(false);}} onCreate={()=>openCreate()}>
        <SessionInspector onOpenSwarm={id=>navigate({view:"swarm",sessionId:id})} onSearchSessions={setGlobalSearch} onOpenConclusions={id=>navigate({view:"conclusions",sessionId:id})} searchVisit={searchVisit} searchEventId={route.eventId} onReturnToLatest={()=>navigate({view:"fleet",sessionId:selectedSessionId},true)} machine={dashboard.machines.find(item => item.id === displayedSession?.machineId)} onOpenSession={id => { if(routeRef.current.sessionId===displayedSession?.id)selectSession(id); void loadDashboard(true); }} catalogExpanded={!streamFocus && !catalogCollapsed} onBrowseSessions={()=>{if(streamFocus){setStreamFocus(false);setCatalogCollapsed(false);}else setCatalogCollapsed(value=>!value);}} referenceCandidates={dashboard.sessions} detail={displayedSession && detail?.session.id === displayedSession.id ? detail : undefined} sendPreview={sendPreview} loading={detailLoading} draftOwner={dashboard.user.id} onLoadHistory={() => void loadEarlierHistory()} historyLoading={historyLoading} onRefresh={() => loadDetail(selectedSessionId, true)} onClaim={claimSession} onContinueManaged={continueInManagedSession} onReleaseManagement={releaseManagement} onSend={sendPrompt} onQueue={queuePrompt} onSteer={steerPrompt} onCancelQueued={cancelQueuedTurn} onCancel={cancelTurn} onApproval={decideApproval} onSchedule={() => { if (displayedSession) openScheduled(displayedSession.projectId,displayedSession.id); }} onNewSession={() => { if (displayedSession) openCreate({ id: displayedSession.projectId, machineId: displayedSession.machineId, alias: displayedSession.projectAlias, provider: displayedSession.provider ?? selectedProvider, pathHint: displayedSession.projectPath ?? t("当前会话项目"), repoRoot: displayedSession.projectRepoRoot, gitBranch: displayedSession.projectBranch, syncContent: true, retentionDays: 7 }); }} onClose={() => selectSession(undefined)} />
        </HostSessions>
        {buzhouDesktop && <BuzhoushanScreensaver detail={detail} sessions={dashboard.activitySessions ?? dashboard.sessions} connected={connected && !connectionFailed} onRefresh={loadDashboard}/>}
        {buzhouDesktop && <footer className="buzhou-status"><strong>{t("不周山")}</strong>{broadcastCanvas&&<BuzhoushanBroadcastStatus/>}<FleetStatus machines={dashboard.machines} sessions={dashboard.activitySessions ?? dashboard.sessions} connected={connected && !connectionFailed} onSession={selectSession} onMachine={id => navigate({ view: "hosts", machineId: id })} /><span>{selectedMachine?.maintenance?t("维护中 · 等待安全重启"):selectedMachine?.reachability === "live"?t("主机在线"):t("主机未就绪")}</span><span>{displayName(displayedSession?.projectAlias)}</span><span className="buzhou-status__right">{displayedSession ? agentName(displayedSession.provider) : t("选择一个会话")}</span><span>{t("真实执行记录")}</span></footer>}
      </div> : view === "hosts" ? <HostsView canManageSsh={dashboard.user.platformAdmin === true} onConfigure={id => { setSettingsMachineId(id); setView("security"); }} machines={dashboard.machines} selectedId={selectedMachineId} onSelect={selectMachine} onPair={() => setPairOpen(true)} onRemove={setRemoveMachine} onChanged={refreshAll} renderCompatibility={(machine) => <CompatibilityProfileCard machine={machine} profile={dashboard.compatibilityProfile} />} /> : view === "approvals" ? <ApprovalsView approvals={dashboard.pendingApprovals} pendingCommits={dashboard.pendingCommits} onDismiss={dismissCommit} onMute={muteDirectory} onNew={createForDirectory} onOpen={openApproval} onBack={() => setView("fleet")} /> : view === "scheduled" ? <ScheduledTasksView machines={dashboard.machines} initialProjectId={schedulePrefill.projectId} initialSessionId={schedulePrefill.sessionId} onSession={selectSession} onToast={toast} /> : view === "usage" ? <UsageView machines={dashboard.machines} selectedId={selectedMachineId} onSelect={id=>navigate({view:"usage",machineId:id})} onSession={selectSession} /> : view === "admin" ? dashboard.user.platformAdmin === true ? <AdminView /> : <section className="wide-view"><h1>{t("无权访问管理页面")}</h1><button className="button button--quiet" onClick={() => setView("fleet")}>{t("返回工作台")}</button></section> : <SettingsView onSectionChange={section=>navigate({view:"security",section})} initialSection={route.section} initialMachineId={settingsMachineId} dashboard={dashboard} onUpdated={refreshAll} onToast={toast} />}
      </Suspense>
      </RouteLoadBoundary>
      <RouteLoadBoundary><Suspense fallback={null}>
      {globalSearch!==undefined&&<GlobalSessionSearch initialQuery={globalSearch} machines={dashboard.machines} onClose={()=>setGlobalSearch(undefined)} onSelect={item=>{setMachineProviders(current=>({...current,[item.machineId]:item.provider as ProviderId}));navigate({view:'fleet',sessionId:item.id,...(item.eventId?{eventId:item.eventId}:{})});}}/>}
      {(pairOpen || pairVisited) && <PairMachineDialog open={pairOpen} onClose={() => setPairOpen(false)} onPaired={(machineId) => { if (machineId) navigate({ view: "fleet", machineId }); void loadDashboard(); }} onToast={toast} />}
      </Suspense></RouteLoadBoundary>
      <RemoveMachineDialog machine={removeMachine} onClose={() => setRemoveMachine(undefined)} onRemoved={() => loadDashboard(true)} onToast={toast} />
      <CreateSessionDialog open={createOpen} provider={selectedProvider} machines={providerMachines} selectedMachineId={selectedMachineId} initialProject={createProject} onClose={() => setCreateOpen(false)} onToast={toast} onCreate={async (machineId, projectId, title, worktree) => {
        const origin=routeRef.current;
        if (worktree) {
          const name = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
          const lane = await startLaneSession(projectId, machineId, { ...worktree, ...(!worktree.name && name.length >= 3 ? { name: `${name}-${crypto.randomUUID().slice(0, 4)}` } : {}) }, title);
          setCatalogRevision(value => value + 1);
          if(origin===routeRef.current){setSelectedMachineId(machineId);selectSession(lane.sessionId);}
          toast(lane.setup?.ran && !lane.setup.ok ? "danger" : "success", lane.setup?.ran && !lane.setup.ok ? t("工作树 {0} 已创建，但环境准备脚本失败", lane.branch) : t("已在工作树 {0} 中创建会话", lane.branch));
          void loadDashboard(true); return;
        }
        const result = await api.createSession(machineId, projectId, title);
        setCatalogRevision(value => value + 1);
        if (origin === routeRef.current) { setSelectedMachineId(machineId); selectSession(result.session.id); }
        toast("success", t("受管会话已创建"));
        void loadDashboard(true);
      }} />
      {createProjectOpen && <RouteLoadBoundary><Suspense fallback={<p role="status">{t("正在加载…")}</p>}><CreateProjectDialog machines={dashboard.machines} selectedMachineId={selectedMachineId}
        source={registrationSource} onClose={() => setCreateProjectOpen(false)} onRegistered={async (alias, hidden, discoveryReady) => {
          setCatalogRevision(value => value + 1);
          await loadDashboard(true);
          const message = registrationSource ? t("项目 {0} 已同步", alias) : t("项目 {0} 已添加", alias);
          toast("success", hidden ? t("{0}。其中 {1} 项隐藏，请检查归档状态。", message, hidden)
            : discoveryReady ? message : t("{0}。宿主机正在同步会话状态。", message));
        }} /></Suspense></RouteLoadBoundary>}
      <div className="toast-stack" aria-live="polite">{toasts.map((item) => <div className={`toast toast--${item.tone}`} key={item.id}>{item.tone === "success" ? <Check size={16} /> : item.tone === "danger" ? <OctagonX size={16} /> : <CircleDot size={16} />}<span>{systemText(item.message)}</span></div>)}</div>
    </div></ArchiveProvider></FavoriteAction.Provider></ProgressScope.Provider></FileDraftContext.Provider>
  );
}

export default App;
