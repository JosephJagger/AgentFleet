import { useVisiblePoll } from "./useVisiblePoll";
import {NativeAntigravityUpdate} from './NativeAntigravityUpdate';
import { useCallback, useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { api } from "../lib/api";
import type { Dashboard, HostOperation } from "../lib/types";
import { displayName } from "../lib/display-name";
import { runtimeRollout } from "../lib/runtime-rollout";
import { providerUpdateOffer } from "../lib/provider-updates";
import type { Machine } from "../lib/types";
import { t, systemText } from "../i18n";
import { HostUpdateStatus, type AgentReleaseStatus } from "./HostUpdateStatus";
import { ManagedHostAction, managedVersion } from "./ManagedHostAction";
import type {ManagedChannel} from "../lib/managed-provider";
import "./ManagedUpgradeCenter.css";

export function UpdateCenter({ dashboard }: { dashboard: Dashboard }) {
  const [release, setRelease] = useState<AgentReleaseStatus>();
  const [channels,setChannels]=useState<ManagedChannel[]>([]);
  const [build, setBuild] = useState("");
  const [error, setError] = useState("");
  const [operations, setOperations] = useState<Record<string, HostOperation[]>>({});
  const [submitting, setSubmitting] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState("");
  const mutations = useRef(new Map<string, string>());
  const inFlight = useRef(new Set<string>());
  const hosts = dashboard.machines.filter(machine => machine.identity === "paired");
  const hostKey = hosts.map(machine => machine.id).sort().join(",");
  const refresh = useCallback(async (signal: AbortSignal) => {
    try {
      const next = await api.agentReleaseStatus(signal);
      if (signal.aborted || document.hidden) return;
      setRelease(next);
      setError("");
      const results = await Promise.all(hostKey.split(",").filter(Boolean).map(async id => [id, await api.hostOperations(id, signal)] as const));
      if (!signal.aborted) setOperations(Object.fromEntries(results));
    } catch (reason) {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : t("读取升级状态失败"));
    }
  }, [hostKey]);
  const refreshChannels = useCallback(async (signal: AbortSignal) => {
    try {
      const value = await api.managedReleases(signal);
      if (!signal.aborted) setChannels(value.channels);
    } catch { /* Retain the last successful channel list. */ }
  }, []);
  useVisiblePoll(true, 10_000, refresh);
  useVisiblePoll(true, 10_000, refreshChannels);
  useEffect(() => {
    if (!dashboard.user.platformAdmin) return;
    const controller = new AbortController();
    void api.release().then(value => { if (!controller.signal.aborted) setBuild(value.build); }).catch(() => undefined);
    return () => controller.abort();
  }, [dashboard.user.platformAdmin]);
  const codexOffer = (machine: Machine) => {
    const offer = providerUpdateOffer("codex", machine, undefined, machine.codexVersion);
    return offer?.kind === "codex-confirm" ? offer : undefined;
  };
  const awaiting = hosts.filter(machine => codexOffer(machine));
  /** One explicit approval per host and per exact version; the host re-checks that version is still the pending one. */
  async function confirmCodex(targets: Machine[]) {
    if (confirming) return;
    setConfirming(true); setError(""); setNotice("");
    let accepted = 0;
    for (const machine of targets) {
      const offer = codexOffer(machine);
      if (!offer) continue;
      try { await api.providerRuntimeOperation(machine.id, { action: "confirm", provider: "codex", version: offer.latest }, crypto.randomUUID()); accepted += 1; }
      catch (reason) { setError(`${displayName(machine.name)}：${reason instanceof Error ? reason.message : t("操作未完成")}`); }
    }
    if (accepted) setNotice(t("已提交 {0} 台主机的确认，主机会在任务和通话结束后切换。", accepted));
    setConfirming(false);
  }
  async function check(id: string) {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id); setSubmitting(value => ({ ...value, [id]: true })); setError("");
    const mutation = mutations.current.get(id) ?? crypto.randomUUID();
    mutations.current.set(id, mutation);
    try {
      const operation = await api.hostOperation(id, "agent.update", mutation);
      mutations.current.delete(id);
      setOperations(value => ({ ...value, [id]: [operation, ...(value[id] ?? []).filter(item => item.id !== operation.id)] }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t("操作未完成")); }
    finally { inFlight.current.delete(id); setSubmitting(value => ({ ...value, [id]: false })); }
  }
  return <section className="settings-block update-center">
    <header className="config-heading"><h2><Download size={18}/>{t("更新中心")}</h2><p>{t("后台准备，空闲切换。任务和通话继续使用当前版本。")}</p></header>
    <dl className="update-center__summary">
      <div><dt>{t("网页面板")}</dt><dd>{build || t("由管理员发布")}</dd></div>
      <div><dt>{t("连接服务发布版本")}</dt><dd>{release?.publicVersion || t("等待核验")}</dd></div>
      {dashboard.compatibilityProfile.managedCodexVersion && <div><dt>{t("本站托管 Codex 目标")}</dt><dd>{dashboard.compatibilityProfile.managedCodexVersion}</dd></div>}
    </dl>
    {error && <p role="alert" className="catalog-error">{systemText(error)}</p>}
    {notice && <p role="status">{notice}</p>}
    {awaiting.length > 0 && <div className="update-center__confirm" role="group" aria-label={t("等待确认的 Codex 更新")}>
      <p>{t("{0} 台主机已验证新的 Codex，等待你确认后才会更新。", awaiting.length)}</p>
      <button type="button" className="button button--primary" disabled={confirming} onClick={() => void confirmCodex(awaiting)}>{t("确认全部 {0} 台主机的 Codex 更新", awaiting.length)}</button>
    </div>}
    <p className="subtle">{t("离线主机显示最后上报版本；重新连接后自动检查。安装方式不影响后续服务更新。")}</p>
    <div className="update-center__hosts">
      {hosts.map(machine => {
        const history = operations[machine.id] ?? [];
        const pending = history.some(item => item.type === "agent.update" && ["accepted", "running", "unknown"].includes(item.state));
        const runtime = runtimeRollout(machine, dashboard.compatibilityProfile.managedCodexVersion, dashboard.compatibilityProfile.schemaHash, dashboard.compatibilityProfile.validationStatus === "verified");
        return <article key={machine.id} className="update-center__host">
          <header><strong>{displayName(machine.name)}</strong><span>{machine.os} · {t(machine.reachability === "live" ? "在线" : "离线")}</span><button type="button" className="button button--quiet" disabled={Boolean(submitting[machine.id]) || pending || machine.reachability !== "live" || !machine.maintenanceCapabilities?.includes("agent.update")} onClick={() => void check(machine.id)}><RefreshCw size={14}/>{pending ? t("等待主机核验") : t("检查并更新")}</button></header>
          <HostUpdateStatus machine={machine} operations={history} release={release} compact/><div className="update-center__components"><details><summary>{t("连接服务")} <strong>{machine.agentVersion}</strong></summary><HostUpdateStatus machine={machine} operations={history} release={release}/></details>
          <div><p>Codex <strong>{machine.codexVersion || t("尚未上报")}</strong></p><small>{runtime.label}</small>{runtime.error && <p className="catalog-error">{systemText(runtime.error)}</p>}{codexOffer(machine) && <button type="button" className="button button--quiet" disabled={confirming} onClick={() => void confirmCodex([machine])}>{t("确认更新到 {0}", codexOffer(machine)!.latest)}</button>}</div>{(["claude","grok"] as const).map(provider=><div key={provider}><p>{provider==="claude"?"Claude Code":"Grok Build"} <strong>{managedVersion(machine,provider)||t("尚未上报")}</strong></p><ManagedHostAction machine={machine} provider={provider} target={channels.find(c=>c.provider===provider)?.target}/></div>)}<div><p>Antigravity <strong>{machine.agentRuntimes?.antigravity?.version||t("尚未上报")}</strong></p><NativeAntigravityUpdate key={machine.id} machine={machine} operations={history}/></div></div>
        </article>;
      })}
      {!hosts.length && <p>{t("添加主机并连接后，可在这里查看更新进度。")}</p>}
    </div>
    {dashboard.user.platformAdmin && <p className="subtle">{t("全站托管目标与发布记录请在「管理 → 托管升级」中查看。")}</p>}
  </section>;
}
