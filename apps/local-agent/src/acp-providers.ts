import {isSea} from 'node:sea';
import {access,readdir,readFile,realpath} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {delimiter,join,isAbsolute,resolve,relative} from 'node:path';
import {homedir} from 'node:os';
import type {AcpProviderId} from './provider-catalog.js';
import {platformProcessStartToken} from './store.js';
import {AgentError} from './errors.js';
const exec=promisify(execFile);
// Read-only detection is also used by the host version inventory, outside the ACP
// runtime. Track exact child lifetimes; never exempt a process merely by its flags.
const detectionProcesses=new Map<AcpProviderId,Set<number>>();
/** `aliases` are legacy binary names; `identify` guards generic names such as Cursor's `agent`; `dirs` are default install locations outside PATH. */
export const ACP_COMMANDS:Record<AcpProviderId,{command:string;args:string[];npm:string[];aliases?:string[];identify?:RegExp;dirs?:string[][]}>={
  devin:{command:'devin',args:['acp','--process-model','in-process'],npm:[],dirs:[['AppData','Local','devin','cli','bin'],['AppData','Local','devin','bin']]},
  antigravity:{command:'agy',args:['acp'],npm:[]},
  qwen:{command:'qwen',args:['--acp'],npm:['@qwen-code/qwen-code']},
  kimi:{command:'kimi',args:['acp'],npm:['@moonshot-ai/kimi-code']},
  cursor:{command:'agent',args:['acp'],npm:[],aliases:['cursor-agent'],identify:/cursor/i},
  codebuddy:{command:'codebuddy',args:['--acp'],npm:['@tencent-ai/codebuddy-code']},
  grok:{command:'grok',args:['--no-auto-update','agent','--no-leader','stdio'],npm:['@xai-official/grok'],dirs:[['.grok','bin']]},
};
/** Install locations of common version managers; the service PATH is usually minimal. */
const COMMON_HOME_DIRS=[['.local','bin'],['.npm-global','bin'],['.bun','bin'],['.volta','bin'],['.cargo','bin'],['.yarn','bin'],['.local','share','pnpm'],['.codebuddy','bin']];
async function nvmDirs():Promise<string[]> {
  const root=join(homedir(),'.nvm','versions','node');
  try {return (await readdir(root)).map(v=>join(root,v,'bin'));}catch{return [];}
}
const commandNames=(config:{command:string;aliases?:string[]|undefined})=>[config.command,...(config.aliases??[])];
export interface AcpExecutable { executable:string;prefix:string[];version:string; }
export async function detectAcp(provider:AcpProviderId):Promise<AcpExecutable|null> {
  const config=ACP_COMMANDS[provider];
  const probe=(file:string,args:string[],maxBuffer:number)=>{
    const pending=exec(file,args,{timeout:5000,maxBuffer,windowsHide:true});
    const pid=pending.child.pid;
    if(pid){let roots=detectionProcesses.get(provider);if(!roots){roots=new Set();detectionProcesses.set(provider,roots);}roots.add(pid);pending.child.once('close',()=>roots!.delete(pid));}
    return pending;
  };
  const dirs=[...new Set([...(process.env.PATH??'').split(delimiter).filter(isAbsolute),...COMMON_HOME_DIRS.map(d=>join(homedir(),...d)),...(config.dirs??[]).map(d=>join(homedir(),...d)),...(provider==='devin'&&process.platform==='win32'&&process.env.LOCALAPPDATA&&isAbsolute(process.env.LOCALAPPDATA)?[join(process.env.LOCALAPPDATA,'devin','cli','bin'),join(process.env.LOCALAPPDATA,'devin','bin')]:[]),...(process.platform==='win32'?[join(homedir(),'AppData','Roaming','npm'),join(homedir(),'.grok','bin')]:['/usr/local/bin','/opt/homebrew/bin',...await nvmDirs()])])];
  let nodeExecutable:string|undefined=isSea()?undefined:process.execPath;
  if(process.platform==='win32'&&!nodeExecutable)for(const dir of dirs){
    try {const candidate=join(dir,'node.exe');const result=await exec(candidate,['--version'],{timeout:5000,maxBuffer:1024,windowsHide:true});if(/^v\d+\.\d+\.\d+\s*$/.test(result.stdout)){nodeExecutable=candidate;break;}}catch{/* An npm CLI requires a real Node executable, not the AgentFleet SEA binary. */}
  }
  for(const dir of dirs) {
    const candidates:Array<{executable:string;prefix:string[]}>=[];
    for(const name of commandNames(config))for(const suffix of process.platform==='win32'?['.exe','']:[''])candidates.push({executable:join(dir,name+suffix),prefix:[]});
    if(process.platform==='win32'&&nodeExecutable)for(const pkg of config.npm) {
      try {
        const root=join(dir,'node_modules',pkg);const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
        const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.[config.command];
        if(manifest.name!==pkg||typeof bin!=='string'||isAbsolute(bin))continue;
        const file=await realpath(resolve(root,bin));const rel=relative(await realpath(root),file);if(rel.startsWith('..')||isAbsolute(rel))continue;
        candidates.push({executable:nodeExecutable,prefix:[file]});
      }catch{/* Only explicit official package bins, never execute shell shims. */}
    }
    for(const candidate of candidates)try {
      await access(candidate.executable);
      const result=await probe(candidate.executable,[...candidate.prefix,'--version'],8192);
      const version=result.stdout.trim();if(!/\d+\.\d+\.\d+/.test(version)||version.length>200)continue;
      // `agent` is also installed by Grok. A generic executable name is not
      // evidence of Cursor: verify the vendor before starting its ACP process.
      if(config.identify&&!config.identify.test(version)) {
        // Official Cursor builds report only YYYY.MM.DD-<commit>, without a
        // vendor name. Verify their read-only ACP help; neither PATH order nor
        // the ambiguous `agent` filename alone establishes provider identity.
        if(provider!=='cursor'||!/^\d{4}\.\d{2}\.\d{2}-[a-f0-9]{7,40}$/i.test(version))continue;
        const help=await probe(candidate.executable,[...candidate.prefix,'acp','--help'],32768);
        if(!/^Start the Cursor Agent as an ACP \(Agent Client Protocol\) server\s*$/m.test(help.stdout))continue;
      }
      return {...candidate,version};
    }catch{/* Not installed or not runnable. */}
  }
  return null;
}
/** A live owned Cursor ACP process may spawn its own Node worker. Those are not external writers. */
export function ownedProcessTree(rows:Array<{pid:number;ppid:number}>,owned:ReadonlySet<number>) {
  const tree=new Set(owned);let changed=true;
  while(changed){changed=false;for(const row of rows)if(row.ppid>0&&tree.has(row.ppid)&&!tree.has(row.pid)){tree.add(row.pid);changed=true;}}
  return tree;
}
export function isCursorNativeCommand(args:string) {
  const tokens=args.match(/"[^"]*"|'[^']*'|\S+/g)??[];
  return tokens.slice(0,2).some(token=>/(?:^|\/)cursor-agent(?:\/versions\/[^/]+\/(?:node|index\.js|cursor-agent(?:-sea)?)|(?:-sea)?)$/i.test(token.replace(/^['"]|['"]$/g,'').replaceAll('\\','/')));
}
type ProcessRow={pid:number;ppid:number;exe:string;args:string};
async function acpProcessRows():Promise<ProcessRow[]> {
  let rows:Array<{pid:number;ppid:number;exe:string;args:string}>;
  try {
    if(process.platform==='win32') {
      const script='Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress';
      const result=await exec('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{timeout:15000,maxBuffer:8*1024*1024,windowsHide:true});
      const data=JSON.parse(result.stdout);rows=(Array.isArray(data)?data:[data]).map(r=>({pid:Number(r.ProcessId),ppid:Number(r.ParentProcessId),exe:String(r.ExecutablePath??''),args:String(r.CommandLine??'')}));
    } else {
      const result=await exec('ps',['-axo','pid=,ppid=,comm=,args='],{timeout:10000,maxBuffer:8*1024*1024});
      rows=result.stdout.split('\n').flatMap(line=>{const m=/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);return m?[{pid:Number(m[1]),ppid:Number(m[2]),exe:m[3]!,args:m[4]!}]:[];});
    }
  }catch{throw new AgentError('PROVIDER_OWNERSHIP_UNKNOWN','Unable to verify native process ownership; write access remains disabled');}
  return rows;
}
export interface ReleasedCursorWorker { pid:number; token:string; args:string }
export interface CursorWorkerPersistence { read():ReleasedCursorWorker[]; write(records:ReleasedCursorWorker[]):Promise<void> }
const cursorWorkerPersistence=new WeakMap<Set<number>,CursorWorkerPersistence>();
export function registerCursorWorkerPersistence(owned:Set<number>,persistence:CursorWorkerPersistence):void { cursorWorkerPersistence.set(owned,persistence); }
const releasedCursorWorkers=new WeakMap<Set<number>,Map<number,{token:string;args:string}>>();
function cursorWorkers(owned:Set<number>) {
  const records=releasedCursorWorkers.get(owned)??new Map<number,{token:string;args:string}>();
  for(const record of cursorWorkerPersistence.get(owned)?.read()??[]) {
    if(Number.isSafeInteger(record.pid)&&record.pid>0&&typeof record.token==='string'&&record.token&&typeof record.args==='string')records.set(record.pid,{token:record.token,args:record.args});
  }
  releasedCursorWorkers.set(owned,records);
  return records;
}
async function cursorProcessStartToken(pid:number):Promise<string|undefined> {
  const token=await platformProcessStartToken(pid);
  if(!token||process.platform!=="linux")return token;
  // /proc start ticks are only unique within one boot. Persisted exemptions must
  // not survive a reboot just because a new helper reused the same PID/ticks.
  const boot=await readFile("/proc/sys/kernel/random/boot_id","utf8").catch(()=>"");
  return /^[0-9a-f-]{36}$/i.test(boot.trim())?`${boot.trim()}:${token}`:undefined;
}
const ownershipInspection={rows:acpProcessRows,startToken:cursorProcessStartToken};
const isCursorWorker=(row:ProcessRow)=>isCursorNativeCommand(row.args)&&/\sworker-server\s*$/.test(row.args);
/** Record proven helper descendants before a completed session's parent exits.
 * These native tool servers outlive ACP and are reparented to PID 1. No signal is
 * sent, and neither unknown processes nor reused PIDs gain an exemption. */
export async function retainReleasedCursorWorkers(owned:Set<number>,parentPid:number,inspection=ownershipInspection):Promise<void> {
  if(!owned.has(parentPid))return;
  const rows=await inspection.rows(),tree=ownedProcessTree(rows,new Set([parentPid]));
  const records=cursorWorkers(owned);
  for(const [pid,record] of records){
    const row=rows.find(r=>r.pid===pid);
    if(!row||!isCursorWorker(row)||row.args!==record.args||await inspection.startToken(pid)!==record.token)records.delete(pid);
  }
  for(const row of rows)if(tree.has(row.pid)&&row.pid!==parentPid&&isCursorWorker(row)){
    const token=await inspection.startToken(row.pid);if(token)records.set(row.pid,{token,args:row.args});
  }
  releasedCursorWorkers.set(owned,records);
  await cursorWorkerPersistence.get(owned)?.write([...records].map(([pid,record])=>({pid,...record})));
}
/** Conservative across the host when native per-session ownership cannot be established. */
export async function assertAcpUnoccupied(provider:AcpProviderId,owned:Set<number>,inspection=ownershipInspection):Promise<void> {
  const config=ACP_COMMANDS[provider];
  const ownedAtScan=new Set(owned);
  const probesAtScan=new Set(detectionProcesses.get(provider));
  const rows=await inspection.rows();
  const probes=ownedProcessTree(rows,new Set([...probesAtScan,...(detectionProcesses.get(provider)??[])]));
  const ownedTree=(provider==='cursor'||provider==='devin'||provider==='antigravity')?ownedProcessTree(rows,new Set([...ownedAtScan,...owned,...probes])):new Set([...owned,...probes]);
  const retained=provider==='cursor'?cursorWorkers(owned):undefined;
  if(retained)for(const [pid,record] of retained){
    const row=rows.find(r=>r.pid===pid);
    if(row&&isCursorWorker(row)&&row.args===record.args&&await inspection.startToken(pid)===record.token)ownedTree.add(pid);
    else retained.delete(pid);
  }
  for(const row of rows) {
    if(ownedTree.has(row.pid)||row.pid===process.pid)continue;
    const base=row.exe.replaceAll('\\','/').split('/').pop()?.toLowerCase();
    const args=row.args.replaceAll('\\','/'),tokens=args.split(/\s+/).slice(0,3).map(t=>t.split('/').pop()?.toLowerCase().replace(/\.exe$/,''));
    const names=commandNames(config).map(n=>n.toLowerCase());
    const generic=Boolean(config.identify);
    const named=names.some(n=>base===n||base===`${n}.exe`||tokens[0]===n||(['node','node.exe','python','python3','bun','deno'].includes(base??'')&&tokens.slice(0,3).includes(n)));
    // Generic names only count when the command line also shows the vendor.
    const cursorBinary=provider==='cursor'&&isCursorNativeCommand(args);
    const native=cursorBinary||(named&&(!generic||config.identify!.test(args)))||((base==='node'||base==='node.exe')&&config.npm.some(pkg=>args.includes(pkg+'/')));
    if(native&&provider==='cursor')try{process.kill(row.pid,0);}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')continue;}
    if(native)throw new AgentError('PROVIDER_NATIVE_BUSY','A native CLI may still own this session. Close that CLI before continuing in the panel.');
  }
}
