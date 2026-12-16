import {useEffect,useRef,useState} from 'react';
import {api} from '../lib/api';
import type {HostOperation,Machine} from '../lib/types';
import {t,systemText} from '../i18n';
export function supportsNativeAntigravityUpdate(version?:string|null){const v=/^(\d+)\.(\d+)\.(\d+)$/.exec(version??'')?.slice(1).map(Number);return !!v&&(v[0]>0||v[1]>30||v[1]===30&&v[2]>=186);}
const belongs=(o:HostOperation)=>o.type==='provider.runtime'&&o.result?.provider==='antigravity'&&o.result?.action==='update-native';
const pending=(o?:HostOperation)=>!!o&&['accepted','running','unknown'].includes(o.state);
export function NativeAntigravityUpdate({machine,operations}:{machine:Machine;operations?:HostOperation[]}){
 const [local,setLocal]=useState<HostOperation>();const [history,setHistory]=useState<HostOperation[]>([]);const [sending,setSending]=useState(false);const [error,setError]=useState('');
 const lock=useRef(false),mutation=useRef<string|undefined>(undefined);
 const rows=operations??history;
 const latest=rows.find(item=>item.id===local?.id || belongs(item));
 const operation=latest&&(!local||latest.updatedAt>=local.updatedAt)?latest:local;
 const version=machine.agentRuntimes?.antigravity?.version;
 const installed=machine.agentRuntimes?.antigravity?.installed===true;
 const supported=supportsNativeAntigravityUpdate(machine.agentVersion)&&machine.maintenanceCapabilities?.includes('provider.runtime');
 const otherPending=rows.some(o=>['provider.runtime','agent.update','versions.clean'].includes(o.type)&&pending(o)&&o.id!==operation?.id);
 const active=pending(operation);
 useEffect(()=>{if(operations)return;const c=new AbortController();void api.hostOperations(machine.id,c.signal).then(v=>{if(!c.signal.aborted)setHistory(v);}).catch(()=>{});return()=>c.abort();},[machine.id,operations]);
 useEffect(()=>{
  if(operations||!(active||otherPending)||machine.reachability!=='live')return;
  const c=new AbortController();let busy=false;
  const refresh=async()=>{if(busy||document.hidden)return;busy=true;try{const next=await api.hostOperations(machine.id,c.signal);if(!c.signal.aborted){setHistory(next);const own=next.find(o=>o.id===local?.id);if(own)setLocal(own);}}catch{/* Preserve durable operation; never repeat the upgrade automatically. */}finally{busy=false;}};
  const timer=setInterval(()=>void refresh(),5000);return()=>{c.abort();clearInterval(timer);};
 },[operation?.id,operation?.state,otherPending,machine.id,machine.reachability,!!operations]);
 async function upgrade(){
  if(lock.current||active||otherPending||!supported||machine.reachability!=='live'||!installed||!version||!/^\d+\.\d+\.\d+$/.test(version))return;
  lock.current=true;setSending(true);setError('');mutation.current??=crypto.randomUUID();
  try{const next=await api.providerRuntimeOperation(machine.id,{action:'update-native',provider:'antigravity',expectedVersion:version},mutation.current);setLocal(next);mutation.current=undefined;}
  catch(e){setError(e instanceof Error?e.message:t('操作未完成'));}
  finally{lock.current=false;setSending(false);}
 }
 const phase=operation?.result?.phase;
 const label=active?(operation?.state==='unknown'?t('操作结果待核验，请勿重复提交。'):phase==='waiting_native'?t('等待主机上的 Antigravity 退出后更新'):phase==='updating'?t('正在更新 Antigravity…'):phase==='verifying'?t('正在核验 Antigravity…'):t('等待任务结束后更新')):operation?.state==='succeeded'?(operation.result?.updated===false?t('已是原生最新版本'):t('更新完成')):'';
 return <div className="managed-host-action">
  {!supported?<span className="managed-muted">{t('请先更新连接服务')}</span>:!installed?<span className="managed-muted">{t('请先在主机安装 Antigravity')}</span>:machine.reachability!=='live'?<span className="managed-muted">{t('主机离线，连接后可升级')}</span>:<button type="button" className="button button--quiet" disabled={sending||active||otherPending||!version} onClick={()=>void upgrade()}>{sending?t('正在提交…'):t('检查并升级 Antigravity')}</button>}
  {label&&<span role="status">{label}{operation?.state==='succeeded'&&typeof operation.result?.version==='string'?` · ${operation.result.version}`:''}</span>}
  {active&&<progress aria-label={label}/>}
  {(error||operation?.error?.message)&&<small role="alert">{systemText(error||operation?.error?.message||'')}</small>}
  <small>{t('使用 Antigravity 自带的更新器，主机空闲后执行。')}</small>
 </div>;
}
