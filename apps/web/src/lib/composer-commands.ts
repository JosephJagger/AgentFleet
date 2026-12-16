import {t} from '../i18n';
import type {ClaudeSettings} from './claude-preferences';
import type {ClaudeModel} from './types';
import type {GrokSettings,GrokModel,GrokConfigOption} from './grok-preferences';
import type {AntigravityOption,AntigravitySettings} from './antigravity-settings';
import {cursorOptionLabel,cursorValueLabel} from './cursor-labels';

export interface CommandChoice {value:string;label:string;aliases?:string[];selected?:boolean;confirmation?:string}
export interface ComposerCommand {
  name:string;description:string;hint?:string;choices?:CommandChoice[];unavailable?:string;
  apply?:(value:string)=>Promise<void>;
  execute?:(args:string)=>void;
}
export function parseComposerCommand(prompt:string){
  const match=/^\s*\/([\w:-]*)(?:[ \t]+([^\r\n]*))?$/.exec(prompt);
  return match?{name:match[1].toLowerCase(),args:match[2]?.trim()??'',values:match[2]!==undefined}:undefined;
}
export const commandMatches=(choice:CommandChoice,text:string)=>[choice.value,choice.label,...choice.aliases??[]].some(v=>v.toLowerCase().includes(text.toLowerCase()));
export const exactCommandChoice=(choices:CommandChoice[],text:string)=>{
  const exact=choices.filter(c=>[c.value,...c.aliases??[]].some(v=>v.toLowerCase()===text.toLowerCase()));
  return exact.length===1?exact[0]:undefined;
};
const inherit=(selected:boolean):CommandChoice=>({value:'host',label:t('沿用原生'),selected});
const modes=(current:string):CommandChoice[]=>[{value:'default',label:t('普通执行'),selected:current==='default',aliases:['off']},{value:'plan',label:t('计划模式'),selected:current==='plan',aliases:['on']}];
const permissions=(values:string[],current:string):CommandChoice[]=>values.map(value=>({value,label:t(value==='always'?'始终允许':value==='auto'?'自动审核':value==='acceptEdits'?'自动接受编辑':value==='dontAsk'?'仅已允许工具':'逐项确认'),selected:value===current,...(value!=='default'?{confirmation:t('此设置会改变后续任务的工具审批方式；当前任务保持不变。')}: {})}));
const blocked=(ready:boolean,supported=true)=>!ready?t('会话配置尚未读取，请重试。'):!supported?t('当前主机尚未提供此配置能力'):undefined;
export function claudeComposerCommands(p:{settings:ClaudeSettings;models:ClaudeModel[];permissionModes:string[];ready:boolean;supported:boolean;save:(s:ClaudeSettings)=>Promise<void>}):ComposerCommand[]{
 const {settings,models,save}=p,model=models.find(m=>m.model===settings.model),unavailable=!p.supported?t("Claude Code 原生控制需要 Agent 0.30.57 或更新版本"):blocked(p.ready);
 return [
  {name:'model',description:t('模型'),unavailable,choices:[{...inherit(settings.model==='host'),value:'host'},...models.map(m=>({value:m.model,label:m.displayName,selected:m.model===settings.model,aliases:['sonnet','opus','haiku'].filter(a=>m.model.startsWith(`claude-${a}-`))}))],apply:value=>save({...settings,model:value,effort:undefined,permissionMode:settings.permissionMode==='auto'?'default':settings.permissionMode})},
  {name:'effort',description:t('思考强度'),unavailable,choices:[inherit(!settings.effort),...(model?.efforts??(settings.model==='host'?models[0]?.efforts:[])??[]).map(value=>({value,label:value,selected:settings.effort===value}))],apply:value=>save({...settings,effort:value==='host'?undefined:value})},
  {name:'plan',description:t('计划模式'),unavailable,choices:modes(settings.mode??'default'),apply:value=>save({...settings,mode:value as ClaudeSettings['mode']})},
  {name:'permissions',description:t('会话权限'),unavailable:unavailable||(!p.permissionModes.length?t('权限选择需要宿主机 Agent 更新及原生 Claude 支持。'):undefined),choices:permissions(['default',...p.permissionModes.filter(v=>v!=='default'&&(v!=='auto'||(model??models[0])?.supportsAutoMode===true))],settings.permissionMode??'default'),apply:value=>save({...settings,permissionMode:value as ClaudeSettings['permissionMode']})},
 ];
}
export function grokComposerCommands(p:{settings:GrokSettings;models:GrokModel[];options:GrokConfigOption[];ready:boolean;save:(s:GrokSettings)=>Promise<void>}):ComposerCommand[]{
 const {settings,models,options,save}=p,modelOption=options.find(o=>o.id==='model'),model=models.find(m=>m.id===(settings.model||modelOption?.current)),unavailable=blocked(p.ready);
 return [
  {name:'model',description:t('模型'),unavailable,choices:[inherit(!settings.model),...(modelOption?.values??[]).map(value=>({value,label:models.find(m=>m.id===value)?.name??value,selected:value===settings.model}))],apply:value=>{const id=value==='host'?undefined:value,efforts=models.find(m=>m.id===id)?.efforts;return save({...settings,model:id,contextWindow:undefined,...(efforts&&settings.effort&&!efforts.includes(settings.effort)?{effort:undefined}:{})});}},
  {name:'effort',description:t('思考强度'),unavailable,choices:[inherit(!settings.effort),...(model?.efforts??options.find(o=>o.id==='reasoning_effort')?.values??[]).map(value=>({value,label:value,selected:value===settings.effort}))],apply:value=>save({...settings,effort:value==='host'?undefined:value})},
  {name:'plan',description:t('计划模式'),unavailable,choices:modes(settings.mode??'default'),apply:value=>save({...settings,mode:value as GrokSettings['mode']})},
  {name:'permissions',description:t('会话权限'),unavailable,choices:permissions(['default','always','auto'],settings.permissionMode??'default'),apply:value=>save({...settings,permissionMode:value as GrokSettings['permissionMode']})},
 ];
}
export function antigravityComposerCommands(p:{settings:AntigravitySettings;options:AntigravityOption[];ready:boolean;supported:boolean;save:(s:AntigravitySettings)=>Promise<void>}):ComposerCommand[]{
 const {settings,options,save}=p;
 const unavailable=!p.supported?t('请先更新主机连接服务。'):blocked(p.ready);
 const currentModel=settings.options?.model??options.find(o=>o.id==='model')?.current;
 const isThinkingId=(id:string)=>/^(?:thought_level|thinking_level|reasoning_effort|effort)$/.test(id);
 const confirmedEffort=currentModel===options.find(o=>o.id==='model')?.current&&options.some(o=>isThinkingId(o.id)||o.category==='thought_level');
 const orchestrator=!confirmedEffort&&(/^gemini-pro-orchestrator(?:-|$)/i.test(currentModel??'')||currentModel==='agent');
 return options.flatMap(option=>{
  const name=option.id==='model'?'model':option.id==='mode'?'plan':isThinkingId(option.id)?'effort':undefined;
  if(!name||(name==='effort'&&orchestrator))return [];
  const values=option.id==='mode'?option.values.filter(v=>v.value!=='auto'):option.values;
  if(option.id==='mode'&&!values.length)return [];
  const activeValue=option.id==='mode'&&settings.options?.mode==='auto'?undefined:settings.options?.[option.id];
  return [{
   name,
   description:cursorOptionLabel(option),
   unavailable,
   choices:[inherit(!activeValue),...values.map(v=>({value:v.value,label:cursorValueLabel(option,v.value),selected:v.value===activeValue}))],
   apply:(value:string)=>{
    const next:Record<string,string>={...settings.options};
    if(option.id==='model'){
     for(const key of Object.keys(next)){
      if(key==='mode')continue;
      delete next[key];
     }
    }
    if(value==='host'){
     if(!(option.id==='mode'&&next.mode==='auto'))delete next[option.id];
    }else next[option.id]=value;
    if(orchestrator||(option.id==='model'&&(/^gemini-pro-orchestrator(?:-|$)/i.test(value)||value==='agent'))){
     for(const key of Object.keys(next)){
      if(isThinkingId(key)||options.some(o=>o.id===key&&o.category==='thought_level'))delete next[key];
     }
    }
    return save({...settings,options:next});
   },
  }];
 });
}
