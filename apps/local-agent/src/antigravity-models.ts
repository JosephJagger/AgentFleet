import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {AcpConnection} from './acp-connection.js';
import type {AcpExecutable} from './acp-providers.js';
import {parseAntigravityInit} from './antigravity-acp-adapter.js';
import {parseAntigravityOptions,type AntigravityChoice,type AntigravityModel} from './antigravity-settings.js';
import {AGENT_VERSION} from './constants.js';
import {isRecord} from './util.js';

type Model = {value:string;name:string};
const exec = promisify(execFile);

// The CLI prints one tab-separated row per variant. ACP exposes a model
// family when multiple efforts exist, and keeps a single variant's full ID.
export function antigravityModels(stdout:string):AntigravityModel[] {
  const rows = new Map<string,Model>();
  const families = new Map<string,Map<string,AntigravityChoice>>();
  const familyOf = (row:Model) => {
    const match = /^(.*) \((low|medium|high|xhigh|max)\)$/i.exec(row.name);
    if (!match) return;
    const suffix = '-' + match[2]!.toLowerCase();
    if (row.value.endsWith(suffix)) return {value:row.value.slice(0,-suffix.length),name:match[1]!, effort:{value:match[2]!.toLowerCase(),name:match[2]!}};
  };
  for (const line of stdout.split(/\r?\n/)) {
    const parts=line.trim().split('\t');
    const [value,name]=parts;
    if (parts.length!==2 || !value || !name || !/^[\w.-]{1,256}$/.test(value) || name.length>256 || /[\x00-\x1f\x7f]/.test(name)) continue;
    const row={value,name};
    rows.set(value,row);
    const family=familyOf(row);
    if (family) {
      const variants=families.get(family.value)??new Map<string,AntigravityChoice>();
      variants.set(family.effort.value,family.effort);
      families.set(family.value,variants);
    }
  }
  const result=new Map<string,AntigravityModel>();
  for (const row of rows.values()) {
    const family=familyOf(row);
    const variants=family && families.get(family.value);
    const model=family && variants && variants.size>1
      ? {value:family.value,name:family.name,configOptions:[{id:'thought_level',category:'thought_level',name:'Thinking Level',values:[...variants.values()]}]}
      : row;
    result.set(model.value,model);
  }
  return [...result.values()].slice(0,128);
}

export async function readAntigravityModels(executable:AcpExecutable,owned:Set<number>) {
  const task=exec(executable.executable,[...executable.prefix,'models'],{cwd:homedir(),timeout:8000,killSignal:'SIGKILL',maxBuffer:64*1024,windowsHide:true,encoding:'utf8'});
  const pid=task.child.pid;
  if(pid){owned.add(pid);task.child.once('close',()=>owned.delete(pid));}
  return antigravityModels((await task).stdout);
}

/** Read native defaults in an empty temporary workspace. No prompt or tool permission is sent. */
export async function readAntigravityDraftOptions(executable:AcpExecutable,owned:Set<number>) {
  const cwd=await mkdtemp(join(tmpdir(),'agentfleet-agy-options-'));
  let pid:number|undefined;
  const connection=new AcpConnection({
    executable:executable.executable,args:[...executable.prefix,'acp'],cwd,
    notification:()=>{},request:async()=>{throw new Error('No tool requests are allowed during option discovery');},
    exit:()=>{},processExited:()=>{if(pid)owned.delete(pid);},
  });
  try {
    connection.start();
    pid=connection.pid;
    if(pid)owned.add(pid);
    const init=await connection.call('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'agentfleets',version:AGENT_VERSION}},8000);
    if(!isRecord(init)||init.protocolVersion!==1||!parseAntigravityInit(init,executable.version).supportsClose)return [];
    const result=await connection.call('session/new',{cwd,mcpServers:[]},8000);
    if(!isRecord(result)||typeof result.sessionId!=='string')return [];
    await connection.call('session/close',{sessionId:result.sessionId},3000);
    return parseAntigravityOptions(result.configOptions).filter(o=>['model','thought_level','mode'].includes(o.id));
  } finally {
    await connection.closeAndWait(3000).catch(()=>undefined);
    await rm(cwd,{recursive:true,force:true});
  }
}
