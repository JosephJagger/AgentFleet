import { wordSpace, t, locale, localized, systemText } from "../i18n";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { permissionNames, permissionSources, type PermissionPreferences, type PermissionProfile, type PermissionScope } from "../lib/permissions";
import type { RuntimeSettings } from "../lib/codex-settings";

const descriptions: Record<PermissionProfile, string> = localized(() => ({
  project: t("项目内写入，默认不联网。额外访问需在面板确认。"),
  network: t("项目内写入并允许联网，可下载依赖。项目外操作仍需确认。"),
  full: t("使用安装账号的文件、网络与系统权限，不再逐次审批。可用于部署。"),
}));

// Preserve unsaved changes across dialog dismissals after the first open.
export function SessionPermissions({ open, sessionId, observed }: { open: boolean; sessionId: string; observed?: RuntimeSettings | null }) {
  const [visited, setVisited] = useState(false);
  useEffect(() => { if (open) setVisited(true); }, [open]);
  return open || visited ? <PermissionPanel sessionId={sessionId} observed={observed} /> : null;
}

export function PermissionPanel({ machineId, projectId, workspace = false, sessionId, observed }: { machineId?: string; projectId?: string; workspace?: boolean; sessionId?: string; observed?: RuntimeSettings | null }) {
  const kind = workspace ? "workspace" : projectId ? "projects" : machineId ? "machines" : "sessions";
  const id = projectId ?? machineId ?? sessionId ?? "";
  const fixedScope = workspace ? "workspace" : projectId ? "project" : machineId ? "machine" : undefined;
  const [data, setData] = useState<PermissionPreferences | null>(null);
  const [scope, setScope] = useState<PermissionScope>(fixedScope ?? "session");
  const [choice, setChoice] = useState<PermissionProfile | "inherit">("inherit");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError(""); setMessage(""); setConfirmed(false);
    void api.permissions(kind, id, controller.signal).then(value => {
      if (!controller.signal.aborted) { setData(value); setChoice(value.preferences[scope]?.profile ?? "inherit"); }
    }).catch(reason => { if (!controller.signal.aborted) setError((reason as Error).message); });
    return () => controller.abort();
  }, [id, kind, scope, reload]);
  async function save() {
    if (!data) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const value = await api.savePermissions(kind, id, { scope, profile: choice === "inherit" ? null : choice, revision: data.preferences[scope]?.revision ?? 0, confirmFullAccess: confirmed });
      setData(value); setConfirmed(false); setMessage(t("权限已保存，新提交的任务生效。正在执行和已排队的任务不变。"));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  const effective = data && (data.source === "session" ? t("此会话单独设置") : t("继承自{0}", permissionSources[data.source]));
  const content = <>
    <p className="permission-chain">{t("统一默认")}<span>→</span> {t("主机默认")}<span>→</span> {t("项目")}<span>→</span> {t("会话")}<small>{t("下级默认继承，可单独覆盖")}</small></p>
    {data && <p className="permission-effective">{t("下一任务：")}<strong>{permissionNames[data.profile]}</strong><span>{machineId ? permissionSources[data.source] : effective}</span></p>}
    {observed?.permissions && <p className="subtle">{t("最近任务实际采用：")}{wordSpace()}{permissionNames[observed.permissions.profile]} · {permissionSources[observed.permissions.source] ?? observed.permissions.source} · {new Date(observed.permissions.acceptedAt).toLocaleString(locale())}</p>}
    {!fixedScope && <label className="permission-scope">{t("设置范围")}<select aria-label={t("权限设置范围")} disabled={busy} value={scope} onChange={event => { setScope(event.target.value as PermissionScope); setConfirmed(false); }}><option value="session">{t("此会话")}</option><option value="project">{t("此项目的所有会话")}</option><option value="machine">{t("此主机的所有项目")}</option></select></label>}
    {data && <fieldset className="permission-options" disabled={busy}>
      <legend>{t("任务执行权限")}</legend>
      <label className="permission-inherit"><input type="radio" name={`permission-${id}`} checked={choice === "inherit"} onChange={() => { setChoice("inherit"); setConfirmed(false); }} />{scope === "workspace" ? t("使用系统默认（项目内开发）") : t("继承上级权限")}</label>
      <div className="permission-cards">{(["project", "network", "full"] as const).map(profile => <label key={profile} className={`permission-card${choice === profile ? " is-selected" : ""}`}>
        <span><input type="radio" name={`permission-${id}`} value={profile} checked={choice === profile} disabled={!data.supported && profile !== "project"} onChange={() => { setChoice(profile); setConfirmed(false); }} /><strong>{permissionNames[profile]}</strong></span><small>{descriptions[profile]}</small>
      </label>)}</div>
      {choice === "full" && <label className="permission-confirm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{t("我确认允许")}{wordSpace()}{scope === "workspace" ? t("当前工作区中继承统一默认的会话") : scope === "machine" ? t("继承此主机配置的项目和会话") : scope === "project" ? t("继承此项目配置的会话") : t("此会话")}{wordSpace()}{t("使用安装账号的完整权限，包括修改项目外文件和执行部署。")}</label>}
    </fieldset>}
    {data && !data.supported && <p className="subtle">{t("请先在主机页更新连接服务，才能使用联网开发或主机完整访问。")}</p>}
    <div className="permission-actions"><button className="button button--primary" type="button" disabled={!data || busy || (choice === "full" && !confirmed)} onClick={() => void save()}>{busy ? t("保存中…") : t("保存权限")}</button><button className="button button--quiet" type="button" disabled={busy} onClick={() => setReload(value => value + 1)}>{t("刷新配置")}</button></div>
    {message && <p role="status">{systemText(message)}</p>}{error && <p className="catalog-error" role="alert">{systemText(error)}</p>}
  </>;
  const machineSummary = data ? `${permissionNames[data.profile]} · ${permissionSources[data.source]}` : t("读取配置中");
  return fixedScope ? <section className="permission-panel permission-panel--host" aria-label={t("默认执行权限")}><details className="host-config-disclosure" open><summary><span><strong>{t("默认执行权限")}</strong><small>{machineSummary}</small></span></summary><div className="host-config-disclosure__body">{content}</div></details></section> : <details className="permission-panel session-config-section"><summary><span>{t("执行权限")}<small>{data ? `${permissionNames[data.profile]} · ${effective}` : t("读取配置中")}</small></span></summary>{content}</details>;
}
