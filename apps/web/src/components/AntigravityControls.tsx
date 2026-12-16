import {ProviderModelReload} from './ProviderModelReload';
import type {Machine} from '../lib/types';
import {useEffect,useRef,useState} from 'react';
import {Settings2} from 'lucide-react';
import {t} from '../i18n';
import type {useAntigravityPreferences} from '../lib/antigravity-preferences';
import {cursorOptionLabel,cursorValueLabel} from '../lib/cursor-labels';
import {antigravityDraftOptionsForModel,type AntigravityOption,type AntigravitySettings} from '../lib/antigravity-settings';
type SessionPreferences=ReturnType<typeof useAntigravityPreferences>;
type OptionalPreference = 'commands' | 'nativePresetsSupported' | 'sandboxAvailable' | 'turboSupported' | 'terminalSandboxSupported' | 'unsandboxedAutoApprovalSupported' | 'projectEditAutoApprovalSupported' | 'shopifyQueryAutoApprovalSupported';
type Preferences = Omit<SessionPreferences, OptionalPreference> & Partial<Pick<SessionPreferences, OptionalPreference>>;
const isThinkingId=(id:string)=>/^(?:thought_level|thinking_level|reasoning_effort|effort)$/.test(id);
const isThinkingOption=(option:AntigravityOption)=>option.category==='thought_level'||isThinkingId(option.id);
function fixedThinking(provider:string,settings:AntigravitySettings,options:AntigravityOption[]){
 const model=settings.options?.model??options.find(o=>o.id==='model')?.current;
 const nativeModel=options.find(o=>o.id==='model')?.current;
 const confirmedEffort=model===nativeModel&&options.some(isThinkingOption);
 return provider==='Antigravity' && !confirmedEffort && (/^gemini-pro-orchestrator(?:-|$)/i.test(model??'') || model==='agent');
}
export function AntigravityShortcut({prefs,onOpen,provider="Antigravity"}:{prefs:Preferences;onOpen:()=>void;provider?:string}){
 const fixed=fixedThinking(provider,prefs.settings,prefs.options);
 const options=antigravityDraftOptionsForModel(prefs.options,prefs.models,prefs.settings.options?.model);
 const selected=options.filter(o=>o.category==='model'||o.id==='model'||(!fixed && isThinkingOption(o)));
 const parts=selected.map(o=>{const value=prefs.settings.options?.[o.id]??o.current;return value?cursorValueLabel(o,value):'';}).filter(Boolean);
 const policy=prefs.settings.toolPermission;
 const autoBlocked=Boolean(policy)||prefs.settings.terminalSandbox==='off';
 const mode=provider==='Antigravity'&&prefs.options.find(o=>o.id==='mode');
 if(mode){
   const rawMode=prefs.settings.options?.mode;
   const saved=autoBlocked&&rawMode==='auto'?'default':rawMode;
   const label=saved
     ?cursorValueLabel(mode,saved)
     :autoBlocked&&mode.current==='auto'
       ?'Default'
       :t('沿用原生');
   parts.push(`${cursorOptionLabel(mode)} · ${label}`);
 }
 if(provider==='Antigravity'&&prefs.settings.terminalSandbox==='off'){
   parts.push(policy==='always-proceed'?'Turbo':policy==='request-review'?'Request Review':t('关闭终端沙盒'));
   if(prefs.settings.autoApproveUnsandboxed)parts.push(t('5 秒自动审批'));
 }
 if(provider==='Antigravity'&&policy==='proceed-in-sandbox')parts.push(t('执行权限')+' · Default');
 const summary=parts.join(' · ');
 return <div className="runtime-settings-bar"><button type="button" className="runtime-settings-shortcut" aria-label={t('会话配置')} onClick={onOpen}><Settings2 size={13}/><span>{t('发送使用')} · {provider} · {prefs.error?t(prefs.error):prefs.ready?summary||t('沿用原生'):t('正在读取会话配置…')}</span></button></div>;
}
export function AntigravityControls({prefs,machine,disabled,onEditingChange,newAntigravitySession=false,provider="Antigravity"}:{prefs:Preferences;machine?:Machine;disabled:boolean;newAntigravitySession?:boolean;onEditingChange?:(editing:boolean)=>void;provider?:string}){
 const [edits,setEdits]=useState<AntigravitySettings|null>(null),[saving,setSaving]=useState(false),[message,setMessage]=useState('');
 const draft=edits??prefs.settings;
 const sandboxOff=provider==='Antigravity'&&draft.terminalSandbox==='off';
 const turbo=sandboxOff&&draft.toolPermission==='always-proceed';
 const policy=draft.toolPermission;
 const autoBlocked=sandboxOff||Boolean(policy);
 const autoAvailable=prefs.options.some(o=>o.id==='mode'&&o.values.some(v=>v.value==='auto'));
 const auto=!autoBlocked&&draft.options?.mode==='auto';
 const selectedPreset=turbo?'turbo':policy??(auto?'auto':'');
 const options=antigravityDraftOptionsForModel(prefs.options,prefs.models,draft.options?.model);
 const generation=useRef(0);
 const fixed=fixedThinking(provider,draft,prefs.options);
 // Old panels could save an effort from the previous model alongside Orchestrator.
 const staleKeys=fixed?Object.keys(draft.options??{}).filter(id=>isThinkingId(id)||prefs.options.some(o=>o.id===id&&isThinkingOption(o))):[];
 const needsSave=edits!==null||staleKeys.length>0;
 useEffect(()=>{onEditingChange?.(needsSave||saving);},[needsSave,saving,onEditingChange]);
 useEffect(()=>()=>onEditingChange?.(false),[onEditingChange]);
 const locked=disabled||saving||!prefs.ready||!prefs.supported;
 function selectModel(value:string){
   generation.current++;
   const next:Record<string,string>={};
   if(draft.options?.mode)next.mode=draft.options.mode;
   if(value)next.model=value;
   setEdits({...draft,options:next});setMessage('');
 }
 async function save(){const gen=generation.current;setSaving(true);setMessage('');try{const options={...draft.options};for(const id of staleKeys)delete options[id];await prefs.save(staleKeys.length?{...draft,options}:draft);if(gen===generation.current){setEdits(null);setMessage(t('已保存，下一轮任务生效。'));}}catch(e){setMessage(e instanceof Error?e.message:String(e));}finally{setSaving(false);}}
 return <details className="codex-settings-panel session-config-section" open><summary>{provider} · {t('会话配置')}</summary>
   {provider!=='Antigravity'&&<p>{t('权限沿用主机上的原生设置；需要确认时在面板处理。')}</p>}
   {!prefs.ready&&<p role="status">{t(prefs.error||'正在读取会话配置…')}</p>}
   {prefs.ready&&!prefs.supported&&<p>{t('请先更新主机连接服务。')}</p>}
   {prefs.ready&&!prefs.options.length&&<p>{t(newAntigravitySession?'主机尚未返回模型列表，请更新连接服务后重新读取。':'接管并同步会话后读取原生模型选项。')}</p>}
   <div className="claude-settings-fields codex-settings-fields">{options.filter(o=>!fixed || !isThinkingOption(o)).map(o=>{
      const values=provider==='Antigravity'&&o.id==='mode'?o.values.filter(v=>v.value!=='auto'):o.values;
      if(provider==='Antigravity'&&o.id==='mode'&&values.length===0)return null;
      const value=provider==='Antigravity'&&o.id==='mode'&&draft.options?.mode==='auto'?'':draft.options?.[o.id]??'';
      const currentHint=o.current
        ?provider==='Antigravity'&&o.id==='mode'&&o.current==='auto'
          ?autoBlocked?'Default':''
          :cursorValueLabel(o,o.current)
        :'';
      const showStale=Boolean(draft.options?.[o.id]&&!o.values.some(v=>v.value===draft.options?.[o.id]))
        &&!(provider==='Antigravity'&&o.id==='mode'&&draft.options?.mode==='auto');
      return <label key={o.id}>{cursorOptionLabel(o)}<select aria-label={cursorOptionLabel(o)} disabled={locked} value={value} onChange={e=>{
      if(provider==='Antigravity'&&o.id==='model'){
        selectModel(e.target.value);
        return;
      }
      generation.current++;const next={...draft.options};
      if(o.category==='model'||o.id==='model'){
        for(const key of Object.keys(next)){
          delete next[key];
        }
      }
      if(e.target.value)next[o.id]=e.target.value;else delete next[o.id];
      setEdits({...draft,options:next});setMessage('');
   }}><option value="">{t('沿用原生')}{currentHint?` · ${currentHint}`:''}</option>
    {showStale&&<option value={draft.options![o.id]}>{draft.options![o.id]} · {t('需重新选择')}</option>}
    {values.map(v=><option key={v.value} value={v.value}>{v.name}</option>)}</select></label>;})}</div>
   {provider==='Antigravity'&&(prefs.terminalSandboxSupported||autoAvailable||prefs.settings.terminalSandbox==='off'||policy)&&
     <div className="claude-settings-fields codex-settings-fields">
       <label>{t('执行权限')}<select value={selectedPreset} disabled={locked} onChange={e=>{
         generation.current++;
         const next={...draft};
         delete next.toolPermission;
         delete next.terminalSandbox;
         delete next.autoApproveUnsandboxed;
         if(next.options?.mode==='auto'){
           next.options={...next.options};delete next.options.mode;
         }
         switch(e.target.value){
           case 'turbo': next.toolPermission='always-proceed';next.terminalSandbox='off';break;
           case 'request-review': next.toolPermission='request-review';next.terminalSandbox='off';break;
           case 'proceed-in-sandbox': next.toolPermission='proceed-in-sandbox';break;
           case 'auto': next.options={...next.options,mode:'auto'};break;
         }
         setEdits(next);setMessage('');
       }}>
         <option value="">{t('沿用原生')}</option>
         <option value="request-review" disabled={!prefs.nativePresetsSupported}>Request Review</option>
         <option value="proceed-in-sandbox" disabled={!prefs.nativePresetsSupported||!prefs.sandboxAvailable}>Default</option>
         <option value="auto" disabled={!autoAvailable}>Auto</option>
         <option value="turbo" disabled={!prefs.turboSupported}>Turbo</option>
       </select></label>
       <label>{t('终端沙盒')}<select value={sandboxOff?'off':auto||policy==='proceed-in-sandbox'?'on':''} disabled={locked||Boolean(policy)} onChange={e=>{
         generation.current++;
         const next={...draft};
         if(e.target.value==='off')next.terminalSandbox='off';
         else {
           delete next.terminalSandbox;
           delete next.autoApproveUnsandboxed;
         }
         setEdits(next);setMessage('');
       }}>
         <option value="">{t('沿用原生')}</option>
         {(auto||policy==='proceed-in-sandbox')&&<option value="on" disabled>{t('已开启')}</option>}
         <option value="off" disabled={!prefs.terminalSandboxSupported}>{t('关闭终端沙盒')}</option>
       </select></label>
     </div>}
   {sandboxOff && !policy && <p>{t('关闭后使用 Default 模式。主机强制启用沙盒时无法关闭。')}</p>}
   {policy==='request-review'&&<p>{t('命令在沙盒外执行，默认逐条请求批准。')}</p>}
   {policy==='proceed-in-sandbox'&&<p>{t('沙盒内的命令默认直接执行，沙盒外的命令需要批准。')}</p>}
   {turbo && <p>{t('Turbo 关闭终端沙盒，由 Antigravity 默认直接执行工具请求。')}</p>}
   {sandboxOff && !policy && (prefs.unsandboxedAutoApprovalSupported || draft.autoApproveUnsandboxed) &&
     <>
       <label>
         <input type="checkbox" checked={draft.autoApproveUnsandboxed===true}
           disabled={locked || (!prefs.unsandboxedAutoApprovalSupported && !draft.autoApproveUnsandboxed)}
           onChange={event=>{
             generation.current++;
             const next={...draft};
             if(event.target.checked)next.autoApproveUnsandboxed=true;
             else delete next.autoApproveUnsandboxed;
             setEdits(next);setMessage('');
           }}/>
         {' '}{t('5 秒自动审批')}
       </label>
       <p>{prefs.projectEditAutoApprovalSupported ? t('终端命令和项目内文件编辑可在 5 秒后自动允许一次。你可以在倒计时内拒绝。') : t('开启后，终端命令在宿主机执行。收到可一次性允许的请求后，面板等待 5 秒再放行，你可以在此期间拒绝。')}</p>
       {prefs.shopifyQueryAutoApprovalSupported && <p>{t('Shopify Admin GraphQL 查询也会进入倒计时。写入操作需要手动确认。')}</p>}
     </>}
   {sandboxOff && !policy && prefs.ready && !prefs.unsandboxedAutoApprovalSupported &&
     <p>{t('关闭沙盒后的自动审批需要 Agent 0.30.215 或更新版本')}</p>}
   {auto&&<p>{t("Antigravity Auto 模式下，工具审批等待 5 秒后自动允许一次")}</p>}
   <div className="claude-settings-footer">{provider==="Antigravity"?<ProviderModelReload machine={machine} provider="antigravity" onReload={prefs.reload} disabled={saving}/>:(<button type="button" className="button button--quiet" disabled={saving} onClick={prefs.reload}>{t('重新读取')}</button>)}<button type="button" className="button button--quiet" disabled={saving||!edits} onClick={()=>{setEdits(null);setMessage('');}}>{t('取消修改')}</button><button type="button" className="button button--primary" disabled={locked||!needsSave} onClick={()=>void save()}>{t(saving?'保存中…':'保存')}</button></div>
   {message&&<p role="status">{message}</p>}
 </details>;
}
