import {useEffect,useRef,useState} from 'react';
import {t} from '../i18n';
import {api,versionAtLeast} from '../lib/api';
import {waitForModelRefresh} from '../lib/model-refresh';
import type {Machine} from '../lib/types';

export function ProviderModelReload({machine,provider,onReload,disabled}:{machine?:Machine;provider:'antigravity'|'cursor';onReload:()=>void;disabled?:boolean}){
  const pending=useRef<AbortController|null>(null);
  const [reading,setReading]=useState(false),[message,setMessage]=useState('');
  useEffect(()=>{
    setReading(false);setMessage('');
    return ()=>{pending.current?.abort();pending.current=null;};
  },[machine?.id,provider]);
  async function read(){
    if (pending.current) return;
    if (!machine || machine.reachability!=='live' || !versionAtLeast(machine.agentVersion,'0.30.194')) {
      onReload();
      setMessage(t(!machine || machine.reachability!=='live'?'主机离线，需先在主机启动 AgentFleets 连接服务。':'请先更新主机连接服务并重新读取原生能力。'));
      return;
    }
    const controller=new AbortController();
    pending.current=controller;setReading(true);setMessage('');
    try {
      const operation=await api.refreshHostModels(machine.id,controller.signal,provider);
      await waitForModelRefresh(operation,controller.signal,true);
      if (!controller.signal.aborted) onReload();
    } catch(error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error?error.message:t('模型加载失败，请重试。'));
    } finally {
      if (pending.current===controller) {pending.current=null;setReading(false);}
    }
  }
  return <><button type="button" className="button button--quiet" disabled={disabled||reading} onClick={()=>void read()}>{t(reading?'正在加载模型…':'重新读取')}</button>{message&&<span role="status">{message}</span>}</>;
}
