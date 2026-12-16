import {lstat} from 'node:fs/promises';
import {closeSync,lstatSync,openSync,readSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {antigravityDataRoot} from './antigravity-sessions.js';

export interface BackgroundCommand {
  logicalSessionId:string;
  executionSegmentId:string;
  contentEpoch:number;
  turnId:string;
  itemId:string;
}
export interface BackgroundResult {status:'completed'|'failed'|'interrupted';aggregatedOutput:string;exitCode?:number}

// CLI 1.5.12 stores Step, CortexStepMetadata and RunCommand protobufs in SQLite.
// Read only individual messages with known types. Unknown layouts remain pending.
function field(data:Uint8Array|undefined, number:number):Buffer|bigint|undefined {
  if(!data)return;
  const bytes=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
  let at=0;
  const varint=()=>{
    let value=0n;
    for(let shift=0n;shift<70n && at<bytes.length;shift+=7n){
      const byte=bytes[at++]!;
      value|=BigInt(byte&127)<<shift;
      if(byte<128)return value;
    }
    throw new RangeError('Invalid native record');
  };
  while(at<bytes.length){
    const tag=Number(varint()),key=tag>>>3,wire=tag&7;
    if(!key)break;
    if(wire===0){const value=varint();if(key===number)return value;continue;}
    if(wire!==1 && wire!==2 && wire!==5)break;
    const length=wire===1?8:wire===5?4:Number(varint());
    if(!Number.isSafeInteger(length)||length>bytes.length-at)break;
    if(key===number && wire===2)return bytes.subarray(at,at+length);
    at+=length;
  }
}
function message(data:Uint8Array|undefined,n:number){const value=field(data,n);return Buffer.isBuffer(value)?value:undefined;}

function interruptedNativeCommandText(text:string):boolean {
  return /background execution is unavailable|Command was terminated|Tool execution was canceled|stopped due to [a-z ]*restart/i.test(text);
}

function matchesNativeRunCommandTask(row:{idx?:unknown;meta?:unknown;task?:unknown},call:string,nativeId:string):boolean {
  if(!(row.meta instanceof Uint8Array)||!(row.task instanceof Uint8Array))return false;
  const tool=message(row.meta,4);
  return message(tool,1)?.toString()===call && message(tool,2)?.toString()==='run_command' &&
    message(row.task,1)?.toString()===nativeId+'/task-'+row.idx;
}

export async function readBackgroundResults(nativeId:string,commands:BackgroundCommand[],root=antigravityDataRoot()){
  const results=new Map<string,BackgroundResult>();
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(nativeId)||!commands.length)return results;
  const file=join(root,'conversations',nativeId+'.db');
  let db:DatabaseSync|undefined;
  try{
    if(!(await lstat(file)).isFile())return results;
    db=new DatabaseSync(file,{readOnly:true});
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50');
    // Locate by exact native call identity. Never follow file URIs from model output.
    const lookup=db.prepare('SELECT idx,status,substr(metadata,1,65536) AS meta,substr(task_details,1,1024) AS task FROM steps WHERE step_type=132 AND task_details IS NOT NULL AND instr(metadata,?)>0 ORDER BY idx DESC LIMIT 2');
    const load=db.prepare('SELECT step_payload FROM steps WHERE idx=? AND length(step_payload)<=2097152');
    for(const command of commands){
      const childPrefix=command.turnId+':subagent:';
      if (command.itemId.startsWith(childPrefix)) {
        const result=readAntigravityChild(nativeId,command.itemId.slice(childPrefix.length),root);
        if (result) results.set(command.itemId,result);
        continue;
      }
      const prefix=command.turnId+':tool:';
      if(!command.itemId.startsWith(prefix))continue;
      const call=command.itemId.slice(prefix.length);
      if(!call||call.length>256)continue;
      for(const row of lookup.all(Buffer.from(call))){
        if(!matchesNativeRunCommandTask(row,call,nativeId))continue;
        if(row.status===6||row.status===12){
          results.set(command.itemId,{status:'interrupted',aggregatedOutput:row.status===6?'Antigravity: cancelled':'Antigravity: interrupted'});break;
        }
        if(row.status!==3 && row.status!==7)continue;
        const payload=load.get(row.idx!)?.step_payload;
        if(!(payload instanceof Uint8Array))continue;
        const output=message(message(payload,140),2);
        const report=message(output,1)?.subarray(0,32768).toString('utf8')??'';
        const err=message(payload,5);
        const errText=(message(err,1)??message(err,2))?.subarray(0,4096).toString('utf8')??'';
        const combined=[report,errText].filter(Boolean).join('\n');
        const any=message(output,6),run=message(any,2);
        if(message(any,1)?.toString()!=='type.googleapis.com/exa.cortex.core.tools.RunCommand'||!run||field(run,8)===1n){
          if(interruptedNativeCommandText(combined))results.set(command.itemId,{status:'interrupted',aggregatedOutput:combined||'Antigravity: interrupted'});
          else if(row.status===7)results.set(command.itemId,{status:'failed',aggregatedOutput:combined||'Antigravity: command failed'});
          break;
        }
        const code=field(run,1);
        if(code!==undefined && typeof code!=='bigint')break;
        const exitCode=Number(BigInt.asIntN(32,code??0n));
        if(exitCode!==0 && interruptedNativeCommandText(combined)){
          results.set(command.itemId,{status:'interrupted',exitCode,aggregatedOutput:combined||'Antigravity: interrupted'});
          break;
        }
        results.set(command.itemId,{status:exitCode===0 && row.status===3 && field(run,2)!==1n?'completed':'failed',exitCode,aggregatedOutput:combined||'Exit code '+exitCode});
        break;
      }
    }
  }catch{/* Busy, missing and unrecognized native data cannot prove completion. */}
  finally{db?.close();}
  return results;
}

const conversationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export interface AntigravityTurnState {
  activeStep:boolean;
  pendingSystemMessage:boolean;
  pendingToolCalls:boolean;
}

export function hasAntigravityBackgroundTask(nativeId:string,call:string,root=antigravityDataRoot()):boolean {
  if (!conversationId.test(nativeId) || !call || call.length>256) return false;
  return Boolean(readNative(join(root,'conversations',nativeId+'.db'),db=>{
    const rows=db.prepare('SELECT idx,substr(metadata,1,65536) AS meta,substr(task_details,1,1024) AS task FROM steps WHERE step_type=132 AND task_details IS NOT NULL AND instr(metadata,?)>0 ORDER BY idx DESC LIMIT 2').all(Buffer.from(call));
    return rows.some(row=>matchesNativeRunCommandTask(row,call,nativeId));
  }));
}

/** Read a bounded, carriage-return-cleaned tail of an active Antigravity background task log. */
export function readAntigravityBackgroundLog(nativeId:string,call:string,root=antigravityDataRoot(),maxBytes=20_000):string|undefined {
  if (!conversationId.test(nativeId) || !call || call.length>256 || maxBytes<=0) return undefined;
  const idx=readNative(join(root,'conversations',nativeId+'.db'),db=>{
    const rows=db.prepare('SELECT idx,substr(metadata,1,65536) AS meta,substr(task_details,1,1024) AS task FROM steps WHERE step_type=132 AND task_details IS NOT NULL AND instr(metadata,?)>0 ORDER BY idx DESC LIMIT 2').all(Buffer.from(call));
    const match=rows.find(row=>matchesNativeRunCommandTask(row,call,nativeId));
    return typeof match?.idx==='number' && Number.isSafeInteger(match.idx) && match.idx>=0 ? match.idx : undefined;
  });
  if (idx===undefined) return undefined;
  const logPath=join(root,'brain',nativeId,'.system_generated','tasks',`task-${idx}.log`);
  let fd:number|undefined;
  try {
    const info=lstatSync(logPath);
    if (info.isSymbolicLink() || !info.isFile() || info.size<=0) return undefined;
    const length=Math.min(info.size,maxBytes);
    const offset=info.size-length;
    const buf=Buffer.allocUnsafe(length);
    fd=openSync(logPath,'r');
    const bytesRead=readSync(fd,buf,0,length,offset);
    if (bytesRead<=0) return undefined;
    let text=buf.subarray(0,bytesRead).toString('utf8');
    if (offset>0) {
      const nl=text.indexOf('\n');
      text=nl>=0 && nl<text.length-1?text.slice(nl+1):text.replace(/^\uFFFD+/,'');
    }
    const cleaned=text
      .split('\n')
      .map(line=>{
        const parts=line.split('\r');
        for (let i=parts.length-1;i>=0;i--) if (parts[i]!.length>0) return parts[i]!;
        return '';
      })
      .join('\n')
      .trimEnd();
    return cleaned || undefined;
  } catch {
    return undefined;
  } finally {
    if (fd!==undefined) try { closeSync(fd); } catch { /* ignore */ }
  }
}

export function readAntigravityTurnState(nativeId:string,daemonCalls?:ReadonlySet<string>,root=antigravityDataRoot(),afterStep=-1):AntigravityTurnState {
  const idle:AntigravityTurnState={activeStep:false,pendingSystemMessage:false,pendingToolCalls:false};
  if (!conversationId.test(nativeId)) return idle;
  return readNative(join(root,'conversations',nativeId+'.db'),db=>{
    // CortexStepStatus active states: 1=PENDING, 2=RUNNING, 8=GENERATING, 9=WAITING, 11=QUEUED.
    const active=db.prepare('SELECT idx,step_type,status,substr(metadata,1,65536) AS meta,task_details IS NOT NULL AS has_task FROM steps WHERE idx>? AND status IN (1,2,8,9,11) ORDER BY idx DESC LIMIT 20').all(afterStep);
    let activeStep=false;
    for (const row of active) {
      if (row.step_type===132 && row.has_task && daemonCalls?.size && row.meta instanceof Uint8Array) {
        const tool=message(row.meta,4);
        const call=message(tool,1)?.toString();
        if (call && daemonCalls.has(call)) continue;
      }
      activeStep=true;
      break;
    }
    const tail=db.prepare('SELECT idx,step_type,status,CASE WHEN length(step_payload)<=2097152 THEN step_payload ELSE NULL END AS step_payload FROM steps WHERE idx>? ORDER BY idx DESC LIMIT 1').get(afterStep);
    const pendingSystemMessage=Boolean(tail && tail.step_type===101 && tail.status===3);
    let pendingToolCalls=Boolean(tail && tail.step_type===132 && (tail.status===3 || tail.status===7));
    if (!pendingToolCalls && tail && tail.step_type===15 && tail.status===3 && tail.step_payload instanceof Uint8Array) {
      const reply=message(tail.step_payload,20);
      pendingToolCalls=Boolean(message(reply,7));
    }
    return {activeStep,pendingSystemMessage,pendingToolCalls};
  }) ?? idle;
}

function readNative<T>(file:string, read:(db:DatabaseSync)=>T):T|undefined {
  let db:DatabaseSync|undefined;
  try {
    if (!lstatSync(file).isFile()) return;
    db = new DatabaseSync(file,{readOnly:true});
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250');
    return read(db);
  } catch { return undefined; }
  finally { db?.close(); }
}

function finalPlannerText(db:DatabaseSync,idx:import('node:sqlite').SQLInputValue) {
  const payload=db.prepare('SELECT step_payload FROM steps WHERE idx=? AND length(step_payload)<=262144').get(idx)?.step_payload;
  const reply=payload instanceof Uint8Array ? message(payload,20) : undefined;
  if (message(reply,7)) return; // Planner responses with tool calls have outstanding work.
  return message(reply,1)?.subarray(0,32768).toString('utf8').trim();
}

// Snapshot the indexed tail immediately before sending this turn's first prompt.
export function antigravityLastStep(parent:string,root=antigravityDataRoot()):number|undefined {
  if (!conversationId.test(parent)) return;
  return readNative(join(root,'conversations',parent+'.db'),db=>{
    const idx=db.prepare('SELECT max(idx) AS idx FROM steps').get()?.idx;
    return typeof idx==='number'?idx:undefined;
  });
}

// Read the typed native launch receipt. Tool titles, model text and output paths
// are never authority to attach another conversation to the current task.
export function findAntigravityChild(parent:string,call:string,root=antigravityDataRoot()) {
  if (!conversationId.test(parent) || !call || call.length>256) return;
  return readNative(join(root,'conversations',parent+'.db'),db=>{
    const row=db.prepare('SELECT idx,metadata,step_payload FROM steps WHERE step_type=132 AND status=3 AND instr(metadata,?)>0 AND length(step_payload)<=262144 ORDER BY idx DESC LIMIT 1').get(Buffer.from(call));
    if (!(row?.metadata instanceof Uint8Array) || !(row.step_payload instanceof Uint8Array)) return;
    const invocation=message(row.metadata,4);
    if (message(invocation,1)?.toString()!==call || message(invocation,2)?.toString()!=='invoke_subagent') return;
    const any=message(message(message(row.step_payload,140),2),6);
    if (message(any,1)?.toString()!=='type.googleapis.com/exa.cortex.core.tools.InvokeSubagent') return;
    const invocationResult=message(any,2);
    const id=message(message(invocationResult,2),1)?.toString();
    if (!id || id===parent || !conversationId.test(id)) return;
    // If the parent already received the child's message and responded, do not
    // wake it again solely for a child that has already finished.
    const nextInput=db.prepare('SELECT idx FROM steps WHERE step_type=14 AND idx>? ORDER BY idx LIMIT 1').get(row.idx!)?.idx ?? Number.MAX_SAFE_INTEGER;
    const delivered=db.prepare('SELECT idx,step_payload FROM steps WHERE step_type=101 AND idx>? AND idx<? AND length(step_payload)<=65536 AND instr(step_payload,?)>0 ORDER BY idx DESC LIMIT 1').get(row.idx!,nextInput,Buffer.from(id));
    const envelope=delivered?.step_payload instanceof Uint8Array ? message(message(delivered.step_payload,114),4) : undefined;
    const addressed=message(envelope,2)?.toString()===parent && message(envelope,3)?.toString()===id;
    const response=addressed && db.prepare('SELECT idx FROM steps WHERE idx>? AND idx<? AND step_type=15 AND status=3 ORDER BY idx DESC LIMIT 1').get(delivered!.idx!,nextInput);
    const acknowledged=!!response && !!finalPlannerText(db,response.idx!);
    return {id,stepIndex:Number(row.idx),acknowledged,image:message(message(invocationResult,1),1)?.toString()==='image-generator'};
  });
}

export function readAntigravityChild(parent:string,id:string,root=antigravityDataRoot()):BackgroundResult|undefined {
  if (!conversationId.test(parent) || !conversationId.test(id)) return;
  const summary=readNative(join(root,'conversation_summaries.db'),db=>db.prepare(
    'SELECT status,not_fully_idle,killed FROM conversation_summaries WHERE conversation_id=? AND parent_conversation_id=?'
  ).get(id,parent));
  if (!summary) return;
  if (summary.killed===1) return {status:'interrupted',aggregatedOutput:'子任务已取消'};
  if (summary.status!=='CASCADE_RUN_STATUS_IDLE' || summary.not_fully_idle!==0) return;
  return readNative(join(root,'conversations',id+'.db'),db=>{
    const row=db.prepare('SELECT idx,status,step_type FROM steps ORDER BY idx DESC LIMIT 1').get();
    if (row?.status===6 || row?.status===12) return {status:'interrupted',aggregatedOutput:'子任务已中断'};
    if (row?.status===7) return {status:'failed',aggregatedOutput:'子任务执行失败'};
    if (row?.status!==3 || row.step_type!==15) return;
    const text=finalPlannerText(db,row.idx!);
    if (text) return {status:'completed',aggregatedOutput:text};
  });
}
