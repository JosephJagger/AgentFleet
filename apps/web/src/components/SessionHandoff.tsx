import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Layers3, Plus, Send, Star, X } from "lucide-react";
import { api } from "../lib/api";
import { agentName } from "../lib/agent-provider";
import { displayName } from "../lib/display-name";
import { t } from "../i18n";
import { ApiError, type CommandReceipt, type FleetSession, type Machine, type Project } from "../lib/types";
import type { ProviderId } from "../lib/provider-catalog";
import type { ComposerCommand } from "../lib/composer-commands";
import { antigravityComposerCommands, claudeComposerCommands, grokComposerCommands } from "../lib/composer-commands";
import { useClaudePreferences } from "../lib/claude-preferences";
import { useGrokPreferences } from "../lib/grok-preferences";
import { useAntigravityPreferences } from "../lib/antigravity-preferences";
import { CodexSettingsPanel } from "./CodexSettingsPanel";
import { commandPending, receiptStatus } from "./OperationReceipts";
import { isWorktree, worktreeName } from "../lib/project-tree";

type SessionFilter = "all" | "managed" | "favorite";
type ConfigState = { commands: ComposerCommand[] };
type ConfigProps = { session: FleetSession; machine?: Machine; onState: (state: ConfigState) => void };
function useReport(onState: ConfigProps["onState"], state: ConfigState, settings: unknown) {
  // Commands are rebuilt each render; report only when their content changes.
  const signature = JSON.stringify([state.commands.map(c => [c.name, c.unavailable, c.choices?.map(x => [x.value, x.label, x.selected])]), settings]);
  useEffect(() => { onState(state); }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps
}

function CodexConfig({ session, onState }: ConfigProps) {
  const report = useCallback((value: { sessionId: string; commands: ComposerCommand[] }) => {
    if (value.sessionId === session.id) onState({ commands: value.commands });
  }, [session.id, onState]);
  return <div hidden><CodexSettingsPanel sessionId={session.id} onCommands={report} /></div>;
}
function ClaudeConfig({ session, onState }: ConfigProps) {
  const prefs = useClaudePreferences(session.id, session.sessionSeq);
  const supported = !!session.collaborationModes?.includes("plan");
  const commands = claudeComposerCommands({ settings: prefs.settings, models: session.claudeModels ?? [], permissionModes: session.claudePermissionModes ?? [], ready: prefs.ready, supported, save: prefs.save });
  useReport(onState, { commands }, prefs.settings);
  return null;
}
function GrokConfig({ session, onState }: ConfigProps) {
  const prefs = useGrokPreferences(session.id, session.sessionSeq);
  const commands = grokComposerCommands({ settings: prefs.settings ?? {}, models: prefs.models ?? [], options: prefs.options, ready: prefs.ready, save: prefs.save });
  useReport(onState, { commands }, prefs.settings);
  return null;
}
function AntigravityConfig({ session, machine, onState }: ConfigProps) {
  const runtime = machine?.agentRuntimes?.antigravity;
  const prefs = useAntigravityPreferences(session.id, session.sessionSeq, "antigravity", !session.nativeThreadId && (runtime?.modelCatalogReadAt ?? runtime?.capabilities.models === true));
  useReport(onState, { commands: antigravityComposerCommands({ settings: prefs.settings, options: prefs.options, ready: prefs.ready, supported: prefs.supported, save: prefs.save }) }, prefs.settings);
  return null;
}
function ProviderConfig(props: ConfigProps) {
  switch (props.session.provider ?? "codex") {
    case "codex": return <CodexConfig {...props} />;
    case "claude": return <ClaudeConfig {...props} />;
    case "grok": return <GrokConfig {...props} />;
    case "antigravity": return <AntigravityConfig {...props} />;
    default: return null;
  }
}

function ConfigSelect({ command, label, disabled, onSaving }: {
  command?: ComposerCommand; label: string; disabled: boolean; onSaving: (saving: boolean) => void;
}) {
  const [error, setError] = useState("");
  if (!command || !command.choices?.length) return null;
  const value = command.choices.find(choice => choice.selected)?.value ?? "";
  return <label className="handoff-field">{label}
    <select value={value} disabled={disabled || !!command.unavailable} title={command.unavailable} onChange={async event => {
      onSaving(true);
      setError("");
      try { await command.apply?.(event.target.value); }
      catch (error) { setError((error as Error).message); }
      finally { onSaving(false); }
    }}>{!value && <option value="">—</option>}{command.choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select>
    {error && <small role="alert">{error}</small>}
  </label>;
}

const defaultPrompt = (body: string) => `${t("请基于下面的内容继续执行：")}

${body}`;
const actionFor = (session?: FleetSession) => session?.actions?.start?.allowed ? "turn.start"
  : session?.actions?.claim?.allowed ? "thread.claim"
  : session?.actions?.queue?.allowed ? "turn.queue" : undefined;
const blockedReason = (session: FleetSession) => session.actions?.start?.message ?? t("该会话当前不能发送任务");
const failingRequest = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;

type CommandInput = Parameters<typeof api.command>[1];
type PendingHandoff = { targetId: string; input: CommandInput; lease?: FleetSession["controlLease"] };

function directoryLabel(project: Project) {
  const worktree = isWorktree(project);
  return [worktree ? t("工作树") : t("主目录"), project.gitBranch,
    displayName(worktree ? worktreeName(project) : project.alias)].filter(Boolean).join(" · ");
}

async function waitForClaim(sessionId: string, receipt: CommandReceipt, signal: AbortSignal): Promise<CommandReceipt> {
  for (const delay of [1200, 1800, 2400, 3000]) {
    if (!commandPending(receipt)) break;
    await new Promise(resolve => window.setTimeout(resolve, delay));
    signal.throwIfAborted();
    const [latest] = await api.commandReceipts(sessionId, [receipt.id], signal);
    if (latest) receipt = latest;
  }
  return receipt;
}

export function SessionHandoffDialog({ source, body, machine, onClose, onOpenSession, onToast }: {
  source: FleetSession; body: string; machine?: Machine; onClose: () => void; onOpenSession?: (id: string) => void;
  onToast?: (tone: "success" | "danger" | "info", message: string) => void;
}) {
  const sessionSelectId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const lifetime = useRef<AbortController>(null);
  const [provider, setProvider] = useState<ProviderId>(source.provider === "cursor" ? "grok" : source.provider ?? "codex");
  const [providers, setProviders] = useState<ProviderId[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  const [projectCursor, setProjectCursor] = useState<string>();
  const [nextProject, setNextProject] = useState<string | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [sessionFilter, setSessionFilter] = useState<SessionFilter>("all");
  const [sessions, setSessions] = useState<FleetSession[]>([]);
  const [sessionCursor, setSessionCursor] = useState<string>();
  const [nextSession, setNextSession] = useState<string | null>(null);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [summary, setSummary] = useState<FleetSession>();
  const [config, setConfig] = useState<ConfigState>();
  const [savingConfig, setSavingConfig] = useState(false);
  const [prompt, setPrompt] = useState(() => defaultPrompt(body));
  const [busy, setBusy] = useState<"sending" | "creating" | "claiming">();
  const [message, setMessage] = useState("");
  const [reloadProjects, setReloadProjects] = useState(0);
  const [reloadSessions, setReloadSessions] = useState(0);
  const [reloadSummary, setReloadSummary] = useState(0);
  const pending = useRef<PendingHandoff | undefined>(undefined);
  const claim = useRef<{ targetId: string; receipt: CommandReceipt } | undefined>(undefined);
  const project = projects.find(item => item.id === projectId);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const node = dialog.current!;
    node.showModal();
    return () => { controller.abort(); node.close(); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setProjectsLoading(true);
    api.handoffProjects(source.projectId, provider, projectCursor, controller.signal)
      .then(page => {
        if (controller.signal.aborted) return;
        setProviders(page.providers);
        setProjects(previous => [...new Map([...(projectCursor ? previous : []), ...page.items].map(item => [item.id, item])).values()]);
        setNextProject(page.nextCursor);
        if (!projectCursor) {
          const local = page.items.find(item => item.id === source.projectId || item.pathHint === source.projectPath);
          setProjectId((local ?? page.items.find(item => !isWorktree(item)) ?? page.items[0])?.id ?? "");
        }
      })
      .catch(error => { if (!controller.signal.aborted) setMessage((error as Error).message); })
      .finally(() => { if (!controller.signal.aborted) setProjectsLoading(false); });
    return () => controller.abort();
  }, [source.projectId, source.projectPath, provider, projectCursor, reloadProjects]);

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    setSessionsLoading(true);
    api.sessions({
      machineId: source.machineId,
      projectId,
      limit: 20,
      provider,
      cursor: sessionCursor,
      ...(sessionFilter === "managed" ? { managed: true } : sessionFilter === "favorite" ? { favorite: true } : {}),
    }, controller.signal)
      .then(page => {
        if (controller.signal.aborted) return;
        const options = page.items.filter(item => item.id !== source.id);
        // A session may have moved above the cursor while a new one was created.
        setSessions(previous => [...new Map([...(sessionCursor ? previous : []), ...options].map(item => [item.id, item])).values()]);
        setNextSession(page.nextCursor);
      })
      .catch(error => { if (!controller.signal.aborted) setMessage((error as Error).message); })
      .finally(() => { if (!controller.signal.aborted) setSessionsLoading(false); });
    return () => controller.abort();
  }, [source.machineId, source.id, projectId, provider, sessionCursor, reloadSessions, sessionFilter]);

  useEffect(() => {
    if (!targetId) return;
    const controller = new AbortController();
    api.sessionSummary(targetId, controller.signal)
      .then(next => { if (!controller.signal.aborted) setSummary(next); })
      .catch(error => { if (!controller.signal.aborted) setMessage((error as Error).message); });
    return () => controller.abort();
  }, [targetId, reloadSummary]);

  function selectTarget(id: string) {
    setTargetId(id);
    setSummary(undefined);
    setConfig(undefined);
    setMessage("");
  }

  function resetSessions() {
    setSessions([]);
    setSessionCursor(undefined);
    setNextSession(null);
    setSessionsLoading(false);
    selectTarget("");
  }

  async function createNew() {
    if (!project || busy) return;
    const signal = lifetime.current!.signal;
    setBusy("creating");
    setMessage("");
    try {
      const first = body.split("\n").find(line => line.trim())?.replace(/^[#>*\-\s]+/, "").slice(0, 40) ?? "";
      const { session } = await api.createSession(project.machineId, project.id, first || t("{0} · 新会话", agentName(provider)));
      if (signal.aborted) return;
      setSessions(current => [session, ...current.filter(item => item.id !== session.id)]);
      selectTarget(session.id);
    } catch (error) { if (!signal.aborted) setMessage((error as Error).message); }
    finally { if (!signal.aborted) setBusy(undefined); }
  }

  const target = summary?.id === targetId && summary.projectId === projectId ? summary : undefined;
  const action = actionFor(target);
  const sameAttempt = pending.current?.targetId === targetId && pending.current.input.payload.prompt === prompt.trim();
  const canSend = Boolean((action || sameAttempt || claim.current?.targetId === targetId) && targetId && prompt.trim() && !busy && !savingConfig);

  async function send(open: boolean) {
    if (!targetId || !canSend) return;
    const signal = lifetime.current!.signal;
    setBusy("sending");
    setMessage("");
    try {
      let attempt = sameAttempt ? pending.current : undefined;
      if (!attempt) {
        let current = await api.sessionSummary(targetId, signal);
        if (current.projectId !== projectId || current.id === source.id) throw new Error(t("该会话当前不能发送任务"));
        setSummary(current);
        let nextAction = actionFor(current);
        if (nextAction === "thread.claim" || claim.current?.targetId === current.id && !nextAction) {
          setBusy("claiming");
          let receipt = claim.current?.targetId === current.id ? claim.current.receipt : undefined;
          if (!receipt) {
            ({ command: receipt } = await api.command(current.id, {
              type: "thread.claim", payload: {}, clientMutationId: crypto.randomUUID(),
              precondition: { nativeThreadId: current.nativeThreadId, threadControlVersion: current.threadControlVersion, expectedActiveTurnId: null, projectLeaseVersion: current.projectLeaseVersion },
            }));
            claim.current = { targetId: current.id, receipt };
          }
          receipt = await waitForClaim(current.id, receipt, signal);
          claim.current = { targetId: current.id, receipt };
          const status = receiptStatus(receipt);
          if (status.tone !== "done") {
            if (status.tone === "failed") claim.current = undefined;
            throw new Error(receipt.message ?? t("接管尚未完成，请稍后在目标会话中重试"));
          }
          claim.current = undefined;
          current = await api.sessionSummary(current.id, signal);
          setSummary(current);
          nextAction = actionFor(current);
        }
        if (nextAction !== "turn.start" && nextAction !== "turn.queue") throw new Error(blockedReason(current));
        signal.throwIfAborted();
        const queued = nextAction === "turn.queue";
        attempt = { targetId: current.id, lease: queued ? undefined : current.controlLease, input: {
          type: nextAction, payload: { prompt: prompt.trim() }, clientMutationId: crypto.randomUUID(),
          ...(queued ? { expiresInSeconds: 3600 } : {}),
          precondition: {
            executionSegmentId: current.executionSegmentId, threadControlVersion: current.threadControlVersion,
            expectedActiveTurnId: queued ? current.activeTurnId ?? null : null, projectLeaseVersion: current.projectLeaseVersion,
            ...(queued ? { queueVersion: current.queueVersion } : {}),
          },
        } };
        pending.current = attempt;
      }
      setBusy("sending");
      const { command } = await api.command(attempt.targetId, attempt.input, attempt.lease);
      pending.current = undefined;
      const status = receiptStatus(command);
      if (status.tone === "failed") throw new Error(command.message ?? status.label);
      if (signal.aborted) return;
      onToast?.("success", attempt.input.type === "turn.queue" ? t("已加入目标会话的待执行队列") : t("转交请求已提交"));
      if (open) onOpenSession?.(attempt.targetId);
      onClose();
    } catch (error) {
      if (failingRequest(error)) pending.current = undefined;
      if (!signal.aborted) setMessage((error as Error).message);
    } finally {
      if (!signal.aborted) setBusy(undefined);
    }
  }

  const locked = !!busy || savingConfig;
  return createPortal(
    <dialog ref={dialog} className="modal handoff-dialog" aria-labelledby="handoff-title"
      onCancel={event => { event.preventDefault(); if (!locked) onClose(); }}
      onClick={event => {
        if (locked || event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
      }}>
      <header className="modal-head">
        <h2 id="handoff-title">{t("转交任务")}</h2>
        <button type="button" className="icon-button" aria-label={t("关闭")} disabled={locked} onClick={onClose}><X size={20} /></button>
      </header>
      <div className="handoff-content">
        <div className="handoff-destination">
          <label className="handoff-field">{t("智能体")}
            <select value={provider} disabled={locked || !providers.length} onChange={event => {
              resetSessions();
              setProjects([]);
              setProjectId("");
              setProjectCursor(undefined);
              setNextProject(null);
              setProvider(event.target.value as ProviderId);
            }}>{(providers.length ? providers : [provider]).map(id => <option key={id} value={id}>{agentName(id)}</option>)}</select>
          </label>
          <label className="handoff-field">{t("目录")}
            <select value={projectId} disabled={locked || !projects.length} onChange={event => {
              resetSessions();
              setProjectId(event.target.value);
            }}>{!projectId && <option value="">{projectsLoading ? t("正在加载…") : t("此目录下没有可用的智能体项目")}</option>}
              {projects.map(item => <option key={item.id} value={item.id}>{directoryLabel(item)}</option>)}</select>
          </label>
        </div>
        {project && <p className="handoff-location">
          {project.gitBranch && <code title={project.gitBranch}>{project.gitBranch}</code>}
          <span className="handoff-path" title={project.pathHint}>{project.pathHint}</span>
        </p>}
        {nextProject && <button className="button button--quiet handoff-more" type="button" disabled={locked || projectsLoading}
          onClick={() => { setMessage(""); setProjectCursor(nextProject); setReloadProjects(value => value + 1); }}>{t("加载更多项目")}</button>}
        {project && <div className="handoff-field">
          <div className="handoff-session-head">
            <label htmlFor={sessionSelectId}>{t("选择会话")}</label>
            <div className="handoff-filters" role="group" aria-label={t("筛选会话状态")}>
              {([
                { id: "all", label: t("全部") },
                { id: "managed", label: t("已接管"), icon: Layers3 },
                { id: "favorite", label: t("已收藏"), icon: Star },
              ] as const).map(item => (
                <button
                  key={item.id}
                  type="button"
                  className="handoff-filter"
                  aria-pressed={sessionFilter === item.id}
                  disabled={locked}
                  onClick={() => {
                    if (sessionFilter === item.id) return;
                    resetSessions();
                    setSessionFilter(item.id);
                  }}
                >
                  {"icon" in item && <item.icon size={13} aria-hidden="true" />}
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div className="handoff-session">
            <select id={sessionSelectId} value={targetId} disabled={locked || !sessions.length} onChange={event => selectTarget(event.target.value)}>
              <option value="">{sessionsLoading ? t("正在加载会话") : sessions.length ? t("选择会话") : t("没有匹配的会话")}</option>
              {sessions.map(item => <option key={item.id} value={item.id}>{displayName(item.title)}</option>)}
            </select>
            <button type="button" className="button button--quiet" disabled={locked || sessionsLoading} onClick={() => void createNew()}><Plus size={16} />{t("新建会话")}</button>
          </div>
        </div>}
        {nextSession && <button className="button button--quiet handoff-more" type="button" disabled={locked || sessionsLoading}
          onClick={() => { setMessage(""); setSessionCursor(nextSession); setReloadSessions(value => value + 1); }}>{t("加载更多会话")}</button>}
        {target && <>
          <ProviderConfig key={target.id} session={target} machine={machine} onState={setConfig} />
          <div className="handoff-destination">
            <ConfigSelect key={target.id + ":model"} command={config?.commands.find(c => c.name === "model")} label={t("模型")} disabled={locked} onSaving={setSavingConfig} />
            <ConfigSelect key={target.id + ":effort"} command={config?.commands.find(c => c.name === "effort")} label={t("思考强度")} disabled={locked} onSaving={setSavingConfig} />
          </div>
          {action === "thread.claim" && <p role="status">{t("该会话尚未接管，发送时将先接管。")}</p>}
          {action === "turn.queue" && <p role="status">{t("目标会话正在执行，任务将加入待执行队列。")}</p>}
          {!action && <p role="alert">{blockedReason(target)}</p>}
        </>}
        {targetId && !target && !message && <p role="status">{t("正在读取会话")}</p>}
        <label className="handoff-field">{t("任务内容")}<textarea rows={4} value={prompt}
          onChange={event => setPrompt(event.target.value)} disabled={locked} /></label>
        {message && <div className="handoff-error" role="alert">{message}
          {!target && <button type="button" className="button button--quiet" disabled={locked || projectsLoading || sessionsLoading}
            onClick={() => {
              setMessage("");
              if (targetId) setReloadSummary(value => value + 1);
              else if (projectId) setReloadSessions(value => value + 1);
              else setReloadProjects(value => value + 1);
            }}>{t("重试")}</button>}
        </div>}
      </div>
      <footer className="modal-actions handoff-actions">
        {busy && <small role="status">{busy === "claiming" ? t("正在接管目标会话") : busy === "creating" ? t("正在加载…") : t("正在发送")}</small>}
        <button type="button" className="button button--secondary" disabled={!canSend} onClick={() => void send(false)}>{t("转交")}</button>
        <button type="button" className="button button--primary" disabled={!canSend} onClick={() => void send(true)}><Send size={15} />{t("转交并打开")}</button>
      </footer>
    </dialog>, document.body,
  );
}
