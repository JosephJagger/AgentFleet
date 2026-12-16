import { t } from "../i18n";
import type { Machine } from "../lib/types";

/** Only host-reported progress. Preparation and validation have no byte count. */
export function HostRuntimeProgress({machine}: {machine:Pick<Machine,"reachability"|"codexProfile">}) {
  const profile=machine.codexProfile ?? {};
  const phase=String(profile.runtimeUpdateState ?? ""), target=String(profile.runtimeUpdateTarget ?? "");
  if (!/^\d+\.\d+\.\d+$/.test(target)) return null;
  const download=/^downloading_(runtime|tools):(100|[0-9]{1,2})$/.exec(phase);
  const labels:Record<string,string>={
    validating_tools:`${t("正在本机验证新运行时")} · Code Mode`,
    preparing:t("后台准备新运行时，可继续工作"), validating_runtime:t("正在本机验证新运行时"),
    activating:t("正在切换已验证的运行时"), waiting_for_idle:t("等待任务或通话结束"),
    awaiting_confirmation:t("已验证，等待你确认更新"), failed:t("本机更新未完成，原运行时保留"),
    rolled_back:t("本机更新失败，已保留回退版本"),
  };
  if (!download && !labels[phase]) return null;
  const online=machine.reachability === "live";
  const moving=online && (download || ["preparing","validating_runtime","validating_tools","activating"].includes(phase));
  return <div className="host-runtime-progress" role="status">
    <strong>Codex {target}</strong>
    <p>{download ? `${t("正在下载与校验")} ${download[1] === "tools" ? "Code Mode" : "Codex"} · ${download[2]}%` : labels[phase]}</p>
    {moving && <progress aria-label={`${download?.[1] === "tools" || phase === "validating_tools" ? "Code Mode" : "Codex"} ${target}`} max={100} {...(download ? {value:Number(download[2])} : {})} style={{width:"100%",height:10,accentColor:"var(--cobalt)"}}/>}
    {!online && <small>{t("离线，显示最后上报状态")}</small>}
    {["failed","rolled_back"].includes(phase) && typeof profile.runtimeUpdateError === "string" && profile.runtimeUpdateError && <p className="catalog-error">{profile.runtimeUpdateError}</p>}
  </div>;
}
