import {NativeAntigravityUpdate} from './NativeAntigravityUpdate';
import { ManagedHostAction, managedVersion } from './ManagedHostAction';
import type { ManagedChannel } from '../lib/managed-provider';
import './ManagedUpgradeCenter.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStorageOperation } from './useStorageOperation';
import { useVisiblePoll } from './useVisiblePoll';
import { Package, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { PROVIDER_NAMES, type ProviderId } from '../lib/provider-catalog';
import type { ProviderRuntimeRequest, ProviderRuntimeState } from '../lib/provider-runtime-policy';
import { providerUpdateOffer } from '../lib/provider-updates';
import type { HostOperation, Machine } from '../lib/types';
import { locale, t, systemText } from '../i18n';
import { HostDisclosure } from './HostDisclosure';
import './HostProviderVersions.css';
type VersionRow={version?:string|null;hostVersion?:string|null;source?:string;compatibility?:string;sdkVersion?:string;installed?:boolean};
type Report={checkedAt:string;providers:Partial<Record<ProviderId,VersionRow>> & {claude?:VersionRow & ProviderRuntimeState}};
const order:ProviderId[]=['codex','claude','qwen','kimi','codebuddy','grok','antigravity','devin'];
function reportOf(o?:HostOperation):Report|undefined {const r=o?.result;return r&&typeof r.checkedAt==='string'&&r.providers&&typeof r.providers==='object'?r as Report:undefined;}
const isRuntimeOperation = (item: HostOperation) => item.type === 'provider.runtime';
export function HostProviderVersions({machine, operations, active = true}:{machine:Machine; operations?:HostOperation[]; active?:boolean}) {
  const { operation, setOperation, report, error, setError } = useStorageOperation(machine.id, active, operations, isRuntimeOperation, reportOf);
  const [sending,setSending]=useState(false);const submitting=useRef(false);
  const [open,setOpen]=useState(false);
  const [channels,setChannels]=useState<ManagedChannel[]>([]);
  const refreshChannels = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await api.managedReleases(signal);
      if (!signal.aborted) setChannels(result.channels);
    } catch { /* Keep the previous targets until the next successful read. */ }
  }, []);
  useVisiblePoll(active && open, 15_000, refreshChannels);
  const [mode,setMode]=useState<ProviderRuntimeState['mode']>('host');
  const supported=machine.maintenanceCapabilities?.includes('provider.runtime');
  const pending=sending||Boolean(operation&&['accepted','running','unknown'].includes(operation.state));
  const live=machine.discovery?.providerRuntimePolicy;
  const checked=report?.providers.claude;
  const policy=live&&(!checked||live.revision>=checked.revision)?live:checked;
  useEffect(()=>{setMode(policy?.mode??'host');},[policy?.mode,policy?.revision]);
  const operate=async(request:ProviderRuntimeRequest)=>{
    if(submitting.current||pending||!supported||machine.reachability!=='live')return;
    submitting.current=true;setSending(true);setError('');
    try{const next=await api.providerRuntimeOperation(machine.id,request,crypto.randomUUID());setOperation(next);}
    catch(e){setError((e as Error).message);}finally{submitting.current=false;setSending(false);}
  };
  const rescan=async()=>{
    if(submitting.current||pending||machine.reachability!=='live'||!machine.maintenanceCapabilities?.includes('catalog.refresh'))return;
    submitting.current=true;setSending(true);setError('');
    try{setOperation(await api.hostOperation(machine.id,'catalog.refresh',crypto.randomUUID()));}
    catch(e){setError((e as Error).message);}finally{submitting.current=false;setSending(false);}
  };
  return <HostDisclosure onOpenChange={setOpen} title={t('智能体版本管理')} description={t('查看实际版本、兼容状态与更新方式')} icon={<Package size={20}/>} className="provider-versions">
    <p className="subtle">{t('查看主机实际版本，按需更新独立托管程序。')}</p>
    <div className="provider-versions__list">{order.map(id=>{
      const reported=report?.providers[id];const native=id==='codex'?{version:machine.codexVersion,installed:true}:machine.agentRuntimes?.[id];
      const row=id==='codex'?native:machine.reachability==='live'&&native?native:reported??native;const source=id==='grok'&&machine.discovery?.managedGrokVersion?'managed':id==='codex'?String(machine.codexProfile?.source??''):id==='claude'?policy?.mode==='host'||!policy?'host':'managed':'host';
      // Codex's active version is refreshed by heartbeats; inventory reports are historical snapshots.
      const version=id==='codex'?machine.codexVersion||reported?.version:(id==='claude'||id==='grok')?managedVersion(machine,id)??row?.version:row?.version;
      const compatibility=id==='codex'?machine.compatibility:reported?.compatibility;
      const managedTarget=channels.find(c=>c.provider===id)?.target;
      const managedAction=(id==='claude'||id==='grok')&&Boolean(machine.discovery?.managedProviderSupport||managedTarget||machine.discovery?.managedUpdates?.[id]);
      const offer=!managedAction?providerUpdateOffer(id,machine,policy,id==='codex'?machine.codexVersion:version):undefined;
      const canAct=supported&&!pending&&machine.reachability==='live';
      return <div className="provider-versions__row" key={id}><div><strong>{PROVIDER_NAMES[id]}</strong><span className={version?undefined:"provider-versions__empty"}>{version|| (row?.installed===false?t('未安装'):t('尚未上报'))}</span></div><div><span>{source==='managed'?t('独立托管'):source==='host'?t('宿主机安装'):t('尚未上报')}</span><small>{compatibility==='compatible'?t('已通过兼容验证'):compatibility==='protocol_checked'?t('协议检查通过'):t('待验证')}</small></div>
        {id==='antigravity'&&<div className="provider-versions__offer"><NativeAntigravityUpdate key={machine.id} machine={machine} operations={operations}/><span>{t('在主机运行 {0} 完成 Google 登录，再点击“重新扫描”。','agy acp --login')}</span><a href="https://antigravity.google/docs/cli/quickstart/" target="_blank" rel="noreferrer">{t('安装 Antigravity CLI')}</a><button type="button" className="button button--quiet" disabled={pending||machine.reachability!=='live'||!machine.maintenanceCapabilities?.includes('catalog.refresh')} onClick={()=>void rescan()}>{t('重新扫描')}</button></div>}
        {managedAction&&(id==='claude'||id==='grok')&&<ManagedHostAction machine={machine} provider={id} target={managedTarget}/>}
        {offer&&<div className="provider-versions__offer" role="status">
          {offer.kind==='codex-confirm'?<><span>{t('{0} 已通过验证，确认后才会更新',offer.latest)}</span><button className="button button--primary" type="button" disabled={!canAct} onClick={()=>void operate({action:'confirm',provider:'codex',version:offer.latest})}>{t('确认更新到 {0}',offer.latest)}</button></>
          :offer.kind==='claude-update'?<><span>{t('官方稳定版 {0} 可用',offer.latest)}</span><button className="button button--primary" type="button" disabled={!canAct||!policy} onClick={()=>{if(policy)void operate({action:'update',provider:'claude',expectedRevision:policy.revision});}}>{t('更新到 {0}',offer.latest)}</button></>
          :<span>{t('有新版本 {0}，请用原安装方式更新',offer.latest)}</span>}
        </div>}
      </div>;
    })}</div>
    <div className="provider-versions__actions"><button className="button button--secondary" disabled={!supported||pending||machine.reachability!=='live'} onClick={()=>void operate({action:'check'})}><RefreshCw size={15}/>{pending?t('正在检查或应用…'):t('检查智能体版本')}</button>{report&&<small>{t('上次检查：{0}',new Date(report.checkedAt).toLocaleString(locale()))}</small>}</div>
    {!supported?<p role="status">{t('更新连接服务后可管理智能体版本。')}</p>:!machine.discovery?.managedProviderSupport?<details className="provider-versions__settings"><summary>{t('Claude Code 托管设置')}</summary><form className="provider-versions__policy" onSubmit={e=>{e.preventDefault();if(policy)void operate({action:'configure',provider:'claude',mode,expectedRevision:policy.revision});}}>
      {policy?.mode==='host'&&<p className="subtle">{t('请先更新连接服务以检查安装与授权')}</p>}
      <label>{t('Claude Code 更新方式')}<select aria-label={t('Claude Code 更新方式')} value={mode} onChange={e=>setMode(e.target.value as ProviderRuntimeState['mode'])} disabled={pending}><option value="host">{t('沿用宿主机安装')}</option><option value="pinned">{t('托管 · 固定版本')}</option><option value="auto">{t('托管 · 自动更新稳定版')}</option></select></label>
      <p className="subtle">{t('托管会下载独立版本，不覆盖系统安装；先核验 SDK 与协议，任务和通话结束后才切换。失败保留原版本，回退后暂停自动更新。')}</p>
      {policy?.stableVersion&&<small>{t('官方稳定版：{0} · SDK：{1}',policy.stableVersion,checked?.sdkVersion??'—')}</small>}
      <div className="provider-versions__actions"><button className="button button--primary" type="submit" disabled={!policy||pending||machine.reachability!=='live'||mode!=='host'&&policy.mode==='host'}>{t('应用更新方式')}</button><button className="button button--quiet" type="button" disabled={!policy?.previous||pending||machine.reachability!=='live'} onClick={()=>policy&&void operate({action:'rollback',provider:'claude',expectedRevision:policy.revision})}>{t('回退并固定版本')}</button></div>
      {policy?.step==='downloading'&&<p role="status">{policy.progress?t('正在下载官方 Claude Code {0}：{1} / {2} MB（{3}%），期间可继续使用，不影响任务。',policy.stableVersion??'',(policy.progress.received/1048576).toFixed(0),(policy.progress.total/1048576).toFixed(0),Math.floor(100*policy.progress.received/policy.progress.total)):t('正在下载官方 Claude Code，期间可继续使用，不影响任务。')}</p>}
      {policy?.step==='verifying'&&<p role="status">{t('下载完成，正在校验文件并做兼容检查…')}</p>}
      {policy?.phase==='waiting_idle'&&<p role="status">{t('已验证目标，等待任务或通话结束后再应用。')}</p>}
      {policy?.error&&<p role="status">{systemText(policy.error)}</p>}
      <p className="subtle">{t('Claude 与 Grok 可手动启用平台托管目标；其他智能体继续使用原安装方式。Claude 已启用的自动更新策略仍然有效。')}</p>
    </form></details>:null}
    {error&&<p role="alert">{systemText(error)}</p>}
    {operation?.state==='unknown'&&<p role="status">{t('操作结果待核验，请勿重复提交。')}</p>}
  </HostDisclosure>;
}
