import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
export type CompletionPreferences = { terms: boolean; suggestions: boolean; nlp: boolean; learning: boolean };
export type WritingPreferencesState = { defaults: CompletionPreferences; overrides: Partial<CompletionPreferences> | null; effective: CompletionPreferences };
const fallback: CompletionPreferences = { terms: true, suggestions: true, nlp: false, learning: false };

export function useCompletionPreferences(owner: string, sessionId?: string, enabled = true) {
  const key=JSON.stringify([owner,sessionId]);
  const scope=useRef(key);scope.current=key;
  const saving=useRef(false);
  // Match the existing focus freshness window and keep only recent sessions.
  const recent = useMemo(() => new Map<string, { time: number; data: WritingPreferencesState }>(), [owner]);
  const revision=useRef(0);
  const [state,setState]=useState<{key:string;data?:WritingPreferencesState;error?:boolean;busy?:boolean}>();
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    if(saving.current) return;
    const stamp=revision.current;
    try {
      let data=await api.writingPreferences(sessionId,signal);
      if(signal?.aborted || stamp!==revision.current) return;
      // Import old browser-only session choices once; new choices live with the account.
      if(sessionId && data.overrides===null) {
        const legacyKey=`agentfleet.completions:${encodeURIComponent(owner)}:${encodeURIComponent(sessionId)}`;
        let legacy: unknown;try{legacy=JSON.parse(localStorage.getItem(legacyKey)??'null');}catch{legacy=null;}
        if(legacy && typeof legacy==='object') {
          const settings:Partial<CompletionPreferences>={};
          for(const name of ['terms','suggestions','nlp'] as const) if(typeof (legacy as CompletionPreferences)[name]==='boolean') settings[name]=(legacy as CompletionPreferences)[name];
          if(Object.keys(settings).length) data=await api.saveWritingPreferences(settings,sessionId,signal);
          if(signal?.aborted || stamp!==revision.current) return;
          try{localStorage.removeItem(legacyKey);}catch{/* Ignore unavailable storage. */}
        }
      }
      recent.delete(key);
      recent.set(key, { time: Date.now(), data });
      if (recent.size > 6) recent.delete(recent.keys().next().value!);
      setState({key,data});
    } catch { if(!signal?.aborted && stamp===revision.current) setState(previous=>({key,...(previous?.key===key && previous.data ? {data:previous.data}:{}),error:true})); }
  },[key,owner,sessionId,recent]);
  useEffect(() => {
    let controller: AbortController | undefined;
    let idle: number | undefined;
    const cancelIdle = () => {
      if (idle !== undefined) window.cancelIdleCallback(idle);
      idle = undefined;
    };
    const load = () => {
      cancelIdle();
      controller?.abort();
      controller = new AbortController();
      void refresh(controller.signal);
    };
    const fresh = () => {
      const entry = recent.get(key);
      return entry && Date.now() - entry.time < 15_000 ? entry.data : undefined;
    };
    const onFocus = () => { if (!fresh()) load(); };
    const invalidate = () => {
      recent.clear();
      if (enabled) load();
    };
    if (enabled) {
      const data = fresh();
      if (data) setState({ key, data });
      else if (sessionId && window.requestIdleCallback) idle = window.requestIdleCallback(load, { timeout: 750 });
      else load();
      window.addEventListener("focus", onFocus);
    }
    window.addEventListener("writing-preferences-changed", invalidate);
    return () => {
      cancelIdle();
      controller?.abort();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("writing-preferences-changed", invalidate);
    };
  }, [enabled, key, sessionId, refresh, recent]);
  const current=state?.key===key ? state : undefined;
  async function update(settings:Partial<CompletionPreferences>|null) {
    if(!current?.data || saving.current) return false;
    saving.current=true;revision.current++;
    setState({...current,busy:true,error:false});
    let changed=false;
    try {
      const data=await api.saveWritingPreferences(settings,sessionId);
      changed=true;
      if(scope.current===key) setState({key,data});
    } catch {if(scope.current===key)setState({...current,error:true,busy:false});}
    finally {saving.current=false;if(changed || scope.current!==key)window.dispatchEvent(new Event('writing-preferences-changed'));}
    return changed;
  }
  return [current?.data?.effective ?? fallback,update,{loading:!current?.data && !current?.error,error:!!current?.error,busy:!!current?.busy,overrides:current?.data?.overrides ?? null,defaults:current?.data?.defaults,refresh:()=>refresh()}] as const;
}
