import {useEffect,useRef,useState} from 'react';
import {FolderGit2,X} from 'lucide-react';
import {api} from '../lib/api';
import {displayName} from '../lib/display-name';
import {providerName} from '../lib/provider-catalog';
import type {PendingCommit,DirectoryProject,DirectoryChanges} from '../lib/types';
import {t,systemText} from '../i18n';
import './DirectoryReminders.css';

export function DirectoryReminders({items,onDismiss,onMute,onOpen,onNew}:{items:PendingCommit[];onDismiss?:(item:PendingCommit)=>Promise<void>;onMute?:(item:PendingCommit)=>Promise<void>;onOpen:(id:string)=>void;onNew?:(item:PendingCommit,project:DirectoryProject)=>void}) {
 const [selected,setSelected]=useState<PendingCommit>();const [busy,setBusy]=useState('');const [error,setError]=useState('');const inflight=useRef(false);
 async function act(item:PendingCommit,fn?:typeof onMute){if(!fn||inflight.current)return;inflight.current=true;setBusy(item.id);setError('');try{await fn(item);}catch(e){setError(systemText((e as Error).message));}finally{inflight.current=false;setBusy('');}}
 return <section className="directory-reminders" aria-label={t('改动提醒')}>
  <header><h2><FolderGit2 size={20}/>{t('改动提醒')}</h2><p className="subtle">{t('目录中的未提交改动，不计入待处理数量。')}</p></header>
  {error&&<p role="alert">{error}</p>}
  {items.map(item=><article className="directory-reminder" key={item.id}>
   <div><h3>{displayName(item.projectAlias)}</h3><p>{displayName(item.machineName)} · {item.projects.some(p=>p.worktree)?t('工作树'):t('主目录')}</p><code>{displayName(item.path)}</code><p>{t('此目录有未提交改动。')}</p></div>
   <div className="directory-reminder__actions">
    <button type="button" className="button button--secondary" onClick={()=>setSelected(item)}>{t('查看改动')}</button>
    <button type="button" className="button button--quiet" disabled={!!busy||!item.dismissalToken||!onDismiss} title={item.dismissalToken?t('仅忽略当前改动，出现新改动后会再次提醒'):t('更新连接服务后可识别稳定的改动版本。')} onClick={()=>void act(item,onDismiss)}>{t('忽略当前改动')}</button>
    <button type="button" className="button button--quiet" disabled={!!busy||!onMute} onClick={()=>void act(item,onMute)}>{t('关闭此目录提醒')}</button>
   </div>
  </article>)}
  {!items.length&&<p className="subtle">{t('暂无改动提醒')}</p>}
  {selected&&<DirectoryChangeDialog key={selected.id} item={selected} onClose={()=>setSelected(undefined)} onOpen={id=>{setSelected(undefined);onOpen(id);}} onNew={p=>{setSelected(undefined);onNew?.(selected,p);}}/>}
 </section>;
}

function DirectoryChangeDialog({item,onClose,onOpen,onNew}:{item:PendingCommit;onClose:()=>void;onOpen:(id:string)=>void;onNew:(p:DirectoryProject)=>void}) {
 const dialog=useRef<HTMLDialogElement>(null);
 const [changes,setChanges]=useState<DirectoryChanges>();const [error,setError]=useState('');const [attempt,setAttempt]=useState(0);
 const [sessions,setSessions]=useState<{id:string;title:string;projectId:string;provider:string}[]>([]);const [sessionError,setSessionError]=useState('');const [session,setSession]=useState('');
 const creatable=item.projects.filter(p=>p.canCreate);const [projectId,setProjectId]=useState(creatable[0]?.id??'');
 useEffect(()=>{dialog.current?.showModal();},[]);
 useEffect(()=>{const controller=new AbortController();void api.directorySessions(item.id,controller.signal).then(r=>{if(!controller.signal.aborted)setSessions(r.sessions);}).catch(e=>{if(!controller.signal.aborted)setSessionError(systemText(e.message));});return()=>controller.abort();},[item.id]);
 useEffect(()=>{
  if(!item.previewSupported)return;
  const controller=new AbortController();const {signal}=controller;
  setChanges(undefined);setError('');
  const pause=()=>new Promise<void>((resolve,reject)=>{const abort=()=>{clearTimeout(timer);reject(new Error('Aborted'));};const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},1500);signal.addEventListener('abort',abort,{once:true});});
  void (async()=>{
   let operation=await api.previewDirectoryChanges(item.id,crypto.randomUUID(),signal);const deadline=Date.now()+60_000;
   while(!signal.aborted&&['accepted','running'].includes(operation.state)&&Date.now()<deadline){await pause();if(signal.aborted)return;operation=await api.readHostOperation(operation.id);}
   if(signal.aborted)return;
   if(operation.state!=='succeeded')throw new Error(operation.error?.message||t('暂时无法读取改动，请重试。'));
   const result=operation.result as DirectoryChanges|undefined;
   if(!result||!Array.isArray(result.files))throw new Error(t('暂时无法读取改动，请重试。'));
   setChanges(result);
  })().catch(e=>{if(!signal.aborted)setError(systemText(e.message));});
  return()=>controller.abort();
 },[item.id,item.previewSupported,attempt]);
 return <dialog ref={dialog} className="directory-change-dialog" aria-labelledby="directory-change-title" onCancel={onClose}>
  <header><div><h2 id="directory-change-title">{t('查看改动')}</h2><p>{displayName(item.machineName)} · {displayName(item.projectAlias)}</p><code>{displayName(item.path)}</code></div><button type="button" className="icon-button" aria-label={t('关闭')} onClick={onClose}><X size={20}/></button></header>
  <div className="directory-change-dialog__body">
   {!item.previewSupported?<p role="status">{t('请在更新中心升级此主机的连接服务，以查看改动。')}</p>:error?<div role="alert"><p>{error}</p><button type="button" className="button button--secondary" onClick={()=>setAttempt(n=>n+1)}>{t('重试')}</button></div>:!changes?<p role="status">{t('正在读取改动…')}</p>:<>
    {changes.limited&&<p>{t('改动较多，仅显示部分内容。')}</p>}
    {!changes.files.length&&<p>{t('此目录已没有未提交改动。')}</p>}
    {changes.files.map((file,i)=><details className="directory-change-file" key={`${file.path}:${i}`}><summary><code>{file.status}</code> {displayName(file.path)}</summary>{file.diff?<pre>{file.diff}</pre>:<p>{t('此文件不提供内容预览。')}</p>}{file.limited&&<p>{t('改动较多，仅显示部分内容。')}</p>}</details>)}
   </>}
  </div>
  <footer><p>{t('选择会话后自行发送任务，不会自动执行。')}</p>
   {sessionError&&<p role="alert">{sessionError}</p>}
   <div className="directory-change-choice"><label>{t('选择会话')}<select value={session} onChange={e=>setSession(e.target.value)}><option value="">{t('选择会话')}</option>{sessions.map(s=><option key={s.id} value={s.id}>{displayName(s.title)} · {providerName(s.provider)}</option>)}</select></label><button type="button" className="button button--secondary" disabled={!session} onClick={()=>onOpen(session)}>{t('打开会话')}</button></div>
   {!!creatable.length&&<div className="directory-change-choice"><label>{t('智能体')}<select value={projectId} onChange={e=>setProjectId(e.target.value)}>{creatable.map(p=><option key={p.id} value={p.id}>{providerName(p.provider)} · {displayName(p.alias)}</option>)}</select></label><button type="button" className="button button--secondary" onClick={()=>{const project=creatable.find(p=>p.id===projectId);if(project)onNew(project);}}>{t('新建会话')}</button></div>}
  </footer>
 </dialog>;
}

export function DirectoryReminderSettings({projectId}:{projectId:string}) {
 const [items,setItems]=useState<{machineId:string;path:string}[]>([]);const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 useEffect(()=>{const controller=new AbortController();setItems([]);setError('');void api.directoryReminderSettings(projectId,controller.signal).then(r=>{if(!controller.signal.aborted)setItems(r.disabled);}).catch(e=>{if(!controller.signal.aborted)setError(systemText(e.message));});return()=>controller.abort();},[projectId]);
 async function enable(id:string){if(busy)return;setBusy(true);setError('');try{await api.setDirectoryReminderEnabled(id,true);setItems(rows=>rows.filter(row=>`${row.machineId}:${row.path}`!==id));}catch(e){setError(systemText((e as Error).message));}finally{setBusy(false);}}
 return <section className="directory-reminder-settings"><h3>{t('改动提醒')}</h3><p>{t('仅影响你账号的提醒，不影响文件和其他用户。')}</p>{error&&<p role="alert">{error}</p>}{!items.length?<p>{t('未关闭此项目的目录提醒。')}</p>:items.map(item=><div key={item.path}><code>{displayName(item.path)}</code><button type="button" className="button button--secondary" disabled={busy} onClick={()=>void enable(`${item.machineId}:${item.path}`)}>{t('重新开启提醒')}</button></div>)}</section>;
}
