import { SessionRename } from "./SessionRename";
import { SessionFavorite } from "./SessionFavorite";
import { ArchiveButton } from "./PanelArchives";
import { isWorktree, projectFamilies, sessionLocation, worktreeName } from "../lib/project-tree";
import { providerName, type ProviderId } from "../lib/provider-catalog";
import { displayName } from "../lib/display-name";
import { agentName } from "../lib/agent-provider";
import { UsageButton, type UsageCardState } from "./UsageButton";
import { SessionOwnershipBadge } from "./SessionOwnershipBadge";
import { t, locale, systemText } from "../i18n";
import { ChevronLeft, ChevronRight, Clock3, FolderGit2, GitBranch, LoaderCircle, Plus, RefreshCw, Search, Settings2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../lib/api";
import { ApiError, type FleetSession, type Page, type Project } from "../lib/types";

function pageUnavailable(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 410].includes(error.status);
}

function sessionDate(value: string, format: Intl.DateTimeFormat) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? date.toString() : format.format(date);
}

function SessionRows({ sessions, selectedId, onSelect, compact = false }: { sessions: FleetSession[]; selectedId?: string; onSelect: (id: string) => void; compact?: boolean }) {
  const language = locale();
  const formats = useMemo(() => ({
    date: new Intl.DateTimeFormat(language, { month: "numeric", day: "numeric" }),
    tokens: new Intl.NumberFormat(language),
    compactTokens: new Intl.NumberFormat(language, { notation: "compact", maximumFractionDigits: 1 }),
  }), [language]);
  return <div className="session-list">{sessions.map((session) => <div key={session.id} className="session-archive-row"><button type="button" className={`session-row${selectedId === session.id ? " session-row--active" : ""}`} onClick={() => onSelect(session.id)}>
    <div className="session-row__top"><strong>{displayName(session.title)}</strong><span className="session-time">{sessionDate(session.lastActivityAt, formats.date)}</span></div>
    {!compact && <div className="session-row__meta"><span>{displayName(session.machineName)} · {agentName(session.provider)} · {displayName(sessionLocation(session))}</span></div>}
    <div className="session-row__bottom">
      <span className="state-pill">{session.state.unknownFreeze ? t("结果待核验") : session.state.reachability !== "live" ? t("离线") : session.state.waitReason === "approval" ? t("等待确认") : session.state.waitReason === "user_input" ? t("等待回答") : session.state.currentTurn === "in_progress" ? t("正在执行") : t("空闲")}</span>
      <span className="history-mark">{session.state.history === "complete" ? t("完整历史") : session.state.history === "partial" ? t("部分历史") : t("历史摘要")}</span>
      <SessionOwnershipBadge ownership={session.state.ownership} />
      {!compact && <span className="session-row__tokens" title={t("总消耗 {0} tokens",session.recordedTokens==null?"—":formats.tokens.format(session.recordedTokens))+" · "+t("本周消耗 {0} tokens",session.weeklyTokens==null?"—":formats.tokens.format(session.weeklyTokens))+(session.weeklyBoundaryIncomplete?" · "+t("跨越重置时刻且无法精确拆分的用量未计入本轮。"):"")}><span>{t("累计 {0}",session.recordedTokens==null?"—":formats.compactTokens.format(session.recordedTokens))}</span>{" · "}<span>{t("本周 {0} tokens",session.weeklyTokens==null?"—":formats.compactTokens.format(session.weeklyTokens))}</span>{session.weeklyBoundaryIncomplete?" *":""}</span>}
    </div>
  </button><SessionFavorite session={session}/><SessionRename session={session} /><ArchiveButton kind="session" id={session.id}/></div>)}</div>;
}

function Activity({ projects }: { projects: Project[] }) {
  const sum = projects.reduce((a,p)=>({running:a.running+(p.activity?.running??0),waiting:a.waiting+(p.activity?.waiting??0),uncertain:a.uncertain+(p.activity?.uncertain??0)}),{running:0,waiting:0,uncertain:0});
  return <span className="catalog-family-activity">{sum.running>0&&<span>{t('执行中 {0}',sum.running)}</span>}{sum.waiting>0&&<span>{t('等待确认 {0}',sum.waiting)}</span>}{sum.uncertain>0&&<span>{t('待核验 {0}',sum.uncertain)}</span>}</span>;
}
// The dashboard covers recent and active sessions. A slower visible-only repair
// also covers changes to older sessions and projects beyond its first page.
const RECONCILE_MS = 5 * 60_000;
const REOPEN_MS = 15_000;

function subscribeVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

function catalogSessionChanges(sessions: FleetSession[], machineId: string | undefined, provider: ProviderId) {
  const projects = new Map<string, string[]>();
  const uncertain: string[] = [];
  const previews = new Map<string, FleetSession[]>();
  for (const session of sessions) {
    if ((machineId && session.machineId !== machineId) || (session.provider ?? "codex") !== provider) continue;
    const recent = previews.get(session.projectId) ?? [];
    if (recent.length < 5) recent.push(session);
    previews.set(session.projectId, recent);
    const state = session.state;
    const key = JSON.stringify([session.id, session.favoriteKind, session.title, session.lastActivityAt, session.recordedTokens,
      session.weeklyTokens, session.weeklyBoundaryIncomplete, session.projectAlias, session.projectBranch, state.ownership, state.currentTurn,
      state.reachability, state.history, state.waitReason, state.unknownFreeze]);
    const rows = projects.get(session.projectId) ?? [];
    rows.push(key);
    projects.set(session.projectId, rows);
    if (state.currentTurn === "unknown" || state.unknownFreeze) {
      uncertain.push(JSON.stringify([session.projectId, session.id, state.currentTurn, state.unknownFreeze]));
    }
  }
  return {
    previews,
    byProject: new Map([...projects].map(([id, rows]) => [id, rows.sort().join("\n")])),
    uncertain: uncertain.sort().join("\n"),
  };
}

type SessionWindow = { page: Page<FleetSession>; pages: number; key: string; receivedAt: number; retry: number };
type ProjectWindow = { page: Page<Project>; key: string; ids: Set<string>; receivedAt: number };
type UsageWindow = { key: string; cards: Map<string, UsageCardState>; receivedAt: number };
interface HostCatalogCache {
  projects?: ProjectWindow;
  sessions: Map<string, SessionWindow>;
  usage?: UsageWindow;
}

function fresh<T extends { receivedAt: number }>(entry: T | undefined): entry is T {
  return !!entry && Date.now() - entry.receivedAt < REOPEN_MS;
}

function resolvePreviewProjects(projects: Project[], machineId: string | undefined, provider: ProviderId): Project[] {
  const rows = projects.filter(row => (!machineId || row.machineId === machineId) && (row.provider ?? "codex") === provider);
  const rootKey = (host: string, path: string) => JSON.stringify([host, path]);
  const roots = new Map<string, string>();
  for (const row of rows) {
    if (isWorktree(row)) continue;
    const key = rootKey(row.machineId, row.pathHint);
    const previous = roots.get(key);
    if (!previous || row.id < previous) roots.set(key, row.id);
  }
  return rows.map(row => isWorktree(row) && row.repoRoot ?
    { ...row, parentProjectId: roots.get(rootKey(row.machineId, row.repoRoot)) ?? null } : row);
}

function previewFamilies(rows: Project[], includeProjectId?: string) {
  const all = projectFamilies(rows);
  const firstPage = all.slice(0, 8);
  if (!includeProjectId || firstPage.some(({ project, worktrees }) => project.id === includeProjectId || worktrees.some(w => w.id === includeProjectId))) {
    return firstPage;
  }
  const pinned = all.find(({ project, worktrees }) => project.id === includeProjectId || worktrees.some(w => w.id === includeProjectId));
  return pinned ? [...firstPage, pinned] : firstPage;
}

interface CatalogRefresh {
  cache: HostCatalogCache;
  enabled: boolean;
  visible: boolean;
  key: string;
  byProject: Map<string, string>;
  previews: Map<string, FleetSession[]>;
  usage: Map<string, UsageCardState>;
}
function ProjectGroup({ project, worktrees = [], parent, expanded, expandedIds, selectedId, refresh, onToggle, onSelect, onCreate, onSchedule, onConfigureProject }: { project: Project; worktrees?: Project[]; parent?: Project; expanded: boolean; expandedIds: Set<string>; selectedId?: string; refresh: CatalogRefresh; onToggle: (id: string) => void; onSelect: (id: string) => void; onCreate: (project: Project) => void; onSchedule?: (project: Project) => void; onConfigureProject?: (project: Project) => void }) {
  const lane = isWorktree(project);
  const groupId = `${project.id}:worktrees`;
  const lanesOpen = expandedIds.has(groupId);
  const mainOpen = !worktrees.length || !expandedIds.has(`${project.id}:main-collapsed`);
  const sessionKey = refresh.byProject.get(project.id);
  const cacheKey = JSON.stringify([project.id, refresh.key, sessionKey]);
  const saved = refresh.cache.sessions.get(project.id);
  const initial = refresh.enabled && fresh(saved) && saved.key === cacheKey ? saved : undefined;
  const [page, setPage] = useState<Page<FleetSession>>(initial?.page ?? { items: [], nextCursor: null });
  const snapshotRef = useRef(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [loaded, setLoaded] = useState(Boolean(initial));
  const [pageCount, setPageCount] = useState(1);
  const [sessionPage, setSessionPage] = useState(0);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const lastLoadedPage = Math.max(0, Math.ceil(page.items.length / 5) - 1);
  const visiblePage = Math.min(sessionPage, lastLoadedPage);
  const hasNextPage = visiblePage < lastLoadedPage || Boolean(page.nextCursor);
  const changeSessionPage = (direction: number) => {
    if (loading || (direction < 0 ? visiblePage === 0 : !hasNextPage)) return;
    const next = visiblePage + direction;
    setSessionPage(next);
    if (next > lastLoadedPage) setPageCount(count => count + 1);
  };
  // These rows already arrived in this account's dashboard. The project page
  // supplies authoritative ordering, pagination and older sessions.
  const displayedItems = !loaded && !error ? refresh.previews.get(project.id) ?? page.items : page.items;
  useEffect(() => {
    if (!refresh.enabled) {
      snapshotRef.current = undefined;
      refresh.cache.sessions.delete(project.id);
      return;
    }
    if (!expanded || !mainOpen) return;
    const key = cacheKey;
    const snapshot = snapshotRef.current;
    if (snapshot?.key === key && snapshot.retry === retry && Date.now() - snapshot.receivedAt < REOPEN_MS &&
      (snapshot.pages >= pageCount || !snapshot.page.nextCursor)) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    // A page action appends to the current window. An invalidation still
    // reconciles the loaded window atomically in case ordering has changed.
    const append = snapshot?.key === key && snapshot.page.nextCursor && snapshot.pages < pageCount;
    void (async () => {
      const items = new Map<string, FleetSession>(append ? snapshot!.page.items.map(item => [item.id,item]) : []);
      let cursor = append ? snapshot!.page.nextCursor : null;
      let pages = append ? snapshot!.pages : 0;
      while (pages < pageCount) {
        const next = await api.sessions({ projectId: project.id, limit: 30, ...(cursor ? { cursor } : {}) }, controller.signal);
        if (controller.signal.aborted) return;
        for (const item of next.items) items.set(item.id, item);
        pages++;
        cursor = next.nextCursor;
        if (!cursor) break;
      }
      const nextPage = { items: [...items.values()], nextCursor: cursor };
      snapshotRef.current = { page:nextPage, pages, key, receivedAt:Date.now(), retry };
      // Retain only the first window across host switches so old pages of history
      // do not accumulate as the user browses.
      if (pages === 1) {
        if (refresh.cache.sessions.size >= 16) refresh.cache.sessions.delete(refresh.cache.sessions.keys().next().value!);
        refresh.cache.sessions.set(project.id, snapshotRef.current);
      } else refresh.cache.sessions.delete(project.id);
      setPage(nextPage);
      if (!cursor) setSessionPage(current => Math.min(current, Math.max(0, Math.ceil(items.size / 5) - 1)));
      setLoaded(true); setError("");
    })().catch((reason) => {
      if (controller.signal.aborted) return;
      if (pageUnavailable(reason)) {
        snapshotRef.current = undefined;
        refresh.cache.sessions.delete(project.id);
        setPage({ items: [], nextCursor: null });
        setLoaded(false);
      }
      setError(reason.message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [project.id, expanded, mainOpen, refresh.enabled, refresh.key, sessionKey, retry, pageCount]);
  const configureProject = onConfigureProject && <button type="button" className="button button--quiet"
    aria-haspopup="dialog" onClick={() => onConfigureProject(project)}><Settings2 size={15} />{t("配置项目")}</button>;
  const actions = <div className="project-session-group__actions"><button type="button" className="project-create-session" aria-label={displayName(t("在 {0} 新建会话", project.alias))} onClick={() => onCreate(project)}><Plus size={16} /><span>{t("新会话")}</span></button>{onSchedule && <button type="button" className="project-create-session" aria-label={displayName(t("管理 {0} 的定时任务", project.alias))} onClick={() => onSchedule(project)}><Clock3 size={15} aria-hidden="true"/><span>{t("定时任务")}</span></button>}{lane ? <button type="button" className="project-create-session catalog-worktree-more" aria-expanded={detailsOpen} aria-controls={`catalog-worktree-details-${project.id}`} onClick={() => setDetailsOpen(value => !value)}>{t("更多")}<ChevronRight size={14} className={detailsOpen ? "catalog-expanded" : ""} /></button> : <>{configureProject}<ArchiveButton kind="project" id={project.id}/></>}</div>;
  return <section className={`project-session-group${lane ? " project-session-group--worktree" : ""}`} aria-busy={loading}>
    <div className="catalog-project-heading"><button className="project-session-group__heading" type="button" aria-expanded={expanded} onClick={()=>onToggle(project.id)}>{lane ? <GitBranch size={16} /> : <FolderGit2 size={16} />}<span className="project-session-group__copy"><strong>{displayName(lane ? worktreeName(project,parent) : project.alias)}{worktrees.length>0&&<span className="catalog-worktree-count">{t("工作树 · {0}",worktrees.length)}</span>}{(!lane || !parent) && <span className="project-agent-label">{agentName(project.provider)}</span>}</strong>{lane ? <span className="catalog-worktree-branch" title={project.gitBranch || t("未上报")}>{t('分支：{0}',project.gitBranch || t('未上报'))}</span> : <span>{displayName(project.pathHint)}</span>}<Activity projects={[project,...worktrees]} /></span><ChevronRight className={expanded ? "catalog-expanded" : ""} size={17} /></button>
      {!lane && refresh.visible && <div className="project-usage">{worktrees.length>0&&<small>{t('项目汇总（含工作树）')}</small>}<UsageButton scope="project" id={project.id} provider={project.provider} includeWorktrees={worktrees.length>0} onSession={onSelect} summary={refresh.usage.get(project.id) ?? {}}/></div>}
    </div>
    {lane && <div className="catalog-worktree-actions">
      {actions}
      {detailsOpen && <div id={`catalog-worktree-details-${project.id}`} className="catalog-worktree-details">
        <div className="catalog-worktree-path"><small>{t("目录详情")}</small><code>{displayName(project.pathHint)}</code><small>{t('分支：{0}', project.gitBranch || t('未上报'))}</small>{!parent && <small>{t('所属项目：{0}', displayName(project.repoRoot!))}</small>}</div>
        {configureProject}
        <ArchiveButton kind="project" id={project.id}/>
      </div>}
    </div>}
    {expanded && worktrees.length>0&&<button type="button" className="catalog-worktrees-toggle catalog-main-toggle" aria-label={t("主目录会话")} aria-expanded={mainOpen} aria-controls={`catalog-project-${project.id}`} onClick={()=>onToggle(`${project.id}:main-collapsed`)}><ChevronRight size={16} className={mainOpen?'catalog-expanded':''}/><FolderGit2 size={16}/><strong>{t('主目录会话')}</strong><Activity projects={[project]}/></button>}
    {expanded && mainOpen && <div id={`catalog-project-${project.id}`} className="project-session-group__children">{error && <p className="catalog-error" role="alert">{systemText(error)}<button type="button" onClick={() => setRetry((value) => value + 1)}>{t("重试")}</button></p>}<div
      className={!lane ? "catalog-main-session-pages" : undefined}
      onTouchStart={event => {
        suppressClick.current = false;
        swipeStart.current = !lane && event.touches.length === 1
          ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
      }}
      onTouchMove={event => {
        const start = swipeStart.current;
        if (!start) return;
        if (event.touches.length !== 1 || Math.abs(event.touches[0].clientY - start.y) > 30) swipeStart.current = null;
      }}
      onTouchCancel={() => { swipeStart.current = null; }}
      onTouchEnd={event => {
        const start = swipeStart.current;
        swipeStart.current = null;
        if (!start || !event.changedTouches.length) return;
        const dx = event.changedTouches[0].clientX - start.x;
        const dy = event.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 2) {
          suppressClick.current = true;
          changeSessionPage(dx < 0 ? 1 : -1);
        }
      }}
      onClickCapture={event => {
        if (suppressClick.current && event.detail !== 0) {
          event.preventDefault(); event.stopPropagation(); suppressClick.current = false;
        }
      }}
    ><SessionRows compact={lane} sessions={lane ? displayedItems : displayedItems.slice(visiblePage * 5, visiblePage * 5 + 5)} selectedId={selectedId} onSelect={onSelect} /></div>{loading && !loaded && !displayedItems.length ? <div className="catalog-loading"><LoaderCircle className="spin" size={16} />{t("正在读取会话")}</div> : loaded && page.items.length === 0 && !error ? <p className="catalog-empty">{lane ? t("暂无会话，可在此工作树新建会话。") : t("暂无会话，点击下方新会话开始。")}</p> : null}{lane && page.nextCursor && <button className="catalog-more" type="button" disabled={loading} onClick={() => setPageCount((count) => count + 1)}>{t("加载更多会话")}</button>}{!lane && (visiblePage > 0 || hasNextPage) && <nav className="project-pagination" aria-label={t("会话分页")}>
      <span className="project-pagination__range" aria-live="polite">{page.nextCursor ? t("第 {0} 页", visiblePage + 1) : t("第 {0} / {1} 页", visiblePage + 1, lastLoadedPage + 1)}</span>
      <span className="project-pagination__actions">
        <button type="button" aria-label={t("上一页")} disabled={visiblePage === 0 || loading} onClick={() => changeSessionPage(-1)}><ChevronLeft size={15} /></button>
        <button type="button" aria-label={t("下一页")} disabled={!hasNextPage || loading} onClick={() => changeSessionPage(1)}><ChevronRight size={15} /></button>
      </span>
    </nav>}{!lane && actions}
    </div>}
    {expanded && worktrees.length>0 && <div className="catalog-worktrees"><button type="button" className="catalog-worktrees-toggle" aria-expanded={lanesOpen} aria-controls={groupId} onClick={()=>onToggle(groupId)}><ChevronRight size={16} className={lanesOpen?"catalog-expanded":""}/><GitBranch size={16}/><strong>{t('工作树 · {0}',worktrees.length)}</strong><Activity projects={worktrees}/></button>{lanesOpen&&<div id={groupId} className="catalog-worktrees-list">{worktrees.map(child=><ProjectGroup key={child.id} project={child} parent={project} expanded={expandedIds.has(child.id)} expandedIds={expandedIds} selectedId={selectedId} refresh={refresh} onToggle={onToggle} onSelect={onSelect} onCreate={onCreate} onSchedule={onSchedule} onConfigureProject={onConfigureProject}/>)}</div>}</div>}
  </section>;
}

interface WorkspaceCatalogProps {
  provider?: ProviderId;
  machineId?: string;
  selectedSession?: FleetSession;
  refreshKey: string;
  visible?: boolean;
  knownProjects?: Project[];
  knownSessions?: FleetSession[];
  activitySessions?: FleetSession[];
  reconciledAt?: string;
  onSelect: (id: string) => void;
  onCreate: (project?: Project) => void;
  onCreateProject?: () => void;
  onConfigureProject?: (project: Project) => void;
  onSchedule?: (project: Project) => void;
}

export function WorkspaceCatalog(props: WorkspaceCatalogProps) {
  // App keys this owner by login. Switching hosts remounts only the view; no
  // retained component polls, subscribes or fetches while it is off screen.
  const [hosts] = useState(() => new Map<string, HostCatalogCache>());
  const hostKey = JSON.stringify([props.machineId, props.provider ?? "codex"]);
  const cache = useMemo(() => {
    const current = hosts.get(hostKey) ?? { sessions: new Map<string, SessionWindow>() };
    hosts.delete(hostKey);
    if (hosts.size >= 8) hosts.delete(hosts.keys().next().value!);
    hosts.set(hostKey, current);
    return current;
  }, [hosts, hostKey]);
  useEffect(() => subscribeVisibility(() => {
    if (document.visibilityState === "hidden") {
      for (const entry of hosts.values()) { delete entry.projects; delete entry.usage; entry.sessions.clear(); }
    }
  }), [hosts]);
  return <HostCatalog key={hostKey} {...props} cache={cache} />;
}

function HostCatalog({
  provider = "codex", machineId, selectedSession, refreshKey, visible = true,
  knownProjects, knownSessions, activitySessions, reconciledAt, onSelect, onCreate, onCreateProject, onSchedule, onConfigureProject, cache,
}: WorkspaceCatalogProps & { cache: HostCatalogCache }) {
  const foreground = useSyncExternalStore(subscribeVisibility, () => document.visibilityState !== "hidden", () => true);
  const enabled = visible && foreground;
  const firstReconcile = useRef(Date.parse(reconciledAt ?? ""));
  const interval = Math.floor((Date.parse(reconciledAt ?? "") - firstReconcile.current) / RECONCILE_MS) || 0;
  const repairKey = JSON.stringify([refreshKey, interval]);
  const changes = useMemo(() => catalogSessionChanges(enabled ? knownSessions ?? [] : [], machineId, provider), [enabled, knownSessions, machineId, provider]);
  // Git status and turn transitions do not change which families are on a page.
  const localProjects = useMemo(() => knownProjects?.filter(p =>
    (!machineId || p.machineId === machineId) && (p.provider ?? "codex") === provider), [knownProjects, machineId, provider]);
  const projectKey = useMemo(() => enabled ? JSON.stringify(localProjects?.map(({gitBranch, gitDirty, activity, ...identity}) => identity))
    : undefined, [enabled, localProjects]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [previous, setPrevious] = useState<(string | null)[]>([]);
  const [projectPage, setProjectPage] = useState(1);
  const [matches, setMatches] = useState<Page<FleetSession>>({ items: [], nextCursor: null });
  const [expanded, setExpanded] = useState(new Set<string>());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const scopeKey = JSON.stringify([machineId, provider, query, filter, cursor, projectPage]);
  const searching = Boolean(query.trim() || filter);
  const sessionKey = useMemo(() => searching ? JSON.stringify([...changes.byProject].sort(([a], [b]) => a.localeCompare(b))) : changes.uncertain,
    [searching, changes]);
  const includeProjectId = !searching && selectedSession && (!machineId || selectedSession.machineId === machineId) &&
    (selectedSession.provider ?? "codex") === provider ? selectedSession.projectId : undefined;
  const pageKey = JSON.stringify([scopeKey, repairKey, sessionKey, projectKey, retry]);
  const saved = cache.projects;
  const initial = enabled && fresh(saved) && saved.key === pageKey && (!includeProjectId || saved.ids.has(includeProjectId)) ? saved : undefined;
  const [projects, setProjects] = useState<Page<Project>>(initial?.page ?? { items: [], nextCursor: null });
  const [loadedKey, setLoadedKey] = useState(initial ? scopeKey : undefined);
  const loaded = loadedKey === scopeKey;
  const lastProjectPage = useRef<{ key: string; ids: Set<string> } | undefined>(initial);
  const storageKey = `agentfleet.project-tree:${machineId ?? "all"}:${provider}`;
  const revealed = useRef('');
  useEffect(() => {
    setCursor(null); setPrevious([]); setProjectPage(1); setQuery(''); setFilter(''); revealed.current='';
    try { revealed.current=localStorage.getItem(`${storageKey}:selection`)??''; } catch { /* Browsing without storage remains supported. */ }
    try { const saved:unknown=JSON.parse(localStorage.getItem(storageKey)??'[]');setExpanded(new Set(Array.isArray(saved)?saved.filter((v):v is string=>typeof v==='string'):[])); } catch { setExpanded(new Set()); }
  }, [storageKey]);
  const preview = !loaded && !loadedKey && !searching && !error && projectPage === 1;
  const previewProjects = useMemo(() => preview ? resolvePreviewProjects(knownProjects ?? [], machineId, provider) : [],
    [preview, knownProjects, machineId, provider]);
  const families = useMemo(() => {
    // The dashboard includes every running/approval session but only some
    // unknown sessions. Keep the authoritative uncertain count from pagination.
    const counts = new Map<string, { running: number; waiting: number }>();
    for (const session of activitySessions ?? []) {
      if ((machineId && session.machineId !== machineId) || (session.provider ?? "codex") !== provider) continue;
      if (session.state.currentTurn !== "in_progress") continue;
      const count = counts.get(session.projectId) ?? { running: 0, waiting: 0 };
      if (session.state.waitReason === "approval") count.waiting++;
      else count.running++;
      counts.set(session.projectId, count);
    }
    const byId = new Map(localProjects?.map(project => [project.id, project]));
    const rows = (preview ? previewProjects : projects.items).map(project => {
      const local = byId.get(project.id);
      const count = counts.get(project.id);
      return {
        ...project,
        ...(local && { gitBranch: local.gitBranch, gitDirty: local.gitDirty }),
        activity: activitySessions ? { running: count?.running ?? 0, waiting: count?.waiting ?? 0,
          uncertain: project.activity?.uncertain ?? 0 } : project.activity,
      };
    });
    return preview ? previewFamilies(rows, includeProjectId) : projectFamilies(rows);
  }, [preview, previewProjects, includeProjectId, projects.items, activitySessions, localProjects, machineId, provider]);
  const availableProjects = projects.items.length ? projects.items : previewProjects;
  const toggle = (id:string) => setExpanded(current=>{const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);try{localStorage.setItem(storageKey,JSON.stringify([...next]));}catch{}return next;});
  useEffect(()=>{
    if (!selectedSession || (machineId && selectedSession.machineId!==machineId) || (selectedSession.provider??"codex")!==provider) return;
    const selected=availableProjects.find(p=>p.id===selectedSession.projectId);
    if(!selected)return;
    const revealKey=`${storageKey}:${selectedSession.id}:${selected.parentProjectId??''}`;
    if(revealed.current===revealKey)return;
    revealed.current=revealKey;
    setExpanded(current=>{
      const next=new Set([...current,selected.id,...(selected.parentProjectId?[selected.parentProjectId,`${selected.parentProjectId}:worktrees`]:[])]);
      next.delete(`${selected.id}:main-collapsed`);
      try {
        localStorage.setItem(storageKey,JSON.stringify([...next]));
        localStorage.setItem(`${storageKey}:selection`,revealKey);
      } catch { /* Keep the current selection usable when storage is unavailable. */ }
      return next;
    });
  },[selectedSession?.id,selectedSession?.projectId,availableProjects,storageKey,machineId,provider]);
  useEffect(() => {
    if (!enabled || searching) lastProjectPage.current = undefined;
    if (!enabled) { delete cache.projects; delete cache.usage; cache.sessions.clear(); return; }
    const previousPage = lastProjectPage.current;
    if (previousPage?.key === pageKey && (!includeProjectId || previousPage.ids.has(includeProjectId))) {
      setLoading(false);
      setError("");
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        if (searching) { const next = await api.sessions({ machineId, provider, q: query.trim(), executionState: filter || undefined, cursor, limit: 30 }, controller.signal); if (!controller.signal.aborted) setMatches(next); }
        else {
          const offset = (projectPage - 1) * 8;
          const next = await api.projects({ machineId, provider, offset, limit: 8, groupWorktrees: true, ...(includeProjectId ? {includeProjectId} : {}) }, controller.signal);
          if (controller.signal.aborted) return;
          setProjects(next);
          // Selecting another session within the page does not change its rows.
          // If the server included an extra family from outside this page, the
          // next selection must let it remove or replace that pinned family.
          const regularFamilies = Math.min(8, Math.max(0, (next.total ?? 0) - offset));
          const regularPage = !includeProjectId || (next.total !== undefined && next.items.filter(project => !project.parentProjectId).length === regularFamilies);
          lastProjectPage.current = regularPage ? { key: pageKey, ids: new Set(next.items.map(project => project.id)) } : undefined;
          if (regularPage && projectPage === 1 && lastProjectPage.current) {
            cache.projects = { ...lastProjectPage.current, page: next, receivedAt: Date.now() };
          } else delete cache.projects;
        }
        if (!controller.signal.aborted) { setLoadedKey(scopeKey); setError(""); }
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (pageUnavailable(reason)) {
          lastProjectPage.current = undefined;
          delete cache.projects; delete cache.usage; cache.sessions.clear();
          setProjects({ items: [], nextCursor: null });
          setMatches({ items: [], nextCursor: null });
          setLoadedKey(undefined);
        }
        setError((reason as Error).message);
      }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }, query ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [enabled, machineId, provider, query, filter, cursor, repairKey, sessionKey, projectKey, retry, scopeKey, includeProjectId]);
  const nextCursor = searching ? matches.nextCursor : projects.nextCursor;
  const totalProjectPages = Math.max(1, Math.ceil((projects.total ?? projects.items.length) / 8));
  useEffect(() => {
    if (loaded && !searching && projectPage > totalProjectPages) setProjectPage(totalProjectPages);
  }, [loaded, projectPage, searching, totalProjectPages]);
  const usageKey = JSON.stringify(!searching && loaded ? families.flatMap(({project,worktrees}) => isWorktree(project) ? [] : [{
    id: project.id, includeWorktrees: worktrees.length > 0,
  }]) : []);
  const [usageState, setUsageState] = useState<{key:string; cards: Map<string, UsageCardState>} | undefined>(fresh(cache.usage) ? cache.usage : undefined);
  useEffect(() => {
    const targets: {id:string; includeWorktrees:boolean}[] = JSON.parse(usageKey);
    if (!enabled || !targets.length) return;
    const controller = new AbortController();
    let inFlight = false;
    const update = async () => {
      if (inFlight || controller.signal.aborted || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const response = await api.projectUsageSummaries(targets, controller.signal);
        if (controller.signal.aborted) return;
        const cards = new Map(targets.map(({id})=>[id,{failed:true} as UsageCardState]));
        for (const {id, usage, includeWorktrees} of response) {
          if (targets.some(target=>target.id===id && target.includeWorktrees===includeWorktrees)
            && usage?.coverage==="observed-only" && Array.isArray(usage.accounts) && Array.isArray(usage.topSessions)) {
            cards.set(id,{data:usage});
          }
        }
        cache.usage = { key:usageKey, cards, receivedAt:Date.now() };
        setUsageState(cache.usage);
      } catch (reason) {
        if (controller.signal.aborted) return;
        delete cache.usage;
        setUsageState(current => ({
          key:usageKey,
          cards:new Map(targets.map(({id})=>[id,{data:!pageUnavailable(reason) && current?.key===usageKey?current.cards.get(id)?.data:undefined,failed:true}])),
        }));
      } finally { inFlight = false; }
    };
    if (!fresh(cache.usage) || cache.usage.key !== usageKey) void update();
    const timer = window.setInterval(update,30_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [enabled, usageKey]);
  const refresh = { cache, enabled:enabled && !preview, visible, byProject: changes.byProject, previews: changes.previews, key: repairKey,
    usage: usageState?.key === usageKey ? usageState.cards : new Map<string, UsageCardState>() };

  return <section className="session-list-panel workspace-catalog" aria-busy={loading}>
    <div className="section-heading"><div><div className="eyebrow">{t("当前主机")}</div><h2>{t("项目与会话")}</h2></div><div className="catalog-heading-actions">{onCreateProject && <button type="button" className="button button--quiet" onClick={onCreateProject}><FolderGit2 size={15} />{t("新项目")}</button>}<button type="button" className="button button--quiet" onClick={() => onCreate()}><Plus size={15} />{t("新会话")}</button></div></div>
    <div className="catalog-search"><label><Search size={15} /><input aria-label={t("搜索项目或会话")} placeholder={t("搜索项目或会话…")} value={query} onChange={(event) => { setQuery(event.target.value); setCursor(null); setPrevious([]); setProjectPage(1); }} /></label><select aria-label={t("筛选会话状态")} value={filter} onChange={(event) => { setFilter(event.target.value); setCursor(null); setPrevious([]); setProjectPage(1); }}><option value="">{t("全部状态")}</option><option value="running">{t("正在执行")}</option><option value="awaiting_approval">{t("等待确认")}</option><option value="idle">{t("空闲")}</option><option value="unknown">{t("待核验")}</option></select></div>
    {error && <p className="catalog-error" role="alert">{systemText(error)}<button type="button" onClick={() => setRetry((value) => value + 1)}><RefreshCw size={13} />{t("重试")}</button></p>}
    {loading && !loaded && (searching ? !matches.items.length : !families.length) && <div className="catalog-loading"><LoaderCircle className="spin" size={15} />{t("正在更新列表")}</div>}
    {searching ? <SessionRows sessions={matches.items} selectedId={selectedSession?.id} onSelect={onSelect} /> : families.map(({project,worktrees}) => <ProjectGroup key={project.id} project={project} worktrees={worktrees} expanded={expanded.has(project.id)} expandedIds={expanded} selectedId={selectedSession?.id} refresh={refresh} onToggle={toggle} onSelect={onSelect} onCreate={onCreate} onSchedule={onSchedule} onConfigureProject={onConfigureProject} />)}
    {loaded && !error && (searching ? matches.items.length === 0 : projects.items.length === 0) && <p className="catalog-empty">{searching ? t("没有匹配的会话，试试其他关键词或状态。") : t("暂无项目。连接主机后会自动发现已有 {0} 项目。", providerName(provider))}</p>}
    {!searching && totalProjectPages > 1 && <nav className="project-pagination" aria-label={t("项目分页")}><span className="project-pagination__range">{t("第 {0} / {1} 页", projectPage, totalProjectPages)}</span><span className="project-pagination__actions"><button type="button" aria-label={t("上一页")} disabled={projectPage === 1 || loading} onClick={() => setProjectPage((page) => Math.max(1, page - 1))}><ChevronLeft size={15} /></button><button type="button" aria-label={t("下一页")} disabled={projectPage === totalProjectPages || loading} onClick={() => setProjectPage((page) => Math.min(totalProjectPages, page + 1))}><ChevronRight size={15} /></button></span></nav>}
    {searching && (previous.length > 0 || nextCursor) && <nav className="project-pagination" aria-label={t("会话分页")}><span className="project-pagination__range">{t("第 {0} 页", previous.length + 1)}</span><span className="project-pagination__actions"><button type="button" aria-label={t("上一页")} disabled={!previous.length || loading} onClick={() => { setCursor(previous.at(-1) ?? null); setPrevious((current) => current.slice(0, -1)); }}><ChevronLeft size={15} /></button><button type="button" aria-label={t("下一页")} disabled={!nextCursor || loading} onClick={() => { setPrevious((current) => [...current, cursor]); setCursor(nextCursor); }}><ChevronRight size={15} /></button></span></nav>}
  </section>;
}
