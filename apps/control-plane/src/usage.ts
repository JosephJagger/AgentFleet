import {parseAntigravityQuota} from './antigravity-quota-format.js';
import { visibleSession } from "./panel-visibility.js";
import {parseGrokQuota} from './grok-quota.js';
import {parseCursorQuota} from './cursor-quota.js';
import { isProviderId, type ProviderId } from "./provider-catalog.js";
import { parseClaudeMetadata } from "./claude-metadata.js";
import type { ControlPlaneDatabase } from "./db.js";
import { invariant } from "./errors.js";
const keys = ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens", "totalTokens"] as const;
type Counts = Record<(typeof keys)[number], number>;
const object = (v: unknown): Record<string, unknown> | undefined => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
const zero = (): Counts => ({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 });
function counts(v: unknown): Counts | undefined {
  const raw = object(v); if (!raw) return;
  const result = zero();
  for (const key of keys) { if (!Number.isSafeInteger(raw[key]) || Number(raw[key]) < 0) return; result[key] = Number(raw[key]); }
  return result;
}
interface Row { logical_session_id: string; native_thread_id: string; epoch: string; counters_json: string; last_json: string; recorded_json: string; first_at: string; observed_at: string; context_window: number | null; discontinuities: number }
export function usageAccountReader(db: ControlPlaneDatabase, workspaceId: string, discoveryFor?: (machineId:string) => Record<string, any>) {
  const loadCodex = () => db.all<{machine_id:string;name:string;account_key:string|null;observed_at:string;windows_json:string;credits_json:string|null;reset_cards_available:number|null}>(
      `SELECT u.*,m.name FROM machine_usage u JOIN machines m USING(machine_id) WHERE m.workspace_id=? AND m.identity_state='active' ORDER BY u.observed_at DESC`,workspaceId);
  const loadNative = () => db.all<{machine_id:string;name:string;discovery_json:string|null}>(`SELECT machine_id,name,${discoveryFor ? "NULL" : "discovery_json"} AS discovery_json FROM machines WHERE workspace_id=? AND identity_state='active'`,workspaceId);
  let codex: ReturnType<typeof loadCodex> | undefined;
  let native: ReturnType<typeof loadNative> | undefined;
  const runtimesByHost = new Map<string, Record<string, any>>();
  function runtimesFor(row: {machine_id:string; discovery_json:string|null}) {
    const cached = runtimesByHost.get(row.machine_id);
    if (cached) return cached;
    const discovery = discoveryFor ? discoveryFor(row.machine_id) : JSON.parse(row.discovery_json ?? "{}");
    const runtimes = discovery?.agentRuntimes ?? {};
    runtimesByHost.set(row.machine_id,runtimes);
    return runtimes;
  }
  function resolveAccounts(provider: ProviderId, machineIds: Set<string>) {
    const quotaRows = provider === "codex" ? (codex ??= loadCodex()) : [];
    const targetKeys=new Set(quotaRows.filter(r=>machineIds.has(r.machine_id)).map(r=>r.account_key??r.machine_id));
    const creditByKey=new Map<string,string>();for(const r of quotaRows){const key=r.account_key??r.machine_id;if(r.credits_json&&!creditByKey.has(key))creditByKey.set(key,r.credits_json);}
    const cardsByKey=new Map<string,number>();for(const r of quotaRows){const key=r.account_key??r.machine_id;if(r.reset_cards_available!==null&&!cardsByKey.has(key))cardsByKey.set(key,r.reset_cards_available);}
    const seen=new Set<string>();const accounts=(provider !== "codex" ? [] : quotaRows).flatMap(r=>{const key=r.account_key??r.machine_id;if(!targetKeys.has(key)||seen.has(key))return [];seen.add(key);const credits=creditByKey.get(key);return [{sourceMachine:r.name,identityKnown:r.account_key!==null,observedAt:r.observed_at,stale:Date.now()-Date.parse(r.observed_at)>180_000,windows:JSON.parse(r.windows_json),credits:credits?JSON.parse(credits):null,resetCardsAvailable:cardsByKey.get(key)??null}];});
    const claudeAccounts=provider === "claude" ? (native ??= loadNative()).flatMap(machine=>{
      if(!machineIds.has(machine.machine_id))return [];
      const quota=parseClaudeMetadata(runtimesFor(machine).claude).quota;
      if(!quota?.available || !quota.windows.length)return [];
      return [{sourceMachine:machine.name,identityKnown:false,observedAt:quota.observedAt,...(quota.refreshFailed?{refreshFailed:true}:{}),stale:quota.refreshFailed===true||Date.now()-Date.parse(quota.observedAt)>180_000,subscriptionType:quota.subscriptionType,windows:quota.windows,credits:null,resetCardsAvailable:null}];
    }) : [];
    accounts.push(...claudeAccounts);
    if(provider==='grok'||provider==='cursor'||provider==='antigravity') {
      const machines=(native ??= loadNative());
      for(const machine of machines) {
        if(!machineIds.has(machine.machine_id))continue;
        const runtimes=runtimesFor(machine);
        if(provider==='cursor'&&['login_required','missing','error','unverified'].includes(runtimes?.cursor?.state))continue;
        const quota=provider==='antigravity'?parseAntigravityQuota(runtimes?.antigravity?.antigravityQuota):provider==='grok'?parseGrokQuota(runtimes?.grok?.quota):parseCursorQuota(runtimes?.cursor?.cursorQuota);
        if(quota)accounts.push({sourceMachine:machine.name,identityKnown:false,observedAt:quota.observedAt,...('refreshFailed' in quota&&quota.refreshFailed?{refreshFailed:true}:{}),stale:('refreshFailed' in quota&&quota.refreshFailed===true)||Date.now()-Date.parse(quota.observedAt)>(provider==='antigravity'?900000:180000)||quota.windows.some((w:{resetsAt:number|null})=>w.resetsAt!==null&&w.resetsAt*1000<=Date.now()),...('planName' in quota&&quota.planName?{subscriptionType:quota.planName}:{}),windows:quota.windows,credits:null,resetCardsAvailable:null});
      }
    }
    return accounts;
  }
  const byScope = new Map<string, ReturnType<typeof resolveAccounts>>();
  return (provider: ProviderId, machines: Set<string>) => {
    const key = JSON.stringify([provider, ...[...machines].sort()]);
    let accounts = byScope.get(key);
    if (!accounts) {
      accounts = resolveAccounts(provider, machines);
      byScope.set(key, accounts);
    }
    return accounts;
  };
}

type Accounts = ReturnType<ReturnType<typeof usageAccountReader>>;
function weeklyWindow(accounts: Accounts, provider: ProviderId) {
  const now = Date.now();
  const weekly = accounts.flatMap(account => account.windows.filter((w: { bucket: string; windowMinutes: number; resetsAt: number | null }) =>
      w.bucket === provider && w.windowMinutes === 10080 && w.resetsAt !== null && w.resetsAt * 1000 > now && w.resetsAt * 1000 - 10080 * 60_000 <= now));
  if (weekly.length !== 1) return null;
  const window = weekly[0];
  return {
    startsAt: new Date(window.resetsAt * 1000 - window.windowMinutes * 60_000).toISOString(),
    resetsAt: new Date(window.resetsAt * 1000).toISOString(),
  };
}

type Period = { total: number; input: number; cached: number; detailsMissing: number; uncertain: number };
function quotaCycleFor(window: NonNullable<ReturnType<typeof weeklyWindow>>, observed: number, period?: Period) {
  return { ...window, recordedTokens: observed ? period?.total ?? 0 : null,
    inputTokens: observed && !period?.detailsMissing ? period?.input ?? 0 : null,
    cachedInputTokens: observed && !period?.detailsMissing ? period?.cached ?? 0 : null,
    boundaryIncomplete: Boolean(period?.uncertain) };
}

const recordedColumns = keys.map(key =>
  `COALESCE(SUM(CAST(json_extract(u.recorded_json,'$.${key}') AS BIGINT)),0) AS "${key}"`
).join(",");

function emptyBreakdowns() {
  return {
    last:null, nativeTotal:null, modelContextWindow:null,
    topWeeklyProjects:null, topWeeklySessions:null, topProjects:[], topSessions:[], projects:[], sessions:[],
  };
}

export class UsageService {
  constructor(private readonly db: ControlPlaneDatabase) {}
  record(event: { logicalSessionId: string; nativeThreadId?: string; appServerEpoch?: string; occurredAt: string; payload?: unknown }): void {
    const usage = object(object(event.payload)?.usage); if (!usage || !event.nativeThreadId || !event.appServerEpoch) return;
    if (this.db.get("SELECT 1 FROM logical_sessions WHERE logical_session_id=? AND deleted_at IS NOT NULL",event.logicalSessionId)) return;
    const total = counts(usage.total), last = counts(usage.last); if (!total || !last) return;
    if (keys.some(key => last[key] > total[key])) return;
    const previous = this.db.get<Row>("SELECT * FROM session_usage WHERE logical_session_id=?", event.logicalSessionId);
    if (previous && object(event.payload)?.synchronizedFromHost === true && event.occurredAt < previous.observed_at) return;
    const old = previous ? counts(JSON.parse(previous.counters_json))! : undefined;
    let delta = zero(), gaps = previous?.discontinuities ?? 0;
    if (!previous) {
      // First live notification provides only the latest request, not an attributable history.
      delta = last;
    } else if (previous.native_thread_id !== event.nativeThreadId) {
      gaps++;
    } else if (old && keys.some(key => total[key] < old[key])) {
      if (previous.epoch === event.appServerEpoch) return; // Late or reordered snapshot.
      gaps++; // New runtime counter baseline; do not invent the missing interval.
    } else if (old) {
      for (const key of keys) delta[key] = total[key] - old[key];
      if (delta.totalTokens === 0) return; // Retransmission or repeated cumulative notification.
      if (delta.cachedInputTokens > delta.inputTokens || delta.reasoningOutputTokens > delta.outputTokens) {
        // Counter baseline switched (e.g. window-only cached=0 totals to full native totals); attribute only this turn.
        gaps++;
        delta = last;
      }
    }
    const recorded = previous ? counts(JSON.parse(previous.recorded_json))! : zero();
    if (keys.some(key => !Number.isSafeInteger(recorded[key] + delta[key]))) return;
    for (const key of keys) recorded[key] += delta[key];
    const context = Number.isSafeInteger(usage.modelContextWindow) && Number(usage.modelContextWindow) > 0 ? Number(usage.modelContextWindow) : null;
    this.db.run(`INSERT INTO session_usage(logical_session_id,native_thread_id,epoch,counters_json,last_json,recorded_json,first_at,observed_at,context_window,discontinuities)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(logical_session_id) DO UPDATE SET native_thread_id=excluded.native_thread_id,epoch=excluded.epoch,counters_json=excluded.counters_json,last_json=excluded.last_json,recorded_json=excluded.recorded_json,observed_at=excluded.observed_at,context_window=excluded.context_window,discontinuities=excluded.discontinuities`,
      event.logicalSessionId,event.nativeThreadId,event.appServerEpoch,JSON.stringify(total),JSON.stringify(last),JSON.stringify(recorded),previous?.first_at ?? event.occurredAt,event.occurredAt,context,gaps);
    if (delta.totalTokens > 0) this.db.run("INSERT INTO usage_intervals(logical_session_id,starts_at,ends_at,total_tokens,precision,input_tokens,cached_input_tokens) VALUES(?,?,?,?, 'observation',?,?)",
      event.logicalSessionId, previous && delta.totalTokens !== last.totalTokens ? previous.observed_at : event.occurredAt, event.occurredAt, delta.totalTokens,delta.inputTokens,delta.cachedInputTokens);
    if (delta.totalTokens > 0) this.db.run(`INSERT INTO usage_days(logical_session_id,day,input_tokens,output_tokens,cached_input_tokens,reasoning_output_tokens,total_tokens)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(logical_session_id,day) DO UPDATE SET input_tokens=input_tokens+excluded.input_tokens,output_tokens=output_tokens+excluded.output_tokens,cached_input_tokens=cached_input_tokens+excluded.cached_input_tokens,reasoning_output_tokens=reasoning_output_tokens+excluded.reasoning_output_tokens,total_tokens=total_tokens+excluded.total_tokens`,
      event.logicalSessionId,event.occurredAt.slice(0,10),delta.inputTokens,delta.outputTokens,delta.cachedInputTokens,delta.reasoningOutputTokens,delta.totalTokens);
  }
  quota(machineId: string, value: unknown): void {
    if (value === null) { this.db.run("DELETE FROM machine_usage WHERE machine_id=?",machineId); return; }
    const raw = object(value); if (!raw || !Array.isArray(raw.windows) || typeof raw.observedAt !== "string") return;
    const at = Date.parse(raw.observedAt); if (!Number.isFinite(at) || at > Date.now()+60_000) return;
    const windows = raw.windows.slice(0,32).flatMap(value => {
      const w = object(value); if (!w || typeof w.bucket !== "string" || w.bucket.length>100 || !["primary","secondary"].includes(String(w.window))) return [];
      if (typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent) || w.usedPercent<0 || w.usedPercent>100 || !Number.isSafeInteger(w.windowMinutes) || Number(w.windowMinutes)<=0) return [];
      return [{ bucket:w.bucket,window:w.window,usedPercent:w.usedPercent,remainingPercent:100-w.usedPercent,windowMinutes:w.windowMinutes,
        resetsAt:Number.isSafeInteger(w.resetsAt) && Number(w.resetsAt)>0 && Number(w.resetsAt)<1e11 ? w.resetsAt : null }];
    });
    const accountKey=typeof raw.accountKey === "string" && /^[a-f0-9]{64}$/.test(raw.accountKey) ? raw.accountKey : null;
    const cardCount=Number.isSafeInteger(raw.resetCardsAvailable)&&Number(raw.resetCardsAvailable)>=0?Number(raw.resetCardsAvailable):null;
    const creditValue=object(raw.credits);
    const balance=creditValue?.balance;
    const credits=creditValue && typeof creditValue.hasCredits==="boolean" && typeof creditValue.unlimited==="boolean" &&
      (balance===null || (typeof balance==="string" && /^-?\d+(?:\.\d+)?$/u.test(balance) && balance.length<=64))
      ? {balance,hasCredits:creditValue.hasCredits,unlimited:creditValue.unlimited}:null;
    this.db.run(`INSERT INTO machine_usage(machine_id,account_key,observed_at,windows_json,credits_json,reset_cards_available) VALUES(?,?,?,?,?,?)
      ON CONFLICT(machine_id) DO UPDATE SET account_key=excluded.account_key,observed_at=excluded.observed_at,windows_json=excluded.windows_json,credits_json=excluded.credits_json,reset_cards_available=excluded.reset_cards_available WHERE excluded.observed_at>=machine_usage.observed_at`,machineId,accountKey,new Date(at).toISOString(),JSON.stringify(windows),credits===null?null:JSON.stringify(credits),cardCount);
  }
  /** The page query already checked workspace/visibility and joined session_usage.
   * Only the interval sum and a boundary flag are used in a session list row. */
  visibleSessionCycle(id: string, machineId: string, provider: ProviderId, observed: boolean, accounts: ReturnType<typeof usageAccountReader>) {
    const window = weeklyWindow(accounts(provider,new Set([machineId])),provider);
    if (!window) return null;
    const {startsAt, resetsAt} = window;
    const period = this.db.get<{total:number; uncertain:number}>(`SELECT
      COALESCE(SUM(CASE WHEN starts_at>=? AND ends_at<? THEN total_tokens ELSE 0 END),0) AS total,
      COALESCE(MAX(CASE WHEN starts_at<? OR ends_at>=? THEN 1 ELSE 0 END),0) AS uncertain
      FROM usage_intervals WHERE logical_session_id=? AND ends_at>=? AND starts_at<?`,
      startsAt,resetsAt,startsAt,resetsAt,id,startsAt,resetsAt)!;
    return { recordedTokens:observed ? period.total : null, boundaryIncomplete:Boolean(period.uncertain) };
  }

  /** Compute the visible project cards together, including overlapping ordinary
   * and family requests. Usage totals and intervals are aggregated separately
   * so a session with many intervals is counted only once. */
  projectSummaries(workspaceId: string, requests: Array<{id:string; includeWorktrees:boolean}>) {
    if (!requests.length) return [];
    const requested = requests.map((_, i) => `(${i}, ?, ?)`).join(",");
    const params = requests.flatMap(({id, includeWorktrees}) => [id, Number(includeWorktrees)]);
    const members = `WITH requested(idx,id,family) AS (VALUES ${requested}),
      members AS (SELECT r.idx, p.workspace_id, p.machine_id, p.provider, child.project_id
      FROM requested r JOIN projects p ON p.project_id=r.id AND p.workspace_id=?
      JOIN projects child ON child.workspace_id=p.workspace_id AND child.machine_id=p.machine_id AND child.provider=p.provider
        AND (child.project_id=p.project_id OR (r.family=1 AND child.repo_root=p.canonical_root
          AND child.canonical_root<>child.repo_root AND (p.repo_root IS NULL OR p.repo_root=p.canonical_root))))`;
    const sessions = `logical_sessions s ON s.workspace_id=m.workspace_id AND s.project_id=m.project_id
      AND s.deleted_at IS NULL AND ${visibleSession()}`;
    // A restored or moved session can retain a different host from its project.
    const jsonArray = this.db.backend === "postgresql" ? "json_agg" : "json_group_array";
    const totals = this.db.all<Counts & {
      idx:number; machine_id:string; other_hosts:string|null; provider:ProviderId; observed:number; sessions:number;
      first_at:string|null; last_at:string|null; gaps:number;
    }>(`${members} SELECT m.idx,m.machine_id,m.provider,COUNT(s.logical_session_id) AS sessions,
      CAST(${jsonArray}(DISTINCT s.machine_id) FILTER (WHERE s.machine_id<>m.machine_id) AS TEXT) AS other_hosts,
      COUNT(u.logical_session_id) AS observed,MIN(u.first_at) AS first_at,MAX(u.observed_at) AS last_at,
      COALESCE(SUM(u.discontinuities),0) AS gaps, ${recordedColumns}
      FROM members m LEFT JOIN ${sessions} LEFT JOIN session_usage u ON u.logical_session_id=s.logical_session_id
      GROUP BY m.idx,m.machine_id,m.provider ORDER BY m.idx`, ...params,workspaceId);
    const accounts = usageAccountReader(this.db,workspaceId);
    const windows = new Map<number,NonNullable<ReturnType<typeof weeklyWindow>>>();
    for (const row of totals) {
      const hosts = new Set<string>([row.machine_id, ...JSON.parse(row.other_hosts ?? "[]")]);
      const window = weeklyWindow(accounts(row.provider,hosts),row.provider);
      if (window) windows.set(row.idx,window);
    }
    const periods = new Map<number,Period>();
    if (windows.size) {
      const bounds = [...windows.keys()].map(idx => `(${idx},CAST(? AS TEXT),CAST(? AS TEXT))`).join(",");
      const dates = [...windows.values()].flatMap(window => [window.startsAt,window.resetsAt]);
      const inside = "d.starts_at>=w.beg AND d.ends_at<w.end_at";
      const rows = this.db.all<Period & {idx:number}>(`${members}, windows(idx,beg,end_at) AS (VALUES ${bounds})
        SELECT m.idx,
        SUM(CASE WHEN ${inside} THEN d.total_tokens ELSE 0 END) AS total,
        COALESCE(SUM(CASE WHEN ${inside} THEN d.input_tokens ELSE 0 END),0) AS input,
        COALESCE(SUM(CASE WHEN ${inside} THEN d.cached_input_tokens ELSE 0 END),0) AS cached,
        SUM(CASE WHEN ${inside} AND (d.input_tokens IS NULL OR d.cached_input_tokens IS NULL) THEN 1 ELSE 0 END) AS detailsMissing,
        SUM(CASE WHEN d.starts_at<w.beg OR d.ends_at>=w.end_at THEN 1 ELSE 0 END) AS uncertain
        FROM members m JOIN windows w ON w.idx=m.idx JOIN ${sessions}
        JOIN usage_intervals d ON d.logical_session_id=s.logical_session_id AND d.ends_at>=w.beg AND d.starts_at<w.end_at GROUP BY m.idx`,
        ...params,workspaceId,...dates);
      for (const row of rows) periods.set(row.idx,row);
    }
    return totals.map(row => {
      const window = windows.get(row.idx);
      const recorded = zero();
      for (const key of keys) recorded[key] = row[key];
      return { ...requests[row.idx]!, usage: {
        ...emptyBreakdowns(), provider:row.provider, scope:"project", observedSessions:row.observed,
        totalSessions:row.sessions, recorded:row.observed ? recorded : null,
        quotaCycle:window ? quotaCycleFor(window,row.observed,periods.get(row.idx)) : null,
        firstObservedAt:row.first_at, lastObservedAt:row.last_at, discontinuities:row.gaps,
        coverage:"observed-only", accounts:[],
      }};
    });
  }
  read(workspaceId: string, scope: "session" | "project" | "machine", id: string, requestedProvider: ProviderId = "codex", includeWorktrees = false, summaryOnly = false) {
    const table = scope === "session" ? "logical_sessions" : scope === "project" ? "projects" : "machines";
    const column = scope === "session" ? "logical_session_id" : scope === "project" ? "project_id" : "machine_id";
    const target = this.db.get<{machine_id:string;provider:ProviderId|null}>(
      scope === "session"
        ? "SELECT s.machine_id,p.provider FROM logical_sessions s JOIN projects p USING(project_id) WHERE s.logical_session_id=? AND s.workspace_id=? AND s.deleted_at IS NULL"
        : `SELECT machine_id,${scope==="project" ? "provider" : "NULL AS provider"} FROM ${table} WHERE ${column}=? AND workspace_id=?`, id, workspaceId);
    invariant(target,404,"USAGE_SCOPE_NOT_FOUND","Usage scope was not found");
    const provider = target.provider ?? requestedProvider;
    const scopePredicate = scope === "project" && includeWorktrees
      ? `project_id IN (SELECT child.project_id FROM projects child JOIN projects root ON root.project_id=? WHERE child.workspace_id=root.workspace_id AND child.machine_id=root.machine_id AND child.provider=root.provider AND (child.project_id=root.project_id OR (child.repo_root=root.canonical_root AND child.canonical_root<>child.repo_root AND (root.repo_root IS NULL OR root.repo_root=root.canonical_root))))`
      : `${column}=?`;
    const matchingSessions = `s.workspace_id=? AND s.${scopePredicate} AND s.deleted_at IS NULL AND ${visibleSession()}
      AND s.project_id IN (SELECT project_id FROM projects WHERE provider='${isProviderId(provider) ? provider : "codex"}')`;
    const rows = summaryOnly ? [] : this.db.all<Row & {title:string;project_id:string;project_title:string}>(
      `SELECT u.*,s.title,s.project_id,p.alias AS project_title FROM session_usage u JOIN logical_sessions s USING(logical_session_id)
       JOIN projects p ON p.project_id=s.project_id WHERE ${matchingSessions}`, workspaceId, id);
    const grouped = this.db.all<Counts & {machine_id:string;total_sessions:number;observed_sessions:number;first_at:string|null;last_at:string|null;discontinuities:number}>(
      summaryOnly ? `SELECT s.machine_id,COUNT(*) AS total_sessions,COUNT(u.logical_session_id) AS observed_sessions,
        MIN(u.first_at) AS first_at,MAX(u.observed_at) AS last_at,COALESCE(SUM(u.discontinuities),0) AS discontinuities,
        ${recordedColumns}
        FROM logical_sessions s LEFT JOIN session_usage u USING(logical_session_id) WHERE ${matchingSessions} GROUP BY s.machine_id`
        : `SELECT s.machine_id,COUNT(*) AS total_sessions FROM logical_sessions s WHERE ${matchingSessions} GROUP BY s.machine_id`,
      workspaceId,id);
    const recorded = zero();
    for (const value of summaryOnly ? grouped : rows.map(row => counts(JSON.parse(row.recorded_json))!)) {
      for (const key of keys) recorded[key] += value[key];
    }
    const observedSessions = summaryOnly ? grouped.reduce((sum,row)=>sum+row.observed_sessions,0) : rows.length;
    const machineIds = new Set(grouped.map(row=>row.machine_id));
    if (scope !== "session") machineIds.add(target.machine_id);
    const readAccounts = usageAccountReader(this.db, workspaceId);
    const accounts = readAccounts(provider, machineIds);
    const window = weeklyWindow(accounts, provider);
    let quotaCycle: { startsAt: string; resetsAt: string; recordedTokens: number | null; inputTokens: number | null; cachedInputTokens: number | null; boundaryIncomplete: boolean } | null = null;
    let weeklySessions: {id:string;title:string;projectId:string;projectTitle:string;totalTokens:number;inputTokens:number|null;cachedInputTokens:number|null;detailsMissing:number}[] = [];
    if (window) {
      const { startsAt, resetsAt } = window;
      const period = this.db.get<{ total: number; input: number; cached: number; detailsMissing: number; uncertain: number }>(`SELECT
        COALESCE(SUM(CASE WHEN d.starts_at>=? AND d.ends_at<? THEN d.total_tokens ELSE 0 END),0) AS total,
        COALESCE(SUM(CASE WHEN d.starts_at>=? AND d.ends_at<? THEN d.input_tokens ELSE 0 END),0) AS input,
        COALESCE(SUM(CASE WHEN d.starts_at>=? AND d.ends_at<? THEN d.cached_input_tokens ELSE 0 END),0) AS cached,
        COALESCE(SUM(CASE WHEN d.starts_at>=? AND d.ends_at<? AND (d.input_tokens IS NULL OR d.cached_input_tokens IS NULL) THEN 1 ELSE 0 END),0) AS detailsMissing,
        COALESCE(SUM(CASE WHEN d.starts_at<? OR d.ends_at>=? THEN 1 ELSE 0 END),0) AS uncertain
        FROM usage_intervals d JOIN logical_sessions s USING(logical_session_id)
        WHERE ${matchingSessions} AND d.ends_at>=? AND d.starts_at<?`,
        startsAt,resetsAt,startsAt,resetsAt,startsAt,resetsAt,startsAt,resetsAt,startsAt,resetsAt,workspaceId,id,startsAt,resetsAt)!;
      quotaCycle = quotaCycleFor(window, observedSessions, period);
      if (!summaryOnly) weeklySessions = this.db.all<{id:string;title:string;projectId:string;projectTitle:string;totalTokens:number;inputTokens:number|null;cachedInputTokens:number|null;detailsMissing:number}>(`SELECT s.logical_session_id AS id,s.title,s.project_id AS projectId,p.alias AS projectTitle,SUM(d.total_tokens) AS totalTokens,
          SUM(d.input_tokens) AS inputTokens,SUM(d.cached_input_tokens) AS cachedInputTokens,
          SUM(CASE WHEN d.input_tokens IS NULL OR d.cached_input_tokens IS NULL THEN 1 ELSE 0 END) AS detailsMissing
        FROM usage_intervals d JOIN logical_sessions s USING(logical_session_id) JOIN projects p ON p.project_id=s.project_id
        WHERE ${matchingSessions} AND d.starts_at>=? AND d.ends_at<?
        GROUP BY s.logical_session_id,p.alias HAVING SUM(d.total_tokens)>0 ORDER BY totalTokens DESC,s.logical_session_id`,workspaceId,id,startsAt,resetsAt);
      weeklySessions = weeklySessions.map(row=>({...row,inputTokens:row.detailsMissing?null:row.inputTokens,cachedInputTokens:row.detailsMissing?null:row.cachedInputTokens}));

    }
    const timestamps = summaryOnly ? grouped : rows.map(row=>({first_at:row.first_at,last_at:row.observed_at,discontinuities:row.discontinuities}));
    const summary = {
      provider, scope, observedSessions, totalSessions: grouped.reduce((sum,row)=>sum+row.total_sessions,0),
      recorded: observedSessions ? recorded : null, quotaCycle,
      firstObservedAt:timestamps.flatMap(r=>r.first_at?[r.first_at]:[]).sort()[0]??null,
      lastObservedAt:timestamps.flatMap(r=>r.last_at?[r.last_at]:[]).sort().at(-1)??null,
      coverage:"observed-only", accounts:summaryOnly && scope!=="machine" ? [] : accounts, discontinuities:timestamps.reduce((sum,row)=>sum+row.discontinuities,0),
      ...emptyBreakdowns(),
    };
    if (summaryOnly) return summary;

    const projectTotals=new Map<string,{id:string;title:string;totalTokens:number}>();
    if(scope==="machine") for(const row of rows) {
      const project={id:row.project_id,title:row.project_title};
      const aggregate=projectTotals.get(project.id)??{...project,totalTokens:0};aggregate.totalTokens+=JSON.parse(row.recorded_json).totalTokens;projectTotals.set(project.id,aggregate);
    }
    const weeklyProjects=new Map<string,{id:string;title:string;totalTokens:number;inputTokens:number|null;cachedInputTokens:number|null}>();
    if(scope==="machine") for(const row of weeklySessions) {
      const aggregate=weeklyProjects.get(row.projectId)??{id:row.projectId,title:row.projectTitle,totalTokens:0,inputTokens:0,cachedInputTokens:0};
      aggregate.totalTokens+=row.totalTokens;
      aggregate.inputTokens=aggregate.inputTokens===null||row.inputTokens===null?null:aggregate.inputTokens+row.inputTokens;
      aggregate.cachedInputTokens=aggregate.cachedInputTokens===null||row.cachedInputTokens===null?null:aggregate.cachedInputTokens+row.cachedInputTokens;
      weeklyProjects.set(row.projectId,aggregate);
    }
    const weeklySessionById=new Map(weeklySessions.map(row=>[row.id,row]));
    const sessionUsage=rows.map(row=>{const total=counts(JSON.parse(row.recorded_json))!;const weekly=weeklySessionById.get(row.logical_session_id);return {
      id:row.logical_session_id,title:row.title,totalTokens:total.totalTokens,weeklyTokens:quotaCycle?weekly?.totalTokens??0:null,
      weeklyInputTokens:quotaCycle?(weekly?weekly.inputTokens:0):null,weeklyCachedInputTokens:quotaCycle?(weekly?weekly.cachedInputTokens:0):null,
    };}).sort((a,b)=>(b.weeklyTokens??-1)-(a.weeklyTokens??-1)||b.totalTokens-a.totalTokens||a.id.localeCompare(b.id));
    const projectUsage=scope==="machine"?[...projectTotals.values()].map(project=>{const weekly=weeklyProjects.get(project.id);return {
      ...project,weeklyTokens:quotaCycle?weekly?.totalTokens??0:null,weeklyInputTokens:quotaCycle?(weekly?weekly.inputTokens:0):null,
      weeklyCachedInputTokens:quotaCycle?(weekly?weekly.cachedInputTokens:0):null,
    };}).sort((a,b)=>(b.weeklyTokens??-1)-(a.weeklyTokens??-1)||b.totalTokens-a.totalTokens||a.id.localeCompare(b.id)):[];
    return { ...summary, topWeeklyProjects:quotaCycle?[...weeklyProjects.values()].sort((a,b)=>b.totalTokens-a.totalTokens).slice(0,10):null,
      topWeeklySessions:quotaCycle?weeklySessions.slice(0,10).map(({id,title,totalTokens,inputTokens,cachedInputTokens})=>({id,title,totalTokens,inputTokens,cachedInputTokens})):null,
      topProjects:[...projectTotals.values()].sort((a,b)=>b.totalTokens-a.totalTokens).slice(0,10),
      last:scope==="session" && rows[0]?JSON.parse(rows[0].last_json):null,nativeTotal:scope==="session" && rows[0]?JSON.parse(rows[0].counters_json):null,
      modelContextWindow:scope==="session"?rows[0]?.context_window??null:null,projects:projectUsage,sessions:sessionUsage,
      topSessions:rows.sort((a,b)=>JSON.parse(b.recorded_json).totalTokens-JSON.parse(a.recorded_json).totalTokens).slice(0,10).map(r=>({id:r.logical_session_id,title:r.title,totalTokens:JSON.parse(r.recorded_json).totalTokens})) };
  }
}
