import {useEffect,useRef,useState} from "react";
import {api} from "./api";
import {watchPreferenceRefresh} from "./preference-refresh";
import type {AntigravityCommand,AntigravityModel,AntigravitySettings,AntigravityOption} from './antigravity-settings';
export interface AntigravityPreferences {settings:AntigravitySettings|null;revision:number;options:AntigravityOption[];models:AntigravityModel[];commands?:AntigravityCommand[];observedAt:string|null;supported:boolean;nativePresetsSupported?:boolean;sandboxAvailable?:boolean;turboSupported?:boolean;terminalSandboxSupported?:boolean;unsandboxedAutoApprovalSupported?:boolean;projectEditAutoApprovalSupported?:boolean;shopifyQueryAutoApprovalSupported?:boolean;}
const empty:AntigravityPreferences={settings:null,revision:0,options:[],models:[],commands:[],observedAt:null,supported:false};
export function useAntigravityPreferences(sessionId:string|undefined,sessionSeq?:number,provider:'antigravity'|'devin'='antigravity',hostModelsReady:boolean|string=false){
  const [state,setState]=useState<{id:string|undefined;data:AntigravityPreferences;ready:boolean;error:string}>({id:undefined,data:empty,ready:false,error:""});
  const [retry,setRetry]=useState(0);
  const active=useRef(sessionId);active.current=sessionId;
  const revision=useRef(0);const readyRef=useRef(false);const chain=useRef(Promise.resolve());const generation=useRef(0);
  const sequence=useRef(sessionSeq);sequence.current=sessionSeq;
  useEffect(()=>{
    if(!sessionId)return;
    const controller=new AbortController();
    revision.current=0;readyRef.current=false;chain.current=Promise.resolve();
    const epoch=++generation.current;
    let pending=false,failed=false,lastSequence:number|undefined;
    const fetch=()=>{
      if(pending)return;
      pending=true;lastSequence=sequence.current;
      (provider==='devin'?api.devinPreferences:api.antigravityPreferences)(sessionId,controller.signal).then(data=>{
        if(controller.signal.aborted||generation.current!==epoch||active.current!==sessionId||data.revision<revision.current)return;
        revision.current=data.revision;readyRef.current=true;
        setState({id:sessionId,data,ready:true,error:""});
      }).catch(()=>{
        failed=true;
        if(!controller.signal.aborted&&active.current===sessionId&&!readyRef.current)
          setState({id:sessionId,data:empty,ready:false,error:"会话配置读取失败，请重试。"});
      }).finally(()=>{pending=false;});
    };
    // Token/event traffic must neither abort the initial read nor postpone it forever.
    const stop=watchPreferenceRefresh(()=>{
      if(!failed&&(!readyRef.current||sequence.current!==lastSequence))fetch();
    },true);
    return()=>{controller.abort();stop();};
  },[sessionId,retry,provider,hostModelsReady]);
  const current=state.id===sessionId?state:undefined;
  async function save(settings:AntigravitySettings){
    if(!sessionId)throw new Error("会话配置尚未读取，请重试。");
    const epoch=generation.current;
    const run=chain.current.then(async()=>{
      if(generation.current!==epoch||active.current!==sessionId||!readyRef.current)throw new Error("会话配置尚未读取，请重试。");
      const result=await (provider==='devin'?api.saveDevinPreferences:api.saveAntigravityPreferences)(sessionId,{settings,revision:revision.current});
      if(generation.current!==epoch||active.current!==sessionId)return result;
      revision.current=result.revision;readyRef.current=true;
      setState({id:sessionId,data:result,ready:true,error:""});
      return result;
    });
    chain.current=run.then(()=>undefined,()=>undefined);
    await run;
  }
  return {settings:current?.data.settings??{},options:current?.data.options??[],models:current?.data.models??[],commands:current?.data.commands??[],supported:current?.data.supported===true,nativePresetsSupported:current?.data.nativePresetsSupported,sandboxAvailable:current?.data.sandboxAvailable,turboSupported:current?.data.turboSupported,terminalSandboxSupported:current?.data.terminalSandboxSupported,unsandboxedAutoApprovalSupported:current?.data.unsandboxedAutoApprovalSupported,projectEditAutoApprovalSupported:current?.data.projectEditAutoApprovalSupported,shopifyQueryAutoApprovalSupported:current?.data.shopifyQueryAutoApprovalSupported,observedAt:current?.data.observedAt??null,ready:current?.ready===true,error:current?.error??"",save,reload:()=>setRetry(n=>n+1)};
}
