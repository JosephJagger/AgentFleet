import { Settings2, ChevronRight, Lightbulb, Target, X } from "lucide-react";
import { t } from "../i18n";
import type { RuntimeSettings } from "../lib/codex-settings";
import type { RuntimeSummary } from "./CodexSettingsPanel";

export function RuntimeSettingsShortcut({sessionId,summary,observed,running,activeTurnId,modeOverride,goal,onClearMode,onClearGoal,onOpen}:{sessionId:string;summary?:RuntimeSummary;observed?:RuntimeSettings|null;running:boolean;activeTurnId?:string|null;modeOverride?:"plan";goal?:string;onClearMode?:()=>void;onClearGoal?:()=>void;onOpen:()=>void}) {
  const current=summary?.sessionId===sessionId?summary:undefined;
  const native=observed?.accepted && (!observed.observed || Date.parse(observed.accepted.acceptedAt)>Date.parse(observed.observed.observedAt))?observed.accepted:observed?.observed;
  const model=current?.settings?.model??native?.model;
  const effort=current?.settings?current.settings.effort:native?.effort;
  // Keep the provider's display name (for example priority → Fast), and never
  // infer the running tier from the next turn's saved settings.
  const tier=current?.settings?current.settings.serviceTier:native&&"serviceTier" in native?native.serviceTier:undefined;
  function tierText(modelId:string|undefined,value:string|null|undefined) {
    if(value===undefined)return "";
    const label=value===null?t("默认服务档位"):current?.serviceTierLabels?.find(item=>item.model===modelId&&item.id===value)?.name
      ?? ({priority:"Fast",fast:"Fast",flex:"Flex"} as Record<string,string>)[value] ?? value;
    return ` · ${label}`;
  }
  const source=current?.changed?t("本次"):current?.source==="session"?t("会话覆盖"):t("继承");
  const detail=current?.source==="workspace"?t("统一默认"):current?.source==="machine"?t("主机默认"):current?.source==="project"?t("项目默认"):current?.source==="session"?t("会话覆盖"):t("Codex 自身配置");
  const text=current?.loaded?`${source} · ${model??t("模型未上报")} · ${effort??t("继承强度")}${tierText(model,tier)}`:current?.failed?t("模型配置暂不可用"):t("读取模型配置…");
  const title=`${detail} · ${t("点击配置下次发送的模型与推理强度")} · ${t("首次发送即采用所选配置；正在执行的任务及其补充指令不会切换模型。")}${!current?.settings&&native?` · ${t("模型信息来自最近一次主机记录")}`:""}`;
  // Only a receipt bound to this exact native turn can describe the running task.
  const receipt=activeTurnId && observed?.accepted?.nativeTurnId===activeTurnId?observed.accepted:undefined;
  const active=activeTurnId && observed?.active?.nativeTurnId===activeTurnId?observed.active:undefined;
  const accepted=receipt ? { ...receipt, ...active } : active?.model ? { ...active, model: active.model, mode: undefined } : undefined;
  // Missing mode in an accepted receipt is uncertainty, not evidence that the
  // saved settings differ. Keep the second line for a known Plan/default change.
  const same=Boolean(current?.loaded && accepted && model===accepted.model && effort===accepted.effort && tier===accepted.serviceTier
    && (current.settings?.mode ? current.settings.mode===accepted.mode : accepted.mode!=="plan"));
  const activeText=active?.source==="native_voice" ? `${t("语音任务")} · ${active.model??t("模型未上报")} · ${active.effort??t("强度未确认")}${tierText(active.model,active.serviceTier)} · ${t("沿用原生会话模式")}` : accepted?`${accepted.model} · ${accepted.effort??t("强度未确认")}${tierText(accepted.model,accepted.serviceTier)} · ${accepted.mode==="plan"?t("计划模式"):accepted.mode==="default"?t("普通执行"):t("模式未确认")}`:t("未确认");
  return <div className="runtime-settings-bar" data-running={running || undefined}><button type="button" className="runtime-settings-shortcut" aria-label={t("快速配置模型与推理强度")} aria-haspopup="dialog" title={title} onClick={onOpen}><Settings2 size={13}/><span className="runtime-settings-lines">{running?<><span className="runtime-settings-line" title={t("当前任务显示主机已接受的配置，不代表供应商最终模型确认。")}><small>{t("当前任务")}</small><span>{activeText}</span></span>{!same&&<span className="runtime-settings-line"><small>{t("后续任务")}</small><span>{text}</span></span>}</>:<span className="runtime-settings-line"><small>{t("发送使用")}</small><span>{text}</span></span>}</span><ChevronRight size={13}/></button>{goal&&<span className="runtime-mode-chip" title={goal}><Target size={12}/><span>{t("目标：{0}",goal)}</span><button type="button" aria-label={t("关闭目标")} title={t("关闭目标")} onClick={onClearGoal}><X size={12}/></button></span>}{modeOverride === "plan" && <span className="runtime-mode-chip"><Lightbulb size={12}/><span>{t("本次发送 · 计划模式")}</span><button type="button" aria-label={t("关闭计划模式")} title={t("关闭计划模式")} onClick={onClearMode}><X size={12}/></button></span>}</div>;
}
