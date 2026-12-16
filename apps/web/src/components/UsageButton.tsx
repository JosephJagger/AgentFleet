import type { ProviderId } from "../lib/provider-catalog";
import { displayName } from "../lib/display-name";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BarChart3, X } from "lucide-react";
import { agentName } from "../lib/agent-provider";
import { api } from "../lib/api";
import {formatQuotaPercent} from "../lib/usage";
import type { UsageSummary } from "../lib/usage";
import { ApiError } from "../lib/types";
import { locale, t } from "../i18n";
const cacheRate=(input:number|null|undefined,cached:number|null|undefined)=>input&&cached!=null?cached/input*100:null;
export interface UsageCardState { data?: UsageSummary; failed?: boolean }
export function UsageButton({scope,id,onSession,provider="codex",compactQuota=false,includeWorktrees=false,summary}:{
  includeWorktrees?:boolean;compactQuota?:boolean;provider?:ProviderId;scope:"session"|"project"|"machine";id:string;
  onSession?:(id:string)=>void;summary?:UsageCardState;
}) {
  const quotaStatusId = useId();
  const target = JSON.stringify([scope,id,provider,includeWorktrees]);
  const hostSummaries = useRef(new Map<string, {data:UsageSummary; receivedAt:number}>());
  const [snapshot,setSnapshot]=useState<{target:string; data:UsageSummary; detailed:boolean}>();
  const [failure,setFailure]=useState<string>();
  const [openTarget,setOpenTarget]=useState<string>();
  const [radarTarget,setRadarTarget]=useState<string>();
  const open=openTarget===target, radarOpen=radarTarget===target;
  const setOpen=(next:boolean)=>setOpenTarget(next?target:undefined);
  const setRadarOpen=(next:boolean)=>setRadarTarget(next?target:undefined);
  const detailed=open||radarOpen;
  const current=snapshot?.target===target?snapshot:undefined;
  const data=detailed ? (current?.detailed ? current.data : summary?.data??current?.data) : summary?.data??current?.data;
  const failed=failure===target||(!detailed&&summary?.failed===true);
  const [refreshing,setRefreshing]=useState(false);const [refreshNotice,setRefreshNotice]=useState("");
  const dialog=useRef<HTMLDialogElement>(null);
  const [mobile,setMobile]=useState(()=>window.matchMedia?.("(max-width: 900px)").matches??false);
  const [radarPage,setRadarPage]=useState(0);
  const timeline=data?.resetRadar?.timeline??[];
  const radarPages=Math.max(1,Math.ceil(timeline.length/5));
  const currentRadarPage=Math.min(radarPage,radarPages-1);
  useEffect(()=>{setRadarPage(0);},[radarOpen,id]);
  useEffect(()=>{const body=radarDialog.current?.querySelector(".usage-body");if(body)body.scrollTop=0;},[currentRadarPage,radarOpen]);
  const radarDialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(radarOpen)radarDialog.current?.showModal?.();else radarDialog.current?.close?.();},[radarOpen]);
  const [expanded,setExpanded]=useState(false);
  useEffect(()=>{const media=window.matchMedia?.("(max-width: 900px)");if(!media)return;const update=()=>setMobile(media.matches);media.addEventListener?.("change",update);return()=>media.removeEventListener?.("change",update);},[]);
  useEffect(()=>{if(!open)setExpanded(false);},[open]);
  const usesBatch=summary!==undefined;
  useEffect(()=>{
    setOpenTarget(undefined);setRadarTarget(undefined);setRefreshNotice("");
    setSnapshot(undefined);setFailure(undefined);
  },[target]);
  useEffect(()=>{
    if (usesBatch && !detailed) return;
    const controller=new AbortController();
    let busy=false;
    let timer:number | undefined;
    const schedule=()=>{
      window.clearTimeout(timer);
      if (!document.hidden && !controller.signal.aborted) timer=window.setTimeout(update,30_000);
    };
    const update=async()=>{
      if (busy||controller.signal.aborted||document.hidden) return;
      busy=true;
      try {
        const next=await (detailed
          ? includeWorktrees ? api.usage(scope,id,controller.signal,provider,true) : api.usage(scope,id,controller.signal,provider)
          : api.usage(scope,id,controller.signal,provider,includeWorktrees,true));
        if (next?.coverage!=="observed-only"||!Array.isArray(next.accounts)||!Array.isArray(next.topSessions)) throw new Error("Invalid usage response");
        if (!controller.signal.aborted) {
          if (scope === "machine" && !detailed && !document.hidden) {
            const cache = hostSummaries.current;
            cache.delete(target);
            if (cache.size >= 8) cache.delete(cache.keys().next().value!);
            cache.set(target, { data:next, receivedAt:Date.now() });
          }
          setSnapshot({target,data:next,detailed});setFailure(undefined);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          hostSummaries.current.delete(target);
          if (error instanceof ApiError && [401,403,404,410].includes(error.status)) setSnapshot(undefined);
          setFailure(target);
        }
      } finally {busy=false;schedule();}
    };
    const recent = !detailed && scope === "machine" ? hostSummaries.current.get(target) : undefined;
    if (recent && Date.now() - recent.receivedAt < 15_000 && !document.hidden) {
      setSnapshot({target,data:recent.data,detailed:false});
      schedule();
    } else void update();
    const visibilityChanged = () => {
      window.clearTimeout(timer);
      if (document.hidden) hostSummaries.current.clear();
      else void update();
    };
    document.addEventListener("visibilitychange",visibilityChanged);
    return ()=>{controller.abort();window.clearTimeout(timer);document.removeEventListener("visibilitychange",visibilityChanged);};
  },[scope,id,provider,includeWorktrees,target,detailed,usesBatch]);
  useEffect(()=>{const element=dialog.current;if(open&&!element?.open)element?.showModal?.();else if(!open&&element?.open)element.close();},[open]);
  async function refreshHost() {
    setRefreshing(true);setRefreshNotice("");
    try { const result=await api.refreshQuota(id);setRefreshNotice(result.requested?t("已请求主机刷新，结果以更新时间为准。"):t("已复用近期刷新请求，或暂无支持额度查询的在线主机。")); }
    catch { setRefreshNotice(t("暂时无法请求刷新，请确认主机在线且没有其他维护操作。")); }
    finally { setRefreshing(false); }
  }
  const antigravity=provider==='antigravity';
  const quotaBucketLabel=(bucket:string)=>bucket==='antigravity-gemini'?'Gemini':bucket==='antigravity-3p'?'Claude / GPT':bucket==='claude'?'Claude Code':bucket;
  const groupedWindows=antigravity&&data?.accounts.length===1?data.accounts[0].windows:[];
  const grok=provider === "grok";
  const claude=provider === "claude";
  const codex=provider === "codex";
  const number=(n:number)=>new Intl.NumberFormat(locale(),{maximumFractionDigits:0}).format(n);
  const short=(n:number)=>new Intl.NumberFormat(locale(),{notation:"compact",maximumFractionDigits:1}).format(n);
  const date=(s:string)=>new Date(s).toLocaleString(locale());
  const creditBalance=(value:string)=>{const parsed=Number(value);return Number.isFinite(parsed)?new Intl.NumberFormat(locale(),{maximumFractionDigits:20}).format(parsed):value;};
  const creditText=(credits:UsageSummary["accounts"][number]["credits"])=>credits?.unlimited?t("不限"):credits?.balance!=null?t("{0} 点",creditBalance(credits.balance)):credits?.hasCredits===false?t("无可用点数"):t("未提供");
  const weekly=data?.accounts.flatMap(a=>a.windows.filter(w=>w.windowMinutes===10080 && (w.bucket===provider)).map(w=>({w,a})))??[];
  const fiveHour=data?.accounts.flatMap(a=>a.windows.filter(w=>w.windowMinutes===300&&w.bucket===provider))??[];
  const accountCredits=data?.accounts.length===1?data.accounts[0]?.credits:null;
  const showCreditBalance=Boolean(accountCredits?.unlimited || (accountCredits?.balance!=null && Number(accountCredits.balance)>0));
  const label=scope!=="machine"?t("累计 {0}",data?.recorded?short(data.recorded.totalTokens):"—"):scope==="machine"&&weekly.length===1?t("周额度剩余 {0}%",formatQuotaPercent(weekly[0].w.remainingPercent,locale())):scope==="machine"&&!!data?.accounts.some(a=>a.windows.length)?t("用量与剩余额度"):data?.recorded?t("总消耗 {0} tokens",short(data.recorded.totalTokens)):t("用量未上报");
  const showWeeklyReset=scope==="machine"&&weekly.length===1;
  const resetAt=showWeeklyReset?weekly[0].w.resetsAt:null;
  const richMachineSummary=scope==="machine"&&data?.accounts.length===1&&(weekly.length===1||fiveHour.length===1||groupedWindows.length>0||accountCredits||data.resetPrediction);
  const quotaRefreshFailed=failed||data?.accounts.some(a=>a.refreshFailed);
  const quotaStale=data?.accounts.some(a=>a.stale||Date.now()-Date.parse(a.observedAt)>(antigravity?900_000:180_000));
  const quotaNotice=quotaRefreshFailed?t("额度更新失败，显示上次数据"):quotaStale?t("额度数据已过期"):null;
  const updatedAt=data?.accounts.length?data.accounts.map(a=>a.observedAt).sort().at(-1):null;
  const signalLabel=(signal:string)=>signal==="conditional"?t("有条件额度重置"):signal==="card-conditional"?t("有条件发放重置卡"):signal==="announced"?t("已宣布将重置"):signal==="confirmed"?t("已宣布完成重置"):signal==="card-announced"?t("已宣布发放重置卡"):signal==="card-confirmed"?t("已宣布重置卡发放完成"):t("无重置信号");
  const radarEmpty=data?.resetRadar?.state==="error"?t("更新暂时延迟"):data?.resetRadar?.state==="unconfigured"?t("数据源未配置"):data?.resetRadar?.state==="pending"?t("正在检查信号"):t("暂无预测");
  const radarLabel=data?.resetPrediction?signalLabel(data.resetPrediction.signal):radarEmpty;
  const periodTokens=data?.quotaCycle?.recordedTokens;
  const weeklyCacheRate=cacheRate(data?.quotaCycle?.inputTokens,data?.quotaCycle?.cachedInputTokens);
  const rate=(value:number|null)=>value==null?t("未记录"):t("{0}%",new Intl.NumberFormat(locale(),{maximumFractionDigits:1}).format(value));
  const showCycle=codex||Boolean(data?.quotaCycle);
  const exactUsageLabel=scope!=="machine"&&!failed?[
    t("总消耗 {0} tokens",data?.recorded?number(data.recorded.totalTokens):"—"),
    ...(showCycle?[t("本周消耗 {0} tokens",periodTokens==null?"—":number(periodTokens)),t("周命中 {0}",rate(weeklyCacheRate))]:[]),
    ...(data?.quotaCycle?.boundaryIncomplete?[t("跨越重置时刻且无法精确拆分的用量未计入本轮。")]:[]),
  ].join(" · "):undefined;
  const recordedHeading=<div className="usage-summary-heading"><h3>{t("消耗")}</h3><small>tokens</small></div>;
  return <>
    {compactQuota ? <div className="buzhou-session-quota">
      {groupedWindows.length>0 ? ['antigravity-gemini','antigravity-3p'].filter(bucket=>groupedWindows.some(w=>w.bucket===bucket)).map(bucket=><button key={bucket} type="button" className="buzhou-quota-card" onClick={()=>setOpen(true)} aria-haspopup="dialog" title={t("查看用量与剩余额度")}><small>{quotaBucketLabel(bucket)}</small>{groupedWindows.filter(w=>w.bucket===bucket).map(w=><span key={w.window}><small>{t(w.windowMinutes===10080?'周额度':'5 小时额度')}</small> <strong>{formatQuotaPercent(w.remainingPercent,locale())}%</strong></span>)}{quotaNotice&&<small role="status">{quotaNotice}</small>}</button>) : (
      <button type="button" className="buzhou-quota-card" onClick={()=>setOpen(true)} aria-haspopup="dialog" title={t("查看用量与剩余额度")}>
        <span><small>{weekly.length===1?t("周额度"):t("已记录消耗")}</small><strong>{weekly.length===1?`${formatQuotaPercent(weekly[0].w.remainingPercent,locale())}%`:failed?t("用量暂不可用"):data?.recorded?short(data.recorded.totalTokens):t("用量未上报")}</strong></span>
        {weekly.length===1&&<span className="host-quota-meter" aria-hidden="true"><i style={{width:`${Math.max(0,Math.min(100,weekly[0].w.remainingPercent))}%`}}/></span>}
        {quotaNotice&&weekly.length===1&&<small role="status">{quotaNotice}</small>}
        <small>{resetAt?t("下次重置：{0}",date(new Date(resetAt*1000).toISOString())):t("重置时间未上报")}</small>
      </button>
      )}
      {codex&&<button type="button" className="buzhou-quota-card buzhou-quota-card--forecast" onClick={()=>setRadarOpen(true)} aria-haspopup="dialog">
        <span><small className="buzhou-full-label">{t("临时重置预测")}</small><small className="buzhou-focus-label">{t("重置预测")}</small><strong>{failed?t("更新暂时延迟"):radarLabel}</strong></span>
        <small title={t("公告仅供参考，额度与日期以原生最新数据为准")} aria-label={t("公告仅供参考，额度与日期以原生最新数据为准")}>{t("仅供参考")}</small>
      </button>}
    </div> : richMachineSummary ? <div className="usage-trigger usage-trigger--machine-rich">
      <button className="host-quota-summary" type="button" onClick={()=>setOpen(true)} aria-haspopup="dialog" aria-describedby={quotaStatusId} title={t("查看用量与剩余额度")}>
        <span className="host-quota-metrics">
            {groupedWindows.map(w=><span key={`${w.bucket}:${w.window}`} className={`host-quota-metric host-quota-metric--${w.windowMinutes===10080?'weekly':'five-hour'}`}><small>{quotaBucketLabel(w.bucket)} · {t(w.windowMinutes===10080?'周额度':'5 小时额度')}</small><strong>{formatQuotaPercent(w.remainingPercent,locale())}%</strong><span className="host-quota-meter" aria-hidden="true"><i style={{width:`${w.remainingPercent}%`}}/></span><em>{w.resetsAt?t('下次重置：{0}',date(new Date(w.resetsAt*1000).toISOString())):t('重置时间未上报')}</em></span>)}
            {weekly.length===1&&<span className="host-quota-metric host-quota-metric--weekly"><small>{t("周额度")}</small><strong>{formatQuotaPercent(weekly[0].w.remainingPercent,locale())}%</strong><span className="host-quota-meter" aria-hidden="true"><i style={{width:`${weekly[0].w.remainingPercent}%`}}/></span><em>{weekly[0].w.resetsAt?t("下次重置：{0}",date(new Date(weekly[0].w.resetsAt*1000).toISOString())):t("重置时间未上报")}</em></span>}
            {fiveHour.length===1&&<span className="host-quota-metric host-quota-metric--five-hour"><small>{t("5 小时额度")}</small><strong>{formatQuotaPercent(fiveHour[0].remainingPercent,locale())}%</strong><span className="host-quota-meter" aria-hidden="true"><i style={{width:`${fiveHour[0].remainingPercent}%`}}/></span><em>{fiveHour[0].resetsAt?t("下次重置：{0}",date(new Date(fiveHour[0].resetsAt*1000).toISOString())):t("重置时间未上报")}</em></span>}
            {showCreditBalance&&<span className="host-quota-metric host-quota-metric--credits"><small>{t("点数余额")}</small><strong>{accountCredits?.balance!=null&&!accountCredits.unlimited?<>{creditBalance(accountCredits.balance)} <b>{t("点")}</b></>:creditText(accountCredits)}</strong><em>{t("由原生 Codex 上报")}</em></span>}
        </span>
      </button>
      {!showCreditBalance && codex && <button type="button" className="host-quota-metric host-quota-metric--forecast" onClick={()=>setRadarOpen(true)} aria-haspopup="dialog">
        <small>{t("临时重置预测")}</small><strong>{radarLabel}</strong><em title={t("公告仅供参考，额度与日期以原生最新数据为准")} aria-label={t("公告仅供参考，额度与日期以原生最新数据为准")}>{t("仅供参考")}</em>
      </button>}
      <span id={quotaStatusId} className="host-quota-status">
        {quotaNotice&&<span role="status">{quotaNotice}</span>}
        {updatedAt&&<span className="host-quota-updated">{!quotaNotice&&<i aria-hidden="true"/>}{t("更新于 {0}",date(updatedAt))}<b aria-hidden="true">→</b></span>}
      </span>
    </div> : <button type="button" className={`button button--quiet usage-trigger${scope!=="machine"?" usage-trigger--tokens":""}`} onClick={()=>setOpen(true)} aria-haspopup="dialog" aria-label={exactUsageLabel} title={exactUsageLabel??t("查看用量与剩余额度")}>
      <BarChart3 size={14}/><span className="usage-trigger-text">{scope!=="machine"&&!failed?<span className="usage-trigger-metrics" aria-hidden="true"><span>{label}</span>{showCycle&&<span>{t("本周 {0}",periodTokens==null?"—":short(periodTokens))}{data?.quotaCycle?.boundaryIncomplete?" *":""}</span>}<small>tokens</small></span>:<span>{failed?t("用量暂不可用"):label}</span>}{scope==="machine"&&codex&&!failed&&data?.accounts.length===1&&<small>{t("点数余额 {0}",creditText(accountCredits))}</small>}{showWeeklyReset&&<small>{resetAt?t("下次重置：{0}",date(new Date(resetAt*1000).toISOString())):t("重置时间未上报")}</small>}{scope==="machine"&&data?.accounts.length&&!failed?<small>{t("更新于 {0}",updatedAt?date(updatedAt):"—")}</small>:null}{scope==="machine"&&!failed&&fiveHour.length===1&&<><span>{t("5 小时额度剩余 {0}%",formatQuotaPercent(fiveHour[0].remainingPercent,locale()))}</span><small>{fiveHour[0].resetsAt?t("下次重置：{0}",date(new Date(fiveHour[0].resetsAt*1000).toISOString())):t("重置时间未上报")}</small></>}</span>
    </button>}
    {scope==="machine"&&createPortal(<dialog ref={radarDialog} className="modal usage-dialog radar-dialog" aria-label={t("重置消息时间轴")} onClick={event=>{if(event.target===event.currentTarget){const r=event.currentTarget.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)setRadarOpen(false);}}} onCancel={()=>setRadarOpen(false)} onClose={()=>setRadarOpen(false)}>
      <header className="modal-head"><div><h2>{t("重置消息时间轴")}</h2><p>{t("最近 7 天 · 最新在上")}</p></div><button type="button" className="icon-button" aria-label={t("关闭用量")} onClick={()=>setRadarOpen(false)}><X size={18}/></button></header>
      <div className="usage-body"><p>{t("公告仅供参考，额度与日期以原生最新数据为准")}</p>
        {data?.resetRadar?.checkedAt&&<small>{t("更新于 {0}",date(data.resetRadar.checkedAt))}</small>}
        {data?.resetRadar?.state==="error"&&<p role="status">{t("更新暂时延迟")}</p>}
        {!data?.resetRadar?.timeline?.length&&<p>{t("最近 7 天暂无已分析帖子")}</p>}
        {timeline.slice(currentRadarPage*5,(currentRadarPage+1)*5).map(post=><section className="radar-timeline-item" data-signal={post.signal} key={post.id}><small>{date(post.publishedAt)} · {signalLabel(post.signal)}{Date.now()-Date.parse(post.publishedAt)>=86_400_000?` · ${t("历史消息")}`:""}</small><p>{post.summary}</p>{post.condition&&<p>{t("条件：{0}",post.condition)}</p>}<a href={post.sourceUrl} target="_blank" rel="noopener noreferrer">{t("查看原帖")}</a></section>)}
      </div>
      {timeline.length>0&&<nav className="radar-pagination" aria-label={t("消息时间轴分页")}>
        <button type="button" className="button button--quiet" disabled={currentRadarPage===0} onClick={()=>setRadarPage(currentRadarPage-1)}>{t("上一页")}</button>
        <span aria-live="polite">{t("第 {0} / {1} 页",currentRadarPage+1,radarPages)}</span>
        <button type="button" className="button button--quiet" disabled={currentRadarPage===radarPages-1} onClick={()=>setRadarPage(currentRadarPage+1)}>{t("下一页")}</button>
      </nav>}
    </dialog>,document.body)}
    {createPortal(<dialog ref={dialog} className="modal usage-dialog" aria-label={t("用量与剩余额度")} onClick={event=>{if(event.target!==event.currentTarget)return;const rect=event.currentTarget.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)setOpen(false);}} onCancel={()=>setOpen(false)} onClose={()=>setOpen(false)}>
      <header className="modal-head"><div><h2>{agentName(provider)} · {t("用量")}</h2></div><button type="button" className="icon-button" aria-label={t("关闭用量")} onClick={()=>setOpen(false)}><X size={18}/></button></header>
      <div className="usage-body">
        {failed&&<p role="status">{t("用量读取失败，已有数据可能过期。")}</p>}
        {mobile&&scope!=="machine"&&<section className="usage-mobile-summary">
          {!expanded&&recordedHeading}
          {!expanded&&<><dl className="usage-totals"><div><dt>{t("累计")}</dt><dd>{data?.recorded?number(data.recorded.totalTokens):"—"}</dd></div>{showCycle&&<div><dt>{t("本周")}</dt><dd>{periodTokens==null?"—":number(periodTokens)}</dd></div>}{showCycle&&<div><dt>{t("缓存命中")}</dt><dd>{rate(weeklyCacheRate)}</dd></div>}</dl>{data&&<p className="usage-coverage">{t("已获取 {0} / {1} 个会话",data.observedSessions,data.totalSessions)}</p>}{!data?.recorded&&<p className="usage-note">{t("尚无用量数据。升级 Agent 后，新产生的原生用量通知会开始记录；未获取不代表零消耗。")}</p>}</>}
          <button type="button" className="button button--quiet" aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>{expanded?t("收起明细"):t("查看明细")}</button>
        </section>}
        {(!mobile||scope==="machine"||expanded)&&<>
        <section><h3>{t("账号额度")}</h3>
          {scope==="machine"&&(codex||antigravity)&&<button type="button" className="button button--quiet" disabled={refreshing} onClick={()=>void refreshHost()}>{t("刷新额度")}</button>}
          {refreshNotice&&<p role="status">{refreshNotice}</p>}
          {!data?.accounts.length&&<p>{t(claude ? "Claude Code 未返回订阅额度；请确认宿主机已登录，且原生版本支持额度查询。" : grok ? "Grok 未返回账号额度；请确认主机已登录 Grok，并使用支持额度查询的版本。" : provider === "cursor" ? "Cursor 未返回账号额度；请确认主机已用 Cursor 账号登录（未使用自定义密钥或接口地址）。" : codex ? "账号额度未上报；需要支持额度查询的 Codex 认证。" : "当前主机尚未上报 {0} 账号额度。",agentName(provider))}</p>}
          {data?.accounts.map((account,i)=><div className="usage-account" key={i}>
            <p>{account.sourceMachine} · {t("更新于 {0}",date(account.observedAt))}{(account.stale||Date.now()-Date.parse(account.observedAt)>(antigravity?900_000:180_000))&&<strong> · {t("数据已过期")}</strong>}</p>
            {account.refreshFailed&&<p role="status">{t("额度更新失败，显示上次数据")}</p>}
            {claude&&<p>{account.subscriptionType ? `${account.subscriptionType.toUpperCase()} · ` : ""}{t("由宿主机 Claude Code 原生查询")}</p>}
            {grok&&<p>{t("由宿主机 Grok 原生查询，后台定期刷新。")}</p>}
            {provider==="cursor"&&<p>{account.subscriptionType?`${account.subscriptionType} · `:""}{t("由宿主机 Cursor 账号接口查询，后台定期刷新。")}</p>}
            {codex&&<div className="usage-credit"><strong>{t("点数余额")}</strong><span>{creditText(account.credits)}</span></div>}
            {!account.windows.length&&<p>{t("当前认证未返回额度窗口。")}</p>}
            {account.windows.map(w=><div className="usage-window" key={`${w.bucket}:${w.window}`}><div><strong>{w.windowMinutes===10080?t("周额度"):w.windowMinutes===300?t("5 小时额度"):t("{0} 分钟额度",w.windowMinutes)} · {quotaBucketLabel(w.bucket)}</strong><span>{t("已用 {0}% · 剩余 {1}%",formatQuotaPercent(w.usedPercent,locale()),formatQuotaPercent(w.remainingPercent,locale()))}</span></div><progress max={100} value={w.usedPercent} aria-label={t("额度已用比例")}/><small>{w.resetsAt?t("重置于 {0}",date(new Date(w.resetsAt*1000).toISOString())):t("重置时间未上报")}</small></div>)}
            {!account.identityKnown&&<small>{t("账号身份未上报，此处仅展示来源主机快照，不与其他主机相加。")}</small>}
          </div>)}
          {scope==="machine"&&codex&&<div className="usage-reset-forecast" aria-live="polite">
            <strong>{t("临时重置预测")}</strong><p>{radarLabel}</p>
            <button type="button" className="button button--quiet" onClick={()=>setRadarOpen(true)}>{t("查看消息时间轴")}</button>
            {data?.accounts.length===1&&data.accounts[0].resetCardsAvailable!=null&&<small>{t("可用重置卡 {0} 张",data.accounts[0].resetCardsAvailable)}</small>}
            <small>{t("重置卡发放暂无可靠预测；到账数量来自原生 Codex。")}</small>
          </div>}
        </section>
        <section>{recordedHeading}
          {data?.recorded?<><dl className="usage-totals"><div><dt>{t("累计")}</dt><dd>{number(data.recorded.totalTokens)}</dd></div>{(codex||data?.quotaCycle)&&<div><dt>{t("本周")}</dt><dd>{data.quotaCycle?.recordedTokens == null ? "—" : number(data.quotaCycle.recordedTokens)}</dd></div>}{(codex||data?.quotaCycle)&&<div><dt>{t("缓存命中")}</dt><dd>{rate(weeklyCacheRate)}</dd></div>}<div><dt>{t("输入用量")}</dt><dd>{number(data.recorded.inputTokens)}</dd></div><div><dt>{t("输出用量")}</dt><dd>{number(data.recorded.outputTokens)}</dd></div><div><dt>{t("缓存输入")}</dt><dd>{number(data.recorded.cachedInputTokens)}</dd></div><div><dt>{t("推理输出")}</dt><dd>{number(data.recorded.reasoningOutputTokens)}</dd></div></dl>
          <p className="usage-coverage">{t("已获取 {0} / {1} 个会话",data.observedSessions,data.totalSessions)}</p></>:<p>{t("尚无用量数据。升级 Agent 后，新产生的原生用量通知会开始记录；未获取不代表零消耗。")}</p>}
          {data?.last&&<details><summary>{t("最近请求与原生累计")}</summary><p>{t("最近请求：{0} tokens",number(data.last.totalTokens))}</p><p>{t("原生累计：{0} tokens",number(data.nativeTotal?.totalTokens??0))}</p><p>{t("原生累计可能包含接入前或分支继承的历史，不计入项目已记录总量。")}</p></details>}
        </section>
        {scope==="machine"&&!!data?.topProjects?.length&&<section><div className="usage-summary-heading"><h3>{t("项目累计")}</h3><small>TOP 10 · tokens</small></div><ol className="usage-ranking">{data.topProjects.map(p=><li key={p.id}>{displayName(p.title)}<strong>{number(p.totalTokens)}</strong></li>)}</ol></section>}
        {scope==="machine"&&codex&&<section><div className="usage-summary-heading"><h3>{t("项目本周")}</h3><small>TOP 10 · tokens</small></div>{data?.topWeeklyProjects?.length?<ol className="usage-ranking">{data.topWeeklyProjects.map(p=><li key={p.id}>{displayName(p.title)}<strong>{number(p.totalTokens)} · {t("周命中 {0}",rate(cacheRate(p.inputTokens,p.cachedInputTokens)))}</strong></li>)}</ol>:<p>{data?.quotaCycle?t("本轮暂无已记录消耗。"):t("重置时间未知，暂不计算本周排名。")}</p>}</section>}
        {scope!=="session"&&!!data?.topSessions.length&&<section><div className="usage-summary-heading"><h3>{t("会话累计")}</h3><small>TOP 10 · tokens</small></div><ol className="usage-ranking">{data.topSessions.map(s=><li key={s.id}>{onSession?<button type="button" onClick={()=>{setOpen(false);onSession(s.id);}}>{displayName(s.title)}</button>:<a href={`/sessions/${encodeURIComponent(s.id)}`}>{displayName(s.title)}</a>}<strong>{number(s.totalTokens)}</strong></li>)}</ol></section>}
        {scope!=="session"&&codex&&<section><div className="usage-summary-heading"><h3>{t("会话本周")}</h3><small>TOP 10 · tokens</small></div>{data?.topWeeklySessions?.length?<ol className="usage-ranking">{data.topWeeklySessions.map(s=><li key={s.id}>{onSession?<button type="button" onClick={()=>{setOpen(false);onSession(s.id);}}>{displayName(s.title)}</button>:<a href={`/sessions/${encodeURIComponent(s.id)}`}>{displayName(s.title)}</a>}<strong>{number(s.totalTokens)} · {t("周命中 {0}",rate(cacheRate(s.inputTokens,s.cachedInputTokens)))}</strong></li>)}</ol>:<p>{data?.quotaCycle?t("本轮暂无已记录消耗。"):t("重置时间未知，暂不计算本周排名。")}</p>}</section>}
        </>}
        {data?.quotaCycle?.boundaryIncomplete&&<p className="usage-data-note" role="status">{t("跨越重置时刻且无法精确拆分的用量未计入本轮。")}</p>}
        {!!data?.discontinuities&&<p className="usage-data-note" role="status">{t("检测到计数不连续，缺失区间未估算。")}</p>}
        <details className="usage-basis"><summary>{t("统计说明")}</summary>
          <p>{t("账号额度由同账号的多个设备和会话共享，不能按 token 比例归属到某个项目。")}</p>
          {data?.quotaCycle?<p>{t("当前周额度周期：{0} 至 {1}",date(data.quotaCycle.startsAt),date(data.quotaCycle.resetsAt))}</p>:codex&&<p>{t("尚未获取有效的下次周额度重置时间，暂不计算本轮用量。")}</p>}
          <p>{t(claude ? "仅统计当前 Claude Code 项目或会话已上报的 token，不代表账号额度；未同步的历史消耗未估算。" : grok ? "Grok 用量取自原生持久记录；接入前的历史不回填，缓存和推理已包含在总量中。" : "本轮按下次周额度重置时间倒推 7 天计算，仅包含已记录用量，不等于账号官方额度消耗。缓存和推理明细不能再次加到总量。")}</p>
          <p>{t("缓存输入 ÷ 输入 token")}</p>
          {data?.recorded&&<p>{t("开始记录：{0}",data.firstObservedAt?date(data.firstObservedAt):"—")}<br/>{t("最近上报：{0}",data.lastObservedAt?date(data.lastObservedAt):"—")}</p>}
        </details>
      </div>
      {mobile&&<footer className="usage-dialog-footer"><button type="button" className="button button--quiet" onClick={()=>setOpen(false)}>{t("关闭用量")}</button></footer>}
    </dialog>,document.body)}
  </>;
}
