import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {findAntigravityChild,hasAntigravityBackgroundTask,readAntigravityBackgroundLog,readAntigravityChild,readAntigravityTurnState,readBackgroundResults,type BackgroundCommand} from '../src/antigravity-background.js';
import {StateStore} from '../src/store.js';

const uuid='12345678-1234-1234-1234-123456789abc';
const cmd=(id:string):BackgroundCommand=>({turnId:'turn',itemId:'turn:tool:'+id,logicalSessionId:'session',executionSegmentId:'segment',contentEpoch:1});
function varint(value:number){const bytes=[];while(value>=128){bytes.push((value&127)|128);value=Math.floor(value/128);}return Buffer.from([...bytes,value]);}
function wire(field:number,value:string|Buffer|number){
  if(typeof value==='number')return Buffer.concat([varint(field*8),varint(value)]);
  const data=Buffer.from(value);return Buffer.concat([varint(field*8+2),varint(data.length),data]);
}

test('native task receipts distinguish cancellation, missing exit evidence, nonzero exit and zero exit',async t=>{
  const root=await mkdtemp(join(tmpdir(),'agy-result-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'conversations'));
  const db=new DatabaseSync(join(root,'conversations',uuid+'.db'));
  db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY,status INTEGER,step_type INTEGER,metadata BLOB,task_details BLOB,step_payload BLOB)');
  const insert=db.prepare('INSERT INTO steps VALUES(?,?,132,?,?,?)');
  for(const [idx,status,code] of [[1,2,0],[2,6,0],[3,3,1],[4,3,0],[5,3,-1]] as const){
    const call='call_'+idx;
    const meta=wire(4,Buffer.concat([wire(1,call),wire(2,'run_command')]));
    const run=Buffer.concat([wire(5,'bash'),...(code<0?[wire(8,1)]:code?[wire(1,code)]:[])]);
    const result=Buffer.concat([wire(1,'report'),wire(6,Buffer.concat([wire(1,'type.googleapis.com/exa.cortex.core.tools.RunCommand'),wire(2,run)]))]);
    insert.run(idx,status,meta,wire(1,uuid+'/task-'+idx),wire(140,wire(2,result)));
  }
  // idx 6: large >256KB step_payload with exit_code 0 -> completed
  insert.run(
    6,
    3,
    wire(4,Buffer.concat([wire(1,'call_6'),wire(2,'run_command')])),
    wire(1,uuid+'/task-6'),
    Buffer.concat([
      wire(99,Buffer.alloc(300_000,0x61)),
      wire(140,wire(2,Buffer.concat([wire(1,'large-report'),wire(6,Buffer.concat([wire(1,'type.googleapis.com/exa.cortex.core.tools.RunCommand'),wire(2,wire(5,'bash'))]))]))),
    ]),
  );
  // idx 7: status=7 (ERROR) with "background execution is unavailable" -> interrupted
  insert.run(
    7,
    7,
    wire(4,Buffer.concat([wire(1,'call_7'),wire(2,'run_command')])),
    wire(1,uuid+'/task-7'),
    Buffer.concat([
      wire(5,wire(1,'background execution is unavailable')),
      wire(140,wire(2,wire(6,Buffer.concat([wire(1,'type.googleapis.com/exa.cortex.core.tools.RunCommand'),wire(2,wire(8,1))])))),
    ]),
  );
  // idx 8: "Command was terminated" with exit_code = -1 -> interrupted
  insert.run(
    8,
    3,
    wire(4,Buffer.concat([wire(1,'call_8'),wire(2,'run_command')])),
    wire(1,uuid+'/task-8'),
    wire(140,wire(2,Buffer.concat([wire(1,'Command was terminated by signal'),wire(6,Buffer.concat([wire(1,'type.googleapis.com/exa.cortex.core.tools.RunCommand'),wire(2,wire(1,0xffffffff))]))]))),
  );
  db.close();
  const get=(id:number)=>cmd('call_'+id);
  const results=await readBackgroundResults(uuid,[1,2,3,4,5,6,7,8,33].map(get),root);
  assert.equal(results.size,6);assert.equal(results.get(get(2).itemId)?.status,'interrupted');
  assert.deepEqual(results.get(get(3).itemId),{status:'failed',exitCode:1,aggregatedOutput:'report'});
  assert.deepEqual(results.get(get(4).itemId),{status:'completed',exitCode:0,aggregatedOutput:'report'});
  assert.deepEqual(results.get(get(6).itemId),{status:'completed',exitCode:0,aggregatedOutput:'large-report'});
  assert.deepEqual(results.get(get(7).itemId),{status:'interrupted',aggregatedOutput:'background execution is unavailable'});
  assert.deepEqual(results.get(get(8).itemId),{status:'interrupted',exitCode:-1,aggregatedOutput:'Command was terminated by signal'});
});

test('pending receipt survives connector restart and settles once for the original content epoch',async t=>{
  const root=await mkdtemp(join(tmpdir(),'agy-state-'));t.after(()=>rm(root,{recursive:true,force:true}));
  let store=new StateStore(root);await store.initialize();
  const entry=cmd('call_1'),nativeThreadId='acp_antigravity_'+Buffer.from(uuid).toString('base64url');
  await store.beginProducerEpoch('producer');
  await store.setManagedThread({...entry,nativeThreadId,appServerEpoch:'epoch',projectId:'project',policyVersion:'native-acp-v1',policyVerified:true,createdAt:new Date().toISOString()});
  const event={machineId:'host',producerEpoch:'producer',appServerEpoch:'epoch',nativeThreadId,projectId:'project',logicalSessionId:entry.logicalSessionId,executionSegmentId:entry.executionSegmentId,contentEpoch:1,nativeTurnId:entry.turnId,nativeItemId:entry.itemId,type:'item.completed'};
  await store.appendThreadEvents(nativeThreadId,[{...event,payload:{backgroundResultPending:true}}],'epoch');store.close();
  store=new StateStore(root);await store.initialize();t.after(()=>store.close());
  assert.deepEqual(store.managedThread(nativeThreadId)?.backgroundCommands,[entry]);
  const receipt={...event,payload:{backgroundResultReceipt:true,item:{status:'completed',exitCode:0,aggregatedOutput:'report'}}};
  assert.equal((await store.appendThreadEvents(nativeThreadId,[{...receipt,contentEpoch:2}],'epoch')).length,0);
  assert.equal((await store.appendThreadEvents(nativeThreadId,[receipt,receipt],'epoch')).length,1);
  assert.deepEqual(store.managedThread(nativeThreadId)?.backgroundCommands,[]);
});

test('a native child launch is scoped to the call and parent; only terminal native evidence settles it', async t=>{
  const root=await mkdtemp(join(tmpdir(),'agy-child-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'conversations'));
  const child='22345678-1234-1234-1234-123456789abc',call='launch';
  const parentDb=new DatabaseSync(join(root,'conversations',uuid+'.db'));
  const childDb=new DatabaseSync(join(root,'conversations',child+'.db'));
  const summary=new DatabaseSync(join(root,'conversation_summaries.db'));
  t.after(()=>{parentDb.close();childDb.close();summary.close();});
  for(const db of [parentDb,childDb]) db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY,status INTEGER,step_type INTEGER,metadata BLOB,step_payload BLOB,task_details BLOB)');
  const typed=Buffer.concat([wire(1,wire(1,'image-generator')),wire(2,wire(1,child))]);
  const result=wire(6,Buffer.concat([wire(1,'type.googleapis.com/exa.cortex.core.tools.InvokeSubagent'),wire(2,typed)]));
  parentDb.prepare('INSERT INTO steps VALUES(1,3,132,?,?,NULL)').run(wire(4,Buffer.concat([wire(1,call),wire(2,'invoke_subagent')])),wire(140,wire(2,result)));
  assert.deepEqual(findAntigravityChild(uuid,call,root),{id:child,stepIndex:1,image:true,acknowledged:false});
  assert.equal(findAntigravityChild(uuid,'aunch',root),undefined);
  const envelope=wire(114,wire(4,Buffer.concat([wire(2,uuid),wire(3,child)])));
  parentDb.prepare('INSERT INTO steps VALUES(2,3,101,NULL,?,NULL)').run(envelope);
  parentDb.prepare('INSERT INTO steps VALUES(3,3,15,NULL,?,NULL)').run(wire(20,wire(1,'final reply')));
  parentDb.exec('INSERT INTO steps VALUES(4,3,14,NULL,NULL,NULL)');
  parentDb.prepare('INSERT INTO steps VALUES(5,3,15,NULL,?,NULL)').run(wire(20,wire(7,'new task')));
  assert.equal(findAntigravityChild(uuid,call,root)?.acknowledged,true);
  summary.exec('CREATE TABLE conversation_summaries(conversation_id TEXT,parent_conversation_id TEXT,status TEXT,not_fully_idle INT,killed INT)');
  summary.prepare("INSERT INTO conversation_summaries VALUES(?,?,'CASCADE_RUN_STATUS_IDLE',0,0)").run(child,uuid);
  childDb.prepare('INSERT INTO steps VALUES(1,3,15,NULL,?,NULL)').run(wire(20,wire(7,'generate_image')));
  assert.equal(readAntigravityChild(uuid,child,root),undefined);
  childDb.exec('INSERT INTO steps VALUES(2,6,132,NULL,NULL,NULL)');
  assert.equal(readAntigravityChild(uuid,child,root)?.status,'interrupted');
  childDb.prepare('INSERT INTO steps VALUES(3,3,15,NULL,?,NULL)').run(wire(20,wire(1,'image saved')));
  assert.equal(readAntigravityChild(child,child,root),undefined);
  const entry={...cmd('unused'),itemId:'turn:subagent:'+child};
  const receipts=await readBackgroundResults(uuid,[entry],root);
  assert.deepEqual(receipts.get(entry.itemId),{status:'completed',aggregatedOutput:'image saved'});
});

test('hasAntigravityBackgroundTask verifies native run_command task_details without waiting for completion',async t=>{
  const root=await mkdtemp(join(tmpdir(),'agy-bg-task-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'conversations'));
  const db=new DatabaseSync(join(root,'conversations',uuid+'.db'));t.after(()=>db.close());
  db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY,status INTEGER,step_type INTEGER,metadata BLOB,task_details BLOB,step_payload BLOB)');
  const insert=db.prepare('INSERT INTO steps VALUES(?,?,132,?,?,NULL)');
  insert.run(1,2,wire(4,Buffer.concat([wire(1,'call_bg'),wire(2,'run_command')])),wire(1,uuid+'/task-1'));
  insert.run(2,2,wire(4,Buffer.concat([wire(1,'call_fg'),wire(2,'run_command')])),null);
  insert.run(3,2,wire(4,Buffer.concat([wire(1,'call_other'),wire(2,'read_file')])),wire(1,uuid+'/task-3'));
  assert.equal(hasAntigravityBackgroundTask(uuid,'call_bg',root),true);
  assert.equal(hasAntigravityBackgroundTask(uuid,'call_fg',root),false);
  assert.equal(hasAntigravityBackgroundTask(uuid,'call_other',root),false);
  assert.equal(hasAntigravityBackgroundTask(uuid,'call_missing',root),false);
});

test('readAntigravityTurnState tracks active steps, ignores daemon commands, and detects handoff states',async t=>{
  const root=await mkdtemp(join(tmpdir(),'agy-turn-state-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'conversations'));
  const db=new DatabaseSync(join(root,'conversations',uuid+'.db'));t.after(()=>db.close());
  db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY,status INTEGER,step_type INTEGER,metadata BLOB,task_details BLOB,step_payload BLOB)');
  // Running daemon only -> ignored when listed in daemonCalls.
  db.prepare('INSERT INTO steps VALUES(1,2,132,?,?,?)').run(wire(4,Buffer.concat([wire(1,'call_daemon'),wire(2,'run_command')])),wire(1,uuid+'/task-1'),wire(1,'x'));
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(['call_daemon']),root),{activeStep:false,pendingSystemMessage:false,pendingToolCalls:false});
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(),root),{activeStep:true,pendingSystemMessage:false,pendingToolCalls:false});
  // System message task-finished handoff before planner starts.
  db.prepare('INSERT INTO steps VALUES(2,3,101,NULL,NULL,?)').run(wire(1,'done'));
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(['call_daemon']),root),{activeStep:false,pendingSystemMessage:true,pendingToolCalls:false});
  // Completed planner step with tool calls pending execution.
  db.prepare('INSERT INTO steps VALUES(3,3,15,NULL,NULL,?)').run(wire(20,wire(7,'next_tool')));
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(['call_daemon']),root),{activeStep:false,pendingSystemMessage:false,pendingToolCalls:true});
  // Completed tool step (even with oversized payload) still awaits planner follow-up before turn can end.
  db.prepare('INSERT INTO steps VALUES(4,3,132,NULL,NULL,?)').run(Buffer.alloc(300000,65));
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(['call_daemon']),root),{activeStep:false,pendingSystemMessage:false,pendingToolCalls:true});
  // Final completed planner reply with no tool calls -> fully idle.
  db.prepare('INSERT INTO steps VALUES(5,3,15,NULL,NULL,?)').run(wire(20,wire(1,'all done')));
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(['call_daemon']),root),{activeStep:false,pendingSystemMessage:false,pendingToolCalls:false});
  // Generating planner step (CORTEX_STEP_STATUS_GENERATING = 8) must keep activeStep=true even during thinking pauses.
  db.prepare('INSERT INTO steps VALUES(6,8,15,NULL,NULL,?)').run(wire(20,wire(3,'thinking...')));
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(['call_daemon']),root),{activeStep:true,pendingSystemMessage:false,pendingToolCalls:false});
  db.prepare('UPDATE steps SET status=3, step_payload=? WHERE idx=6').run(Buffer.concat([wire(99,Buffer.alloc(300000,65)),wire(20,wire(7,'large_tool_call'))]));
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(['call_daemon']),root),{activeStep:false,pendingSystemMessage:false,pendingToolCalls:true});
  // Queued step (CORTEX_STEP_STATUS_QUEUED = 11) must also keep activeStep=true.
  db.prepare('INSERT INTO steps VALUES(7,11,132,NULL,NULL,NULL)').run();
  assert.deepEqual(readAntigravityTurnState(uuid,new Set(['call_daemon']),root),{activeStep:true,pendingSystemMessage:false,pendingToolCalls:false});
  assert.deepEqual(readAntigravityTurnState(uuid,undefined,root,7),{activeStep:false,pendingSystemMessage:false,pendingToolCalls:false});
});

test('readAntigravityBackgroundLog reads bounded cleaned log tail, rejects symlinks, and StateStore blocks restart while backgroundCommands are pending',async t=>{
  const root=await mkdtemp(join(tmpdir(),'agy-bg-log-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'conversations'));
  const tasksDir=join(root,'brain',uuid,'.system_generated','tasks');
  await mkdir(tasksDir,{recursive:true});
  const db=new DatabaseSync(join(root,'conversations',uuid+'.db'));t.after(()=>db.close());
  db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY,status INTEGER,step_type INTEGER,metadata BLOB,task_details BLOB,step_payload BLOB)');
  db.prepare('INSERT INTO steps VALUES(42,2,132,?,?,NULL)').run(wire(4,Buffer.concat([wire(1,'call_build'),wire(2,'run_command')])),wire(1,uuid+'/task-42'));
  db.prepare('INSERT INTO steps VALUES(43,2,132,?,?,NULL)').run(wire(4,Buffer.concat([wire(1,'call_sym'),wire(2,'run_command')])),wire(1,uuid+'/task-43'));

  const logFile=join(tasksDir,'task-42.log');
  await writeFile(logFile,'step 1\nloading 10%\rloading 50%\rstep 2 done\n');
  assert.equal(readAntigravityBackgroundLog(uuid,'call_build',root),'step 1\nstep 2 done');
  // Bounded tail slices cleanly to full trailing lines.
  assert.equal(readAntigravityBackgroundLog(uuid,'call_build',root,14),'step 2 done');
  // Symlink logs are refused.
  await symlink(logFile,join(tasksDir,'task-43.log'));
  assert.equal(readAntigravityBackgroundLog(uuid,'call_sym',root),undefined);

  // StateStore.canSafelyRestart() must refuse restart while non-archived thread has active backgroundCommands.
  const storeDir=await mkdtemp(join(tmpdir(),'agy-store-bg-'));t.after(()=>rm(storeDir,{recursive:true,force:true}));
  const store=new StateStore(storeDir);await store.initialize();t.after(()=>store.close());
  await store.setManagedThread({
    nativeThreadId:'acp_antigravity_'+uuid,projectId:'p',logicalSessionId:'ls-1',executionSegmentId:'seg-1',
    appServerEpoch:'ep-1',policyVersion:'native-acp-v1',policyVerified:true,contentEpoch:1,createdAt:new Date().toISOString(),
    backgroundCommands:[{itemId:'t1:tool:call_build',turnId:'t1',logicalSessionId:'ls-1',executionSegmentId:'seg-1',contentEpoch:1}],
  });
  assert.equal(store.canSafelyRestart(),false,'active background command must block auto-update restart');
  await store.updateManagedThread('acp_antigravity_'+uuid,thread=>{delete thread.backgroundCommands;});
  assert.equal(store.canSafelyRestart(),true,'once background commands settle, host may safely restart');
});
