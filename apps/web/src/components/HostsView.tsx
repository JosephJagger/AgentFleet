import { HostRuntimeProgress } from "./HostRuntimeProgress";
import { HostProviderVersions } from "./HostProviderVersions";
import { displayName } from "../lib/display-name";
import { HostUpdateStatus, type AgentReleaseStatus } from "./HostUpdateStatus";
import { HostNativeManagement } from "./HostNativeManagement";
import { HostVersionStorage } from "./HostVersionStorage";
import { SettingsSections } from "./SettingsSections";
import { Server, Paperclip, BookOpen, ArrowRight, KeyRound, UserRound } from "lucide-react";
import { HostSshAccess } from "./HostSshAccess";
import { HostRecovery, repairCommand } from "./HostRecovery";
export { repairCommand } from "./HostRecovery";
import { wordSpace, t, locale, localized, systemText } from "../i18n";
import { AlertTriangle, Check, Copy, Download, LoaderCircle, RefreshCw, RotateCcw, Stethoscope, Trash2, Unplug } from "lucide-react";
import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useVisiblePoll } from "./useVisiblePoll";
import { api } from "../lib/api";
import type { HostOperation, Machine, MaintenanceType } from "../lib/types";
import { DiscoveryStatus } from "./DiscoveryStatus";
import { CodexCommandGuide } from "./CodexCommandGuide";
import { HostCards } from "./HostCards";
import { HostCodexInventory } from "./HostCodexInventory";
import { HostReadiness } from "./HostReadiness";
import { HostImageStorage } from "./HostImageStorage";

const operationNames: Record<MaintenanceType, string> = localized(() => ({ "directory.changes":t("查看改动"), "provider.runtime":t("智能体版本管理"), "versions.preview":t("检查版本"), "versions.clean":t("清理旧版本"), "connection.repair":t("一键恢复连接"), "images.preview": t("预览会话图片"), "images.clean": t("清理会话图片"), "commands.reconcile": t("核验主机回执"), "session.reconcile": t("重试恢复"), "catalog.refresh": t("重新扫描"), "agent.update": t("检查并更新"), "runtime.reconnect": t("重新连接 Codex"), "diagnostics.collect": t("检查连接"), "codex.host": t("主机原生管理"), "project.add": t("创建项目"), "worktree.create":t("新建工作树"), "worktree.merge":t("合并工作树"), "worktree.remove":t("删除工作树") }));
const operationStates: Record<HostOperation["state"], string> = localized(() => ({ accepted: t("等待主机"), running: t("正在处理"), succeeded: t("主机已完成"), failed: t("操作未完成"), unknown: t("结果待核验"), expired: t("操作已过期") }));
const operationDescriptions: Partial<Record<MaintenanceType, string>> = localized(() => ({
  "connection.repair":t("自动检查连接、核验旧任务、重连 Codex 并同步项目与会话。不会重发原命令。"),
  "diagnostics.collect": t("诊断连接服务、网络和 Codex 运行环境。"),
  "catalog.refresh": t("重新同步项目、会话、模型和插件清单。"),
  "agent.update": t("主机空闲时检查并安装新版连接服务。"),
  "runtime.reconnect": t("重启 Codex 会话服务并重新读取运行状态。"),
}));


function OperationResult({ result }: { result: Record<string, unknown> }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("主机返回详情")}</summary>
    {open && <pre>{JSON.stringify(result, null, 2)}</pre>}
  </details>;
}

function profileValue(profile: Record<string, unknown> | undefined, ...keys: string[]): string {
  for (const key of keys) { const value = profile?.[key]; if (typeof value === "string" && value) return value; }
  return t("尚未上报");
}

export function HostsView({ machines, selectedId, onSelect, onPair, onRemove, onChanged, onConfigure, renderCompatibility, canManageSsh = false }: { canManageSsh?: boolean; machines: Machine[]; onConfigure?: (id: string) => void; selectedId?: string; onSelect: (id: string) => void; onPair: () => void; onRemove: (machine: Machine) => void; onChanged: () => Promise<void>; renderCompatibility: (machine: Machine) => ReactNode }) {
  const machine = selectedId ? machines.find((item) => item.id === selectedId) : machines[0];
  const [section, setSection] = useState<"overview" | "storage" | "guide" | "environment" | "ssh">("overview");
  const [release, setRelease] = useState<AgentReleaseStatus>();
  const refreshRelease = useCallback(async (signal: AbortSignal) => {
    try { const next = await api.agentReleaseStatus(signal); if (!signal.aborted) setRelease(next); }
    catch { if (!signal.aborted) setRelease(undefined); }
  }, []);
  useVisiblePoll(!!machine && section === "overview", 30_000, refreshRelease);
  const machineId = machine?.id;
  const [history, setHistory] = useState<{ machineId: string; rows: HostOperation[] }>();
  const operations = history && history.machineId === machineId ? history.rows : [];
  const [operationsOpen, setOperationsOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [alias, setAlias] = useState(machine?.name ?? "");
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const mutationRef = useRef(new Map<string, string>());
  const generation = useRef(0);
  useEffect(() => { setAlias(machine?.name ?? ""); setSaved(false); setCopied(false); }, [machineId, machine?.name]);
  useEffect(() => { generation.current++; setHistory(undefined); setOperationsOpen(false); setError(""); }, [machineId]);
  const refreshOperations = useCallback(async (signal: AbortSignal) => {
    if (!machineId) return;
    try {
      const rows = await api.hostOperations(machineId, signal);
      if (!signal.aborted) {
        setHistory(current => current?.machineId === machineId && current.rows === rows ? current : { machineId, rows });
        setError("");
      }
    } catch (reason) { if (!signal.aborted) setError((reason as Error).message); }
  }, [machineId]);
  useVisiblePoll(!!machine && (section === "overview" || section === "storage"), 3_000, refreshOperations);
  const pending = operations.some((operation) => ["accepted", "running"].includes(operation.state));
  // Read-only diagnostics remain available while an update is pending.
  const diagnosing = operations.some(operation => operation.type === "diagnostics.collect" && ["accepted", "running"].includes(operation.state));
  // The repair button only reflects a repair that is actually running, not any other maintenance operation.
  const repairing = operations.some((operation) => operation.type === "connection.repair" && ["accepted", "running"].includes(operation.state));
  useEffect(() => { if (pending) setOperationsOpen(true); }, [pending]);
  async function operate(type: MaintenanceType) {
    if (!machine) return;
    const hostId = machine.id;
    const currentGeneration = generation.current;
    const key = `${hostId}:${type}`;
    const id = mutationRef.current.get(key) ?? crypto.randomUUID();
    mutationRef.current.set(key, id);
    setBusy(true); setError("");
    try {
      const operation = await api.hostOperation(hostId, type, id);
      if (generation.current === currentGeneration) setHistory(current => ({
        machineId: hostId,
        rows: [operation, ...(current?.machineId === hostId ? current.rows.filter(item => item.id !== operation.id) : [])],
      }));
      mutationRef.current.delete(key); await onChanged();
    }
    catch (reason) { setError((reason as Error).message); } finally { setBusy(false); }
  }
  if (!machine) return <section className="wide-view"><h1>{selectedId ? t("该主机不存在或已移除") : t("连接你的主机")}</h1><p>{selectedId ? t("请选择其他主机，或添加新主机。") : t("一条命令连接，自动发现已有项目和会话。")}</p><HostCards machines={machines} onSelect={onSelect} /><button className="button button--primary" type="button" onClick={onPair}>{t("添加主机")}</button></section>;
  const repair = repairCommand(machine, location.origin);
  return <section className="wide-view hosts-view"><div className="wide-view__heading"><div><h1>{t("主机")}</h1></div><button className="button button--primary" type="button" onClick={onPair}>{t("添加主机")}</button></div>
    <HostCards machines={machines} selectedId={machine.id} onSelect={onSelect} />
    {machine.reachability === "unreachable" && <HostRecovery key={`recovery:${machine.id}`} machine={machine} />}
    <SettingsSections topLevel label={t("主机管理分类")} value={section} onChange={setSection} items={[
      {id:"overview",label:t("状态与连接"),icon:<Server size={18}/>},
      {id:"environment",label:t("账号与工具"),icon:<UserRound size={18}/>},
      {id:"ssh",label:t("主机互通"),icon:<KeyRound size={18}/>},
      {id:"storage",label:t("附件和版本"),icon:<Paperclip size={18}/>},
      {id:"guide",label:t("使用帮助"),icon:<BookOpen size={18}/>},
    ]}/>
    {section === "environment" && <section className="settings-block"><HostNativeManagement key={machine.id} machine={machine}/></section>}
    {section === "ssh" && <HostSshAccess key={`ssh:${machine.id}`} machine={machine} machines={machines} canManage={canManageSsh} />}
    <div hidden={section !== "storage"} className="host-category">
    {section === "storage" && error && <p className="catalog-error" role="alert">{systemText(error)}</p>}
    <HostImageStorage key={`images:${machine.id}`} machineId={machine.id} name={displayName(machine.name)} active={section === "storage"} />
    <HostProviderVersions key={`provider-versions:${machine.id}`} machine={machine} operations={operations} active={section === "storage"} />
    <HostVersionStorage key={`versions:${machine.id}`} machine={machine} operations={operations} active={section === "storage"} />
    </div><div hidden={section !== "overview"} className="host-category">
    {onConfigure && <button className="host-settings-link" aria-label={t("前往配置")} type="button" onClick={() => onConfigure(machine.id)}><span><strong>{t("Codex 配置")}</strong><small>{t("模型、语音与权限在设置中统一管理")}</small></span><span>{t("前往配置")} <ArrowRight size={17}/></span></button>}
    <div className="host-workspace"><section className="settings-block"><div className="host-heading"><div><h2>{displayName(machine.name)}</h2><span>{machine.os} · {machine.arch} · {machine.reachability === "live" ? t("在线") : machine.reachability === "connecting" ? t("正在初始化") : machine.reachability === "reconciling" ? t("正在同步") : machine.reachability === "reconnecting" ? t("正在重连") : t("离线")}</span></div><button className="button machine-remove-trigger" type="button" onClick={() => onRemove(machine)}><Trash2 size={14} />{t("移除主机")}</button></div>
      <form className="host-alias" onSubmit={async (event) => { event.preventDefault(); setBusy(true); setSaved(false); try { await api.updateMachineAlias(machine.id, alias.trim() || null); await onChanged(); setSaved(true); } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); } }}><label>{t("显示名称")}<input value={alias} maxLength={80} onChange={(event) => { setAlias(event.target.value); setSaved(false); }} /></label><button type="submit" className="button button--quiet" disabled={busy}>{saved ? t("已保存") : t("保存名称")}</button></form><p className="subtle">{t("系统主机名：")}{wordSpace()}{displayName(machine.hostname)}</p>
      <DiscoveryStatus discovery={machine.discovery} />
      <div className="host-common-actions">{(["agent.update", "catalog.refresh"] as MaintenanceType[]).map(type => <button type="button" className="button button--quiet" key={type} disabled={busy || pending || machine.reachability !== "live" || !machine.maintenanceCapabilities?.includes(type)} onClick={() => void operate(type)}>{type === "agent.update" ? <Download size={16}/> : <RefreshCw size={16}/>}<span>{operationNames[type]}<small>{operationDescriptions[type]}</small></span></button>)}</div>
      <div className="host-repair-primary"><div><strong>{t("连接异常时从这里恢复")}</strong><small>{machine.reachability === "live" ? operationDescriptions["connection.repair"] : machine.reachability === "connecting" ? t("正在初始化") : machine.reachability === "reconciling" ? t("正在同步") : machine.reachability === "reconnecting" ? t("正在重连") : t("主机离线，需先在主机启动 AgentFleets 连接服务。")}</small></div><button type="button" className="button button--primary" disabled={busy || pending || machine.reachability !== "live" || !machine.maintenanceCapabilities?.includes("connection.repair")} title={!machine.maintenanceCapabilities?.includes("connection.repair") ? t("连接服务更新后即可使用") : operationDescriptions["connection.repair"]} onClick={() => void operate("connection.repair")}><RotateCcw className={repairing ? "spin" : undefined} size={17} />{repairing ? t("正在恢复") : t("一键恢复连接")}</button></div>
      <details className="host-operation-tools"><summary>{t("高级维护工具")}</summary><p>{t("仅在需要单独诊断某一步时使用。")}</p><div className="host-operation-buttons">{(["diagnostics.collect", "runtime.reconnect"] as MaintenanceType[]).map((type) => <div className="host-operation-action" key={type}><button type="button" className="button button--quiet" disabled={busy || (type === "diagnostics.collect" ? diagnosing : pending) || machine.reachability !== "live" || !machine.maintenanceCapabilities?.includes(type)} title={!machine.maintenanceCapabilities?.includes(type) ? t("当前 Agent 尚未提供此操作") : operationDescriptions[type]} aria-describedby={`host-operation-help-${type}`} onClick={() => void operate(type)}>{type === "agent.update" ? <Download size={15} /> : type === "diagnostics.collect" ? <Stethoscope size={15} /> : type === "runtime.reconnect" ? <Unplug size={15} /> : <RefreshCw size={15} />}{operationNames[type]}</button><small id={`host-operation-help-${type}`}>{operationDescriptions[type]}</small></div>)}</div></details>
      {machine.reachability === "live" && (!machine.maintenanceCapabilities?.length || operations.some(operation => operation.type === "agent.update" && operation.state === "failed")) && <details className="repair-command"><summary>{t("本机修复安装命令")}</summary><p>{t("在这台主机安装 AgentFleets 的原账号中执行后，会保留已有连接并修复服务。")}</p><code>{repair}</code><button type="button" className="button button--quiet" onClick={async () => { try { await navigator.clipboard.writeText(repair); setCopied(true); } catch { setError(t("复制失败，请手动选中命令复制")); } }}><Copy size={14} />{copied ? t("已复制") : t("复制命令")}</button></details>}
      {section === "overview" && error && <p className="catalog-error" role="alert">{systemText(error)}</p>}
      <details className="host-operation-list" aria-label={t("主机操作记录")} open={operationsOpen} onToggle={event => setOperationsOpen(event.currentTarget.open)}><summary><span>{t("操作记录")}</span><small>{operations.length ? t("最近 {0} 条", operations.length) : t("暂无记录")}</small></summary>
        {operationsOpen && <div className="host-operation-list__body">{operations.length === 0 ? <p className="subtle">{t("还没有维护操作。")}</p> : operations.map((operation) => <article key={operation.id} className={`host-operation host-operation--${operation.state}`}>{["accepted", "running"].includes(operation.state) ? <LoaderCircle className="spin" size={16} /> : operation.state === "succeeded" ? <Check size={16} /> : <AlertTriangle size={16} />}<div><strong>{operationNames[operation.type]}<span>{operation.type === "provider.runtime" && operation.result?.accepted === true ? t("请求已接受，进度见智能体版本") : operation.type === "agent.update" && operation.state === "succeeded" && operation.result?.phase === "current" ? t("检查完成，未执行升级") : operationStates[operation.state]}</span></strong>{operation.error && <p>{systemText(operation.error.message)}</p>}{operation.state === "unknown" && <p>{t("等待核验实际主机状态，请勿重复提交。")}</p>}<small>{new Date(operation.updatedAt).toLocaleString(locale())}</small>{operation.type === "agent.update" && ["accepted", "running"].includes(operation.state) && <HostRuntimeProgress machine={machine}/>}{operation.result && <OperationResult result={operation.result}/>}</div></article>)}</div>}
      </details>
    </section><section className="settings-block host-runtime"><h2>{t("运行状态")}</h2>
      {machine.maintenance && <p role="status">{t("主机正在维护，等待安全重启；当前任务可继续，暂不接受新任务")}</p>}
      <HostReadiness discovery={machine.discovery} online={machine.reachability === "live"} onAction={type => void operate(type)} disabled={busy || pending} diagnosticsDisabled={busy || diagnosing} capabilities={machine.maintenanceCapabilities} />
      <dl><div><dt>{t("面板使用的 Codex")}</dt><dd>{!machine.codexVersion || machine.codexVersion === "unknown" ? t("等待主机报告") : machine.codexVersion}</dd></div></dl>
      <HostUpdateStatus key={machine.id} machine={machine} operations={operations} release={release} />

      <p className="host-help">{t("Codex 版本是程序版本，不是模型名称。模型和权限在「设置 → Codex 配置」中管理。")}</p>
      <details className="host-technical" key={`technical:${machine.id}`}><summary>{t("版本与兼容性详情")}</summary><HostCodexInventory machine={machine} /><dl><div><dt>{t("运行账号")}</dt><dd>{profileValue(machine.codexProfile, "account", "username", "osAccount")}</dd></div><div><dt>{t("Codex 数据目录")}</dt><dd>{profileValue(machine.codexProfile, "codexHome")}</dd></div><div><dt>{t("宿主机程序路径")}</dt><dd>{profileValue(machine.codexProfile, "hostCodexPath", "hostPath")}</dd></div><div><dt>{t("面板程序路径")}</dt><dd>{profileValue(machine.codexProfile, "runtimePath", "executablePath", "servicePath")}</dd></div></dl><p className="subtle">{t("面板和主机自装的 Codex 可以使用不同版本，以上均为主机报告的实际值。")}</p>{renderCompatibility(machine)}</details>
    </section></div>
    </div><div hidden={section !== "guide"} className="host-category"><CodexCommandGuide key={`commands:${machine.id}`} spacious /></div>
  </section>;
}
