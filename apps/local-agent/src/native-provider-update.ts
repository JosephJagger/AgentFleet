import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {detectAcp,type AcpExecutable} from './acp-providers.js';
import {AcpConnection} from './acp-connection.js';
import {AgentError} from './errors.js';
import {delay,isRecord} from './util.js';
import type {StateStore} from './store.js';
const exec=promisify(execFile);
const stable=(v:string)=>/^\d+\.\d+\.\d+$/.test(v);
async function update(executable:AcpExecutable,signal:AbortSignal){
  // Only the detected official executable and its native updater; no shell or user arguments.
  try{await exec(executable.executable,[...executable.prefix,'update'],{cwd:homedir(),timeout:600000,signal,killSignal:'SIGKILL',maxBuffer:128*1024,windowsHide:true});}
  catch{throw new AgentError('PROVIDER_UPDATE_FAILED','Antigravity 原生更新未完成，请检查实际版本后重试');}
}
async function version(executable:AcpExecutable,signal:AbortSignal){
  const {stdout}=await exec(executable.executable,[...executable.prefix,'--version'],{timeout:10000,signal,maxBuffer:8192,windowsHide:true}).catch(()=>{throw new AgentError('PROVIDER_VERSION_UNVERIFIED','无法确认 Antigravity 的实际版本');});
  const v=stdout.trim();if(!stable(v))throw new AgentError('PROVIDER_VERSION_UNVERIFIED','无法确认 Antigravity 的实际版本');return v;
}
async function probe(executable:AcpExecutable,signal:AbortSignal){
  const cwd=await mkdtemp(join(tmpdir(),'agentfleet-agy-update-'));
  const c=new AcpConnection({executable:executable.executable,args:[...executable.prefix,'acp'],cwd,env:{...process.env,AGY_CLI_DISABLE_AUTO_UPDATE:'true'},notification:()=>{},request:async()=>{throw new AgentError('ACP_PROBE_REQUEST','更新核验不执行任务');},exit:()=>{}});
  const abort=()=>c.close();signal.addEventListener('abort',abort,{once:true});
  try{signal.throwIfAborted();c.start();const v=await c.call('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'agentfleets-validation',version:'1.0.0'}},15000);if(!isRecord(v)||v.protocolVersion!==1||!isRecord(v.agentCapabilities))throw new AgentError('ACP_INCOMPATIBLE','Antigravity 已更新，但原生协议核验未通过');signal.throwIfAborted();}
  catch{throw new AgentError('ACP_INCOMPATIBLE','Antigravity 原生协议核验未完成，请检查实际版本');}
  finally{signal.removeEventListener('abort',abort);await c.closeAndWait();await rm(cwd,{recursive:true,force:true});}
}
const defaults={detect:()=>detectAcp('antigravity'),update,version,probe,sleep:delay};
/** Explicit, bounded host operation. Browsing, reconnecting and replay never invoke the updater. */
export async function updateNativeAntigravity(options:{store:Pick<StateStore,'tryBeginUpdate'|'finishUpdateAdmission'>;operationId:string;expectedVersion:string;signal:AbortSignal;expiresAt:string;progress:(r:Record<string,unknown>)=>Promise<void>;activate:(work:()=>Promise<Record<string,unknown>>)=>Promise<Record<string,unknown>>},overrides:Partial<typeof defaults>={}){
  const deps={...defaults,...overrides};
  const ttl=Date.parse(options.expiresAt)-Date.now();
  if(!Number.isFinite(ttl)||ttl<=0||ttl>3600000)throw new AgentError('PROVIDER_UPDATE_EXPIRED','升级请求已过期，请重新提交');
  const signal=AbortSignal.any([options.signal,AbortSignal.timeout(Math.ceil(ttl))]);
  const report=(phase:string,extra:Record<string,unknown>={})=>options.progress({provider:'antigravity',action:'update-native',phase,...extra});
  await report('waiting_idle');
  let invoked=false;
  for(;;){
    signal.throwIfAborted();
    if(!await options.store.tryBeginUpdate(options.operationId)){await deps.sleep(5000,signal);continue;}
    try{
      const exe=await deps.detect();signal.throwIfAborted();
      if(!exe)throw new AgentError('PROVIDER_NOT_INSTALLED','请先在主机安装 Antigravity');
      if(exe.version!==options.expectedVersion)throw new AgentError('PROVIDER_VERSION_CHANGED','实际版本已变化，请刷新后重试');
      return await options.activate(async()=>{
        signal.throwIfAborted();
        // Recheck the same binary after existing ACP writers have released it.
        if(await deps.version(exe,signal)!==options.expectedVersion)throw new AgentError('PROVIDER_VERSION_CHANGED','实际版本已变化，请刷新后重试');
        await report('updating');invoked=true;await deps.update(exe,signal);signal.throwIfAborted();
        await report('verifying');const actual=await deps.version(exe,signal);await deps.probe(exe,signal);
        return {provider:'antigravity',action:'update-native',phase:'succeeded',previousVersion:options.expectedVersion,version:actual,updated:actual!==options.expectedVersion,protocolVerified:true};
      });
    }catch(error){
      if(invoked||!(error instanceof AgentError)||!['PROVIDER_NATIVE_BUSY','PROVIDER_TURN_ACTIVE'].includes(error.code))throw error;
      await report(error.code==='PROVIDER_NATIVE_BUSY'?'waiting_native':'waiting_idle');
    }finally{await options.store.finishUpdateAdmission(options.operationId);}
    await deps.sleep(30000,signal);
  }
}
