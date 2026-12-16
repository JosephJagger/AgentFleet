import { useState } from "react";
import { Copy, RotateCcw } from "lucide-react";
import type { Machine } from "../lib/types";
import { t } from "../i18n";

export function recoveryPlatform(os: string): "windows" | "macos" | "linux" {
  return /win32|windows/i.test(os) ? "windows" : /darwin|macos|mac os/i.test(os) ? "macos" : "linux";
}

export function repairCommand(machine: Pick<Machine, "os">, origin: string): string {
  const base = new URL(origin).origin;
  const platform = recoveryPlatform(machine.os);
  if (platform === "windows") {
    const url = base.replaceAll("'", "''");
    return `& { $ErrorActionPreference='Stop'; $i=Join-Path $env:TEMP ('agentfleet-repair-'+[guid]::NewGuid().ToString('N')+'.ps1'); try { Invoke-WebRequest '${url}/install.ps1' -OutFile $i -TimeoutSec 60; & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $i -Mode Repair -Url '${url}'; if ($LASTEXITCODE -ne 0) { throw 'AgentFleets repair failed. See the error above.' } } finally { Remove-Item -LiteralPath $i -ErrorAction SilentlyContinue } }`;
  }
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return `( f=$(mktemp) || exit 1; trap 'rm -f "$f"' EXIT; curl -fsSL --retry 2 --connect-timeout 15 --max-time 120 ${quote(`${base}/${platform === "macos" ? "install-macos" : "install"}`)} -o "$f" && sh "$f" --repair --url ${quote(base)} )`;
}

// Start the registered service without stopping a running worker or staging an update.
export function reconnectCommand(machine: Pick<Machine, "os">): string {
  switch (recoveryPlatform(machine.os)) {
    case "macos":
      return '( d="gui/$(id -u)"; t="$d/cn.agentfleets.agent"; launchctl print "$t" >/dev/null 2>&1 || launchctl bootstrap "$d" "$HOME/Library/LaunchAgents/cn.agentfleets.agent.plist" || exit 1; launchctl kickstart "$t" )';
    case "windows":
      return "Start-ScheduledTask -TaskName 'AgentFleet-Background' -ErrorAction Stop";
    case "linux":
      return 'if [ "$(id -u)" = 0 ]; then systemctl start agentfleet.service; else systemctl --user start agentfleet.service; fi';
  }
}

export function HostRecovery({ machine }: { machine: Machine }) {
  const [copied, setCopied] = useState<"start" | "repair">();
  const [error, setError] = useState("");
  const platform = recoveryPlatform(machine.os);
  const command = repairCommand(machine, location.origin);
  const start = reconnectCommand(machine);
  async function copy(kind: "start" | "repair") {
    setCopied(undefined);
    try { await navigator.clipboard.writeText(kind === "start" ? start : command); setCopied(kind); setError(""); }
    catch { setError(t("复制失败，请手动选中命令复制")); }
  }
  return <section className="settings-block host-recovery" aria-label={t("恢复主机连接")}>
    <div className="host-recovery__heading"><RotateCcw size={23} /><div><h2>{t("恢复主机连接")}</h2></div></div>
    <p>{t("关闭面板不影响主机连接。主机开机、联网并登录安装时的系统账号后，应自动恢复连接；持续无法连接时再使用下方修复命令。")}</p>
    <ol><li>{t("先确认主机已开机并联网，登录安装 AgentFleets 时使用的系统账号。")}</li><li>{platform === "windows" ? t("在该主机打开 PowerShell，粘贴下方命令并执行。") : t("在该主机打开终端，粘贴下方命令并执行。")}</li><li>{t("执行完成后，面板收到主机连接会自动更新状态。")}</li></ol>
    <div className="host-recovery__command"><span>{t("启动现有服务，不会重装或中断正在运行的任务。")}</span><pre tabIndex={0}><code>{start}</code></pre></div>
    <div className="host-recovery__footer"><button type="button" className="button button--primary" onClick={() => void copy("start")}><Copy size={16} />{t("复制重连命令")}</button>
      {copied === "start" && <span role="status">{t("已复制，到主机执行")}</span>}
    </div>
    <details className="repair-command"><summary>{t("本机修复安装命令")}</summary>
    <p className="subtle">{t("命令会下载连接服务并重新注册、启动后台服务，保留配对、项目和会话数据。若主机仍有任务运行，请先等待任务结束。")}</p>
    <div className="host-recovery__command"><span>{platform === "windows" ? "Windows · PowerShell" : platform === "macos" ? "macOS · Terminal" : "Linux · Terminal"}</span><pre tabIndex={0} aria-label={t("连接修复命令")}><code>{command}</code></pre></div>
    <div className="host-recovery__footer"><button type="button" className="button button--primary" onClick={() => void copy("repair")}><Copy size={16} />{copied === "repair" ? t("已复制，到主机执行") : t("复制修复命令")}</button><span>{t("主机离线时，网页无法代替你在主机执行命令。")}</span></div>
    {copied === "repair" && <p role="status">{t("命令已复制，尚未执行修复。请到对应主机粘贴运行。")}</p>}
    </details>
    {error && <p className="catalog-error" role="alert">{error}</p>}
  </section>;
}
