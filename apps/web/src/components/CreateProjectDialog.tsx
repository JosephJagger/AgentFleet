import { projectSessionBlockReason } from "../lib/project-availability";
import { useRef, useState, type FormEvent } from "react";
import { FolderGit2, LoaderCircle, RefreshCw, X } from "lucide-react";
import { count, t, systemText } from "../i18n";
import { api } from "../lib/api";
import { displayName } from "../lib/display-name";
import { operationReader } from "../lib/worktrees";
import { providerName, type ProviderId } from "../lib/provider-catalog";
import type { HostOperation, Machine, Project } from "../lib/types";

function projectAliasFromPath(path: string): string {
  const leaf = path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  return leaf.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9]+$/, "").slice(0, 64) || "project";
}

const CUSTOM_PROJECT_LOCATION = "__custom__";

function projectParentPath(path: string): string | undefined {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return path.trim().startsWith("/") ? "/" : undefined;
  const boundary = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (boundary < 0) return undefined;
  if (boundary === 0) return trimmed[0];
  if (boundary === 2 && /^[A-Za-z]:/.test(trimmed)) return trimmed.slice(0, 3);
  return trimmed.slice(0, boundary);
}

function projectLocationOptions(machine: Machine | undefined): Array<{ path: string; projects: string[] }> {
  const choices = new Map<string, Map<string, string>>();
  for (const project of machine?.projects ?? []) {
    const parent = projectParentPath(project.pathHint);
    if (!parent) continue;
    const projects = choices.get(parent) ?? new Map<string, string>();
    if (!projects.has(project.pathHint)) projects.set(project.pathHint, project.alias);
    choices.set(parent, projects);
  }
  return [...choices].map(([path, projects]) => ({ path, projects: [...projects.values()] }));
}

function projectPathAt(parent: string, name: string): string {
  if (!parent) return name;
  const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return parent.endsWith("/") || parent.endsWith("\\") ? `${parent}${name}` : `${parent}${separator}${name}`;
}

const PROJECT_NAME_PATTERN = "[A-Za-z0-9](?:[A-Za-z0-9._]|-){0,63}";
const operationPending = (operation: HostOperation) => operation.state === "accepted" || operation.state === "running";

export function CreateProjectDialog({ machines, selectedMachineId, source, onClose, onRegistered }: {
  machines: Machine[];
  selectedMachineId?: string;
  source?: Project;
  onClose: () => void;
  onRegistered: (alias: string, hidden: number, discoveryReady: boolean) => Promise<void>;
}) {
  const online = machines.filter(machine => machine.reachability === "live" && machine.identity === "paired" &&
    machine.maintenanceCapabilities?.includes("project.add") && machine.compatibility === "compatible");
  const initial = machines.find(machine => machine.id === (source?.machineId ?? selectedMachineId)) ?? (source ? undefined : online[0]);
  const [target, setTarget] = useState(initial);
  const machineId = source?.machineId ?? target?.id ?? "";
  const [location, setLocation] = useState(() => projectLocationOptions(initial)[0]?.path ?? CUSTOM_PROJECT_LOCATION);
  const [folder, setFolder] = useState("");
  const [path, setPath] = useState("");
  const [alias, setAlias] = useState(() => {
    if (!source) return "";
    return new RegExp(`^${PROJECT_NAME_PATTERN}$`).test(source.alias) ? source.alias : projectAliasFromPath(source.alias);
  });
  const [aliasEdited, setAliasEdited] = useState(false);
  const [createDirectory, setCreateDirectory] = useState(true);
  const [selection, setSelection] = useState<Partial<Record<ProviderId, boolean>>>({});
  const [submittingHost, setSubmittingHost] = useState<Machine>();
  const busy = submittingHost !== undefined;
  const [error, setError] = useState("");
  const request = useRef<{ key: string; mutationId: string } | undefined>(undefined);
  const onlineTarget = online.find(row => row.id === machineId);
  // Registry reconciliation can briefly withdraw write admission while the
  // original operation is still pending. Keep its submitted form visible.
  const machine = submittingHost ?? onlineTarget;
  const targetName = (submittingHost ?? machines.find(row => row.id === machineId) ?? target)?.name;
  const hostOptions = submittingHost
    ? [submittingHost]
    : onlineTarget || !machineId ? online : [{ id: machineId, name: targetName ?? t("未命名主机") }, ...online];
  const providers = machine?.discovery?.projectRegistrationProviders;
  const locations = projectLocationOptions(machine);
  const existing = new Set(source ? [source, ...(machine?.projects ?? []).filter(project => project.pathHint === source.pathHint)]
    .map(project => project.provider ?? "codex") : []);
  const missing = (providers ?? []).filter(provider => !existing.has(provider));
  const defaultSelection = missing.filter(provider => !source || !projectSessionBlockReason(machine, provider));
  const selected = missing.filter(provider => selection[provider] ?? defaultSelection.includes(provider));
  const syncActivated = Boolean(source && selected.length === defaultSelection.length &&
    selected.every(provider => defaultSelection.includes(provider)));
  const custom = location === CUSTOM_PROJECT_LOCATION;
  const effectivePath = source?.pathHint ?? (custom ? path.trim() : folder.trim() ? projectPathAt(location, folder.trim()) : "");
  const effectiveAlias = alias.trim();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !onlineTarget || !effectivePath || !effectiveAlias || !selected.length) return;
    const create = !source && (!custom || createDirectory);
    const key = JSON.stringify([machineId, effectivePath, effectiveAlias, create, selected]);
    if (request.current?.key !== key) request.current = { key, mutationId: crypto.randomUUID() };
    setSubmittingHost(onlineTarget);
    setError("");
    try {
      let operation = await api.createProject(machineId, effectivePath, effectiveAlias, create, selected, request.current.mutationId);
      const read = operationReader(operation, Date.now() + 120_000);
      for (;;) {
        if (!operationPending(operation) && operation.state !== "succeeded") {
          request.current = undefined;
          throw new Error(operation.error?.message ?? t("项目创建未完成，请重试"));
        }
        const rows = operation.result?.projects;
        if (operation.state === "succeeded" && Array.isArray(rows) && selected.every(provider =>
          rows.some(row => row?.provider === provider && typeof row.projectId === "string"))) {
          await onRegistered(effectiveAlias, rows.filter(row => row?.visible === false).length, operation.result?.discoveryReady !== false);
          onClose();
          return;
        }
        const next = await read(1_000);
        if (!next) throw new Error(t("主机仍在处理项目，请稍后刷新项目列表"));
        operation = next;
      }
    } catch (reason) {
      setError(systemText(reason instanceof Error ? reason.message : String(reason)));
    } finally {
      setSubmittingHost(undefined);
    }
  }

  return <div className="modal-backdrop" role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section className="modal modal--compact" role="dialog" aria-modal="true" aria-labelledby="new-project-title">
      <div className="modal-head">
        <h2 id="new-project-title">{source ? t("配置项目") : t("创建项目")}</h2>
        <button type="button" className="icon-button" aria-label={t("关闭")} disabled={busy} onClick={onClose}><X size={18} /></button>
      </div>
      <form className="stack-form" onSubmit={submit}>
        <label><span>{t("主机")}</span><select value={machineId} disabled={busy || !!source} onChange={event => {
          const next = online.find(host => host.id === event.target.value);
          if (!next) return;
          setTarget(next);
          setLocation(projectLocationOptions(next)[0]?.path ?? CUSTOM_PROJECT_LOCATION);
          setFolder(""); setPath(""); setAlias(""); setAliasEdited(false);
          setCreateDirectory(true); setSelection({}); setError("");
        }}>
          {!machineId && <option value="" disabled>{t("主机")}</option>}
          {hostOptions.map(host => <option value={host.id} key={host.id}>{displayName(host.name)}</option>)}
        </select></label>
        {source && <div className="project-path-preview"><strong>{displayName(source.alias)}</strong><code>{displayName(source.pathHint)}</code></div>}
        {!machine ? <p role="status">{t("没有支持创建项目的在线主机")}</p> :
          !providers ? <p role="status">{t("请先更新主机连接服务以支持多智能体项目")}</p> :
          <>
            {!source && <>
              <label><span>{t("创建位置")}</span><select value={location} disabled={busy} onChange={event => {
                setLocation(event.target.value); setFolder(""); setPath(""); setAlias("");
                setAliasEdited(false); setCreateDirectory(true);
              }}>
                {locations.map(choice => <option key={choice.path} value={choice.path}>{t("{0}（与{1}同级）", choice.path,
                  choice.projects.length === 1 ? choice.projects[0] : count(choice.projects.length, "个项目"))}</option>)}
                <option value={CUSTOM_PROJECT_LOCATION}>{t("自定义完整路径")}</option>
              </select></label>
              {custom ? <>
                <label><span>{t("项目路径")}</span><input value={path} disabled={busy} onChange={event => {
                  setPath(event.target.value);
                  if (!aliasEdited) setAlias(projectAliasFromPath(event.target.value));
                }} placeholder={t("例如：/home/me/projects/my-app")} required autoFocus /></label>
                <label className="checkbox-row"><input type="checkbox" checked={createDirectory} disabled={busy}
                  onChange={event => setCreateDirectory(event.target.checked)} />{t("路径不存在时创建目录")}</label>
              </> : <>
                <label><span>{t("新项目文件夹")}</span><input value={folder} disabled={busy} onChange={event => {
                  setFolder(event.target.value);
                  if (!aliasEdited) setAlias(projectAliasFromPath(event.target.value));
                }} pattern={PROJECT_NAME_PATTERN} placeholder="my-app" required autoFocus /></label>
                <div className="project-path-preview" aria-live="polite"><span>{t("将创建在")}</span><code>{effectivePath || projectPathAt(location, "my-app")}</code></div>
              </>}
            </>}
            <label><span>{t("项目名称")}</span><input value={alias} disabled={busy} onChange={event => {
              setAlias(event.target.value); setAliasEdited(true);
            }} pattern={PROJECT_NAME_PATTERN} placeholder="my-app" required /></label>
            <fieldset className="worktree-toggle" disabled={busy}>
              <legend>{t("添加到 Agent")}</legend>
              {providers.length ? providers.map(provider => {
                const registered = existing.has(provider);
                const note = registered ? t("已登记") : projectSessionBlockReason(machine, provider);
                return <label key={provider} className="checkbox-row"><input type="checkbox" disabled={registered}
                  checked={registered || selected.includes(provider)} onChange={event => {
                    const checked = event.target.checked;
                    setSelection(current => ({ ...current, [provider]: checked }));
                  }} /><span>{providerName(provider)}{note && <small className="subtle"> · {note}</small>}</span></label>;
              }) : <p className="subtle">{t("该主机尚未识别到可登记项目的智能体")}</p>}
              {source && providers.length > 0 && !defaultSelection.length && !selected.length &&
                <p className="subtle" role="status">{t("当前没有待同步的已激活 Agent")}</p>}
            </fieldset>
            <button className="button button--primary button--full" disabled={busy || !effectivePath || !effectiveAlias || !selected.length}>
              {busy ? <LoaderCircle className="spin" size={16} /> : source ? <RefreshCw size={16} /> : <FolderGit2 size={16} />}
              {busy ? t("正在登记项目") : syncActivated ? t("同步已激活 Agent")
                : source ? t("同步到 {0} 个 Agent", selected.length) : t("创建并添加到 {0} 个 Agent", selected.length)}
            </button>
          </>}
        {error && <p className="catalog-error" role="alert">{error}</p>}
      </form>
    </section>
  </div>;
}
