import test from 'node:test';
import {MaintenanceService} from '../src/maintenance.js';
import assert from 'node:assert/strict';
import {ControlPlaneDatabase} from './database-fixture.js';
import {loadConfig} from '../src/config.js';
import {payloadHash} from '../src/crypto.js';
import {AuthService} from '../src/auth.js';
import {RegistryService} from '../src/registry.js';
import {CoordinationService} from '../src/coordination.js';
import {PanelVoiceService} from '../src/panel-voice.js';
import {SessionProgressService} from '../src/session-progress.js';
import {SessionHistoryService} from '../src/session-history.js';
import {SessionHistoryBroker,type HistoryEndpoint} from '../src/session-history-broker.js';
import {backfillConclusions, conclusionPage, SEED_CONCLUSION_BACKFILL} from '../src/session-conclusions.js';
function fixture(){
 const config={...loadConfig({AUTH_MODE:'password',ADMIN_EMAIL:'progress@example.test',ADMIN_PASSWORD:'fixture-password',PUBLIC_ORIGIN:'http://fixture.test',COOKIE_SECURE:'false',LOG_LEVEL:'silent'}),databasePath:':memory:'};
 const db=new ControlPlaneDatabase(':memory:');const {workspaceId}=db.bootstrap(config);const auth=new AuthService(db,config);const principal=auth.servicePrincipal('progress-fixture');
 let now=Date.now();const at=new Date(now).toISOString();
 db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,reachability,compatibility,command_types_json,last_heartbeat_at,created_at,updated_at) VALUES('m',?,'key','fingerprint','Host','linux','24','x64','0.30.85','online','compatible','["turn.start"]',?,?,?)`,workspaceId,at,at,at);
 db.run("INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at) VALUES('p',?,'m','p','Demo','/fixture','hash',?,?)",workspaceId,at,at);
 const registry=new RegistryService(db,config);const session=registry.createSession(principal,'m','p','Progress fixture','progress-session');
 const progress=new SessionProgressService(db,registry,()=>now);let seq=0;
 const event=(type:string,item:unknown,turn='turn-current')=>{
  const n=++seq,ref=`blob-${n}`;
  db.run("INSERT INTO content_blobs VALUES(?,?,?,?,?,?,NULL)",ref,workspaceId,JSON.stringify(item),'hash',at,'9999-12-31T00:00:00Z');
  const id=(item as {item?:{id?:string}}).item?.id??null;
  db.run(`INSERT INTO durable_events(event_id,payload_hash,source_kind,workspace_id,logical_session_id,execution_segment_id,machine_id,project_id,session_seq,projection_epoch,native_thread_id,native_turn_id,native_item_id,type,schema_version,occurred_at,received_at,payload_ref,payload_state) VALUES(?,'hash','agent',?,?,?,'m','p',?,1,'native',?,?,?,'1',?,?,?,'present')`,`event-${n}`,workspaceId,session.logicalSessionId,session.executionSegmentId,n,turn,id,type,at,at,ref);
  return ref;
 };
 const running=()=>db.run("UPDATE logical_sessions SET execution_state='running',active_turn_id='turn-current' WHERE logical_session_id=?",session.logicalSessionId);
 const read=()=>progress.read(principal,session.logicalSessionId);
 const stream=(id:string,value:string,turn='turn-current')=>progress.record({workspaceId,machineId:"m",projectId:"p",sessionId:session.logicalSessionId,segmentId:session.executionSegmentId,nativeThreadId:"native"},turn,id,'command_output.delta',value,false);
 return {db,registry,principal,session,progress,event,running,read,stream,config,advance:(ms:number)=>{now+=ms;}};
}
test('Codex MCP startup history retains only supported status fields from old and new hosts', t => {
  const f = fixture();
  t.after(() => f.db.close());
  const at = new Date().toISOString();
  const connection = {
    connectionId: 'conn', machineId: 'm', workspaceId: f.principal.workspaceId,
    transportGeneration: 1, publicKey: 'key',
  };
  f.db.run(`INSERT INTO agent_connections
    (connection_id,machine_id,transport_generation,producer_epoch,app_server_epoch,connected_at,hello_at)
    VALUES('conn','m',1,'producer','app',?,?)`, at, at);
  const service = new CoordinationService(f.db, f.config);
  let seq = 0;
  const append = (payload: unknown, contentEpoch = 1) => {
    const hostSeq = ++seq;
    const result = service.appendEvent(connection, {
      eventId: `event-mcp-${hostSeq}`, logicalSessionId: f.session.logicalSessionId,
      executionSegmentId: f.session.executionSegmentId, projectId: 'p',
      nativeThreadId: 'native', producerEpoch: 'producer', appServerEpoch: 'app',
      hostSeq, type: 'codex.mcp_status', schemaVersion: '1.0', occurredAt: at,
      payload, payloadHash: payloadHash(payload), contentEpoch,
    });
    assert.ok(result.ok);
    return result.event;
  };
  assert.deepEqual(append({message:'tools.beta · ready'}).payload, {serverName:'tools.beta', status:'ready'});
  const failed = append({serverName:'docs', status:'failed', failureReason:'reauthenticationRequired',
    message:'private failure message', error:'private raw error', environmentId:'private-scope'});
  assert.deepEqual(failed.payload, {serverName:'docs', status:'failed', failureReason:'reauthenticationRequired'});
  assert.deepEqual(append({serverName:'docs', status:'failed', failureCategory:'timeout', error:'private raw error'}).payload,
    {serverName:'docs', status:'failed', failureCategory:'timeout'});
  assert.deepEqual(append({serverName:'docs', status:'failed', failureCategory:'private raw error'}).payload,
    {serverName:'docs', status:'failed'});
  assert.deepEqual(append({serverName:'git', status:'starting', failureReason:'private reason', failureCategory:'timeout'}).payload,
    {serverName:'git', status:'starting'});
  assert.equal(append({message:'arbitrary private content'}).payloadState, 'suppressed');
  assert.equal(append({serverName:'docs', status:'new-unknown-state'}).payloadState, 'suppressed');
  f.db.run("UPDATE projects SET sync_content=0 WHERE project_id='p'");
  assert.equal(append({message:'docs · failed'}).payloadState, 'suppressed');
  f.db.run("UPDATE projects SET sync_content=1,provider='antigravity' WHERE project_id='p'");
  assert.equal(append({message:'docs · failed'}).payloadState, 'suppressed');
  f.db.run("UPDATE projects SET provider='codex' WHERE project_id='p'");
  service.deleteSessionContent(f.principal, f.session.logicalSessionId);
  assert.equal(append({serverName:'docs', status:'cancelled'}).payloadState, 'deleted');
});
function dialogue(f:ReturnType<typeof fixture>){
 f.event('turn.started',{});
 f.event('item.completed',{item:{id:'u',type:'userMessage',content:[{type:'text',text:'My question'}]}});
 const ref=f.event('item.completed',{item:{id:'a',type:'agentMessage',phase:'final_answer',text:'Verified final reply'}});
 f.event('turn.completed',{});return ref;
}
test('idle non-coordinator session returns actual durable conversation, independent of progress and jobs',async t=>{
 const f=fixture();t.after(()=>f.db.close());dialogue(f);
 const service=new SessionHistoryService(f.db,f.registry);
 const result=await service.read(f.principal,{sessionId:f.session.logicalSessionId,machineId:'m',projectId:'p'});
 assert.equal(result.latestRound.userInput?.text,'My question');assert.equal(result.latestRound.finalReply?.text,'Verified final reply');assert.equal(result.latestRound.complete,true);assert.equal(result.source,'synced_native_history');assert.equal(result.authoritative,false);assert.equal(result.nativeError,'HISTORY_UNSUPPORTED');
 assert.equal(f.db.get<{n:number}>('SELECT count(*) n FROM commands')?.n,0);assert.equal(f.db.get<{n:number}>('SELECT count(*) n FROM panel_voice_jobs')?.n,0);
 const panel=new PanelVoiceService(f.db,f.registry,new CoordinationService(f.db,f.config),f.progress,service);const call=panel.start(f.principal,'m',{});panel.state(call.voice_id,'active');
 const voice=await panel.history(f.principal,call.voice_id,{sessionId:f.session.logicalSessionId});assert.deepEqual(voice.items,result.items);
 await assert.rejects(panel.history({...f.principal,userId:'other'},call.voice_id,{sessionId:f.session.logicalSessionId}),{code:'PANEL_VOICE_OWNER'});
});
test('authorization, exact project/host/session, content policy and signed cursor enforce isolation',async t=>{
 const f=fixture();t.after(()=>f.db.close());dialogue(f);const service=new SessionHistoryService(f.db,f.registry);
 await assert.rejects(service.read(f.principal,{}),{code:'HISTORY_SESSION_REQUIRED'});
 await assert.rejects(service.read(f.principal,{sessionId:f.session.logicalSessionId,projectId:'wrong'}),{code:'HISTORY_TARGET_MISMATCH'});
 await assert.rejects(service.read({...f.principal,workspaceId:'other'},{sessionId:f.session.logicalSessionId}));
 const empty=f.registry.createSession(f.principal,'m','p','Empty','empty');assert.equal((await service.read(f.principal,{sessionId:empty.logicalSessionId})).items.length,0);
 f.db.run('UPDATE projects SET sync_content=0');await assert.rejects(service.read(f.principal,{sessionId:f.session.logicalSessionId}),{code:'HISTORY_CONTENT_DISABLED'});
});
test('offline, expired and deleted content are explicit and do not become an empty progress claim',async t=>{
 const f=fixture();t.after(()=>f.db.close());const ref=dialogue(f);const service=new SessionHistoryService(f.db,f.registry);
 f.db.run("UPDATE machines SET reachability='offline'");let result=await service.read(f.principal,{sessionId:f.session.logicalSessionId});assert.equal(result.nativeError,'HISTORY_HOST_OFFLINE');assert.equal(result.items.length,2);
 await assert.rejects(service.read(f.principal,{sessionId:f.session.logicalSessionId,source:'native'}),{code:'HISTORY_HOST_OFFLINE'});
 f.db.run("UPDATE content_blobs SET expires_at='2000-01-01' WHERE payload_ref=?",ref);result=await service.read(f.principal,{sessionId:f.session.logicalSessionId});assert.equal(result.latestRound.finalReply?.text,'');assert.deepEqual(result.unavailableReasons,['CONTENT_EXPIRED']);assert.equal(result.latestRound.complete,false);
 f.db.run("UPDATE content_blobs SET deleted_at='2000-01-01' WHERE payload_ref=?",ref);result=await service.read(f.principal,{sessionId:f.session.logicalSessionId});assert.deepEqual(result.unavailableReasons,['CONTENT_DELETED']);
});
test('full synced history pagination retains long message tails and scopes cursors to user/session/source',async t=>{
 const f=fixture();t.after(()=>f.db.close());const long='xyz'.repeat(18000);f.event('item.completed',{item:{id:'long',type:'agentMessage',phase:'final_answer',text:long}});
 for(let n=0;n<26;n++)f.event('item.completed',{item:{id:`i${n}`,type:'userMessage',content:[{type:'text',text:`Question ${n}`}]}});
 const service=new SessionHistoryService(f.db,f.registry);let result=await service.read(f.principal,{sessionId:f.session.logicalSessionId,source:'synced'});const first=result.nextCursor!;
 await assert.rejects(service.read({...f.principal,userId:'other'},{sessionId:f.session.logicalSessionId,cursor:first}),{code:'HISTORY_CURSOR_SCOPE'});
 await assert.rejects(service.read(f.principal,{sessionId:f.session.logicalSessionId,cursor:first,source:'native'}),{code:'HISTORY_CURSOR_SCOPE'});
 const chunks:string[]=[];let count=0;
 while(true){for(const item of result.items)if(item.id==='long')chunks.push(item.text);if(!result.nextCursor)break;result=await service.read(f.principal,{sessionId:f.session.logicalSessionId,cursor:result.nextCursor});assert.ok(++count<10);}
 assert.equal(chunks.join(''),long);
 f.db.run('UPDATE logical_sessions SET content_epoch=content_epoch+1');await assert.rejects(service.read(f.principal,{sessionId:f.session.logicalSessionId,cursor:first}),{code:'HISTORY_CURSOR_SCOPE'});
});
test('native reader validates identities and rechecks permissions after response without creating tasks',async t=>{
 const f=fixture();t.after(()=>f.db.close());f.db.run("UPDATE execution_segments SET native_thread_id='native'");
 const page={nativeThreadId:'native',turnId:'t',turnStatus:'completed',items:[{id:'u',turnId:'t',role:'user',text:'Q',phase:null},{id:'a',turnId:'t',role:'assistant',text:'A',phase:'final_answer'}],nextCursor:null,truncated:false};
 let calls=0;const service=new SessionHistoryService(f.db,f.registry,async(binding)=>{assert.equal(binding.sessionId,f.session.logicalSessionId);calls++;return page;});
 const result=await service.read(f.principal,{sessionId:f.session.logicalSessionId});assert.equal(result.source,'codex_app_server');assert.equal(result.latestRound.finalReply?.text,'A');assert.equal(result.authoritative,true);assert.equal(calls,1);
 const wrong=new SessionHistoryService(f.db,f.registry,async()=>({...page,nativeThreadId:'other'}));await assert.rejects(wrong.read(f.principal,{sessionId:f.session.logicalSessionId}),{code:'HISTORY_INVALID'});
 const revoked=new SessionHistoryService(f.db,f.registry,async()=>{f.db.run('UPDATE projects SET sync_content=0');return page;});await assert.rejects(revoked.read(f.principal,{sessionId:f.session.logicalSessionId}),{code:'HISTORY_TARGET_CHANGED'});
 assert.equal(f.db.get<{n:number}>('SELECT count(*) n FROM commands')?.n,0);
});
test('read broker correlates exact host/socket and rejects restart, disconnect and timeout',async()=>{
 const sent:Record<string,unknown>[]=[];let endpoint:HistoryEndpoint={key:{},generation:1,producerEpoch:'p',appServerEpoch:'a',supported:true,send:value=>{sent.push(value);return true;}};
 const broker=new SessionHistoryBroker(()=>endpoint,20);const binding={sessionId:'s',machineId:'m',projectId:'p',projectExternalId:'e',nativeThreadId:'t',executionSegmentId:'seg',contentEpoch:1};
 const pending=broker.read(binding,null);const id=sent[0]!.requestId as string;
 broker.receive('wrong',endpoint.key,{requestId:id,result:{wrong:true}});broker.receive('m',{}, {requestId:id,result:{wrong:true}});broker.receive('m',endpoint.key,{requestId:id,result:{correct:true}});assert.deepEqual(await pending,{correct:true});
 const changed=broker.read(binding,null);endpoint={...endpoint,appServerEpoch:'new'};broker.receive('m',endpoint.key,{requestId:sent[1]!.requestId as string,result:{}});await assert.rejects(changed,{code:'HISTORY_TARGET_CHANGED'});
 const closed=broker.read(binding,null);broker.disconnect('m',endpoint.key);await assert.rejects(closed,{code:'HISTORY_HOST_OFFLINE'});
 await assert.rejects(broker.read(binding,null),{code:'HISTORY_TIMEOUT'});broker.close();
});
test('deleted blobs containing JSON null and native rereads cannot resurrect hidden content',async t=>{
 const f=fixture();t.after(()=>f.db.close());const ref=dialogue(f);f.db.run("UPDATE execution_segments SET native_thread_id='native'");
 f.db.run("UPDATE content_blobs SET body_json='null',deleted_at='2000-01-01' WHERE payload_ref=?",ref);
 const service=new SessionHistoryService(f.db,f.registry,async()=>({nativeThreadId:'native',turnId:'turn-current',turnStatus:'completed',items:[{id:'a',turnId:'turn-current',role:'assistant',text:'Must not restore deleted text',phase:'final_answer'}],nextCursor:null,truncated:false}));
 const native=await service.read(f.principal,{sessionId:f.session.logicalSessionId});assert.equal(native.items[0]?.text,'');assert.deepEqual(native.unavailableReasons,['CONTENT_DELETED']);
 const synced=await service.read(f.principal,{sessionId:f.session.logicalSessionId,source:'synced'});assert.equal(synced.items.find(i=>i.id==='a')?.unavailableReason,'CONTENT_DELETED');
});

import {buildControlPlane} from './server-fixture.js';
test('authenticated HTTP history route uses the requested session and rejects anonymous or foreign users',async t=>{
 const config={...loadConfig({AUTH_MODE:'password',ADMIN_EMAIL:'history@example.test',ADMIN_PASSWORD:'fixture-password',PUBLIC_ORIGIN:'http://fixture.test',COOKIE_SECURE:'false',LOG_LEVEL:'silent'}),databasePath:':memory:'};
 const {app,db}=await buildControlPlane(config);t.after(()=>app.close());const auth=new AuthService(db,config);
 const login=auth.login('history@example.test','fixture-password','127.0.0.1','fixture');
 const principal=login.principal,at=new Date().toISOString();
 db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,reachability,compatibility,command_types_json,last_heartbeat_at,created_at,updated_at) VALUES('http-m',?,'key','http-fingerprint','Host','linux','24','x64','0.30.88','online','compatible','[]',?,?,?)`,principal.workspaceId,at,at,at);
 db.run("INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at) VALUES('http-p',?,'http-m','http-p','Demo','/fixture','hash',?,?)",principal.workspaceId,at,at);
 const registry=new RegistryService(db,config),session=registry.createSession(principal,'http-m','http-p','Empty','http-s');
 const url=`/api/sessions/${session.logicalSessionId}/conversation-history`;
 assert.equal((await app.inject({method:'GET',url})).statusCode,401);
 const cookie=`${config.cookieName}=${login.sessionToken}`;
 const result=await app.inject({method:'GET',url,headers:{cookie}});assert.equal(result.statusCode,200,result.body);assert.equal(result.headers['cache-control'],'no-store');assert.equal(result.json().sessionId,session.logicalSessionId);assert.equal(result.json().items.length,0);
 const wrong=await app.inject({method:'GET',url:url+'?projectId=other',headers:{cookie}});assert.equal(wrong.statusCode,404);assert.equal(wrong.json().error.code,'HISTORY_TARGET_MISMATCH');
 const guest=auth.loginVerifiedIdentity({id:'guest-identity',email:'guest@example.test'},'127.0.0.1','fixture');
 assert.equal((await app.inject({method:'GET',url,headers:{cookie:`${config.cookieName}=${guest.sessionToken}`}})).statusCode,404);
 assert.equal(db.get<{n:number}>('SELECT count(*) n FROM commands')?.n,0);
});

import {AppError} from '../src/errors.js';
test('failed native reads cannot fall back after content sharing is revoked',async t=>{
 const f=fixture();t.after(()=>f.db.close());dialogue(f);f.db.run("UPDATE execution_segments SET native_thread_id='native'");
 const service=new SessionHistoryService(f.db,f.registry,async()=>{f.db.run('UPDATE projects SET sync_content=0');throw new AppError(504,'HISTORY_TIMEOUT','fixture');});
 await assert.rejects(service.read(f.principal,{sessionId:f.session.logicalSessionId}),{code:'HISTORY_TARGET_CHANGED'});
});
test('incremental history is bounded, cursor ordered, single-copy, and rejects stale epochs or another workspace', t=>{
 const f=fixture();t.after(()=>f.db.close());dialogue(f);
 f.db.run('UPDATE logical_sessions SET next_session_seq=5 WHERE logical_session_id=?',f.session.logicalSessionId);
 const service=new CoordinationService(f.db,f.config);
 const options={afterSeq:1,limit:2,projectionEpoch:1,contentEpoch:1};
 const first=service.historyAfter(f.principal,f.session.logicalSessionId,options);
 assert.deepEqual((first.items as {sessionSeq:number}[]).map(e=>e.sessionSeq),[2,3]);
 assert.equal(first.nextAfterSeq,3);assert.equal(first.events,undefined);
 const second=service.historyAfter(f.principal,f.session.logicalSessionId,{...options,afterSeq:3});
 assert.deepEqual((second.items as {sessionSeq:number}[]).map(e=>e.sessionSeq),[4]);assert.equal(second.nextAfterSeq,null);
 const idle=service.historyAfter(f.principal,f.session.logicalSessionId,{...options,afterSeq:4});assert.deepEqual(idle.items,[]);
 assert.throws(()=>service.historyAfter(f.principal,f.session.logicalSessionId,{...options,contentEpoch:2}),{code:'CONTENT_EPOCH_CHANGED'});
 assert.throws(()=>service.historyAfter(f.principal,f.session.logicalSessionId,{...options,projectionEpoch:2}),{code:'PROJECTION_EPOCH_CHANGED'});
 assert.throws(()=>service.historyAfter({...f.principal,workspaceId:'other'},f.session.logicalSessionId,options),{code:'SESSION_NOT_FOUND'});
 assert.throws(()=>service.historyAfter(f.principal,f.session.logicalSessionId,{...options,afterSeq:50}),{code:'INVALID_CURSOR'});
});

test('turn conclusions survive history expiry, respect archive and clear, and backfill only final replies', t => {
  const f = fixture();
  t.after(() => f.db.close());
  const id = f.session.logicalSessionId;
  const page = (before?: string) => conclusionPage(f.db, f.principal, id, before);
  const reply = (turn: string, text: string, phase?: string) =>
    f.event('item.completed', {item: {type: 'agentMessage', text, phase}}, turn);
  const finish = (turn: string, status = 'completed') => f.event('turn.completed', {turn:{status}}, turn);
  reply('mixed','progress','commentary');
  reply('mixed','final','final_answer');
  reply('mixed','final','final_answer');
  finish('mixed');
  reply('acp','working');
  reply('acp','done');
  f.event('item.completed',{item:{id:'workspace-acp',type:'fileChange',source:'workspace_snapshot'}},'acp');
  finish('acp');
  reply('unfinished','waiting');
  reply('failed','not done');
  finish('failed','interrupted');
  reply('tool-last','will check');
  f.event('item.completed',{item:{type:'commandExecution',text:'private output'}},'tool-last');
  finish('tool-last');
  reply('comment','checking','commentary');
  finish('comment');
  const expired = reply('expired','expired','final_answer');
  f.db.run("UPDATE content_blobs SET expires_at='2000-01-01' WHERE payload_ref=?",expired);
  f.db.run('UPDATE logical_sessions SET next_session_seq=300 WHERE logical_session_id=?',id);
  f.db.sqlite.exec(SEED_CONCLUSION_BACKFILL);
  assert.equal(page().backfilling,true);
  while(backfillConclusions(f.db)) { /* process the same bounded slices used at startup */ }
  assert.equal(page().backfilling,false);
  const bodies = () => page().items.map(entry => entry.body);
  assert.deepEqual(bodies(), ['done','final']);
  const coordination = new CoordinationService(f.db,f.config);
  f.db.run("UPDATE content_blobs SET expires_at='2000-01-01'");
  assert.ok(coordination.purgeExpiredContent()>0);
  assert.deepEqual(bodies(), ['done','final']);
  assert.throws(()=>conclusionPage(f.db,{...f.principal,workspaceId:'other'},id,undefined),{code:'RESOURCE_NOT_FOUND'});
  f.db.run('UPDATE projects SET sync_content=0');
  assert.throws(()=>page(),{code:'HISTORY_CONTENT_DISABLED'});
  f.db.run('UPDATE projects SET sync_content=1');
  f.db.run("INSERT INTO panel_resource_states(workspace_id,kind,resource_id,archived_at,actor_user_id,updated_at) VALUES(?,'session',?,?,?,?)",
    f.principal.workspaceId,id,'2026-11-19',f.principal.userId,'2026-11-19');
  assert.throws(()=>page(),{code:'PANEL_RESOURCE_ARCHIVED'});
  f.db.run('UPDATE panel_resource_states SET archived_at=NULL');
  assert.deepEqual(bodies(), ['done','final']);
  coordination.deleteSessionContent(f.principal,id);
  assert.deepEqual(bodies(), []);
});

test('conclusions paginate by native reply time with sequence as a stable tie-breaker', t => {
  const f = fixture();
  t.after(() => f.db.close());
  const id = f.session.logicalSessionId;
  for(let i=1;i<=14;i++) f.event('item.completed',{item:{type:'agentMessage',phase:'final_answer',text:String(i)}},'turn-'+i);
  f.db.run("UPDATE durable_events SET occurred_at='2000-01-01T12:00:00+08:00' WHERE session_seq=14");
  f.db.run('UPDATE logical_sessions SET next_session_seq=15');
  f.db.sqlite.exec(SEED_CONCLUSION_BACKFILL);
  assert.ok(backfillConclusions(f.db));
  const first = conclusionPage(f.db,f.principal,id,undefined);
  const second = conclusionPage(f.db,f.principal,id,first.next);
  assert.equal(first.items.length,10);
  assert.deepEqual([...first.items,...second.items].map(item=>Number(item.body)),[13,12,11,10,9,8,7,6,5,4,3,2,1,14]);
  assert.equal(second.items.at(-1)?.at,'2000-01-01T04:00:00.000Z');
  assert.equal(second.next,null);
});

test("favoriting preserves retained and newly synced history across cleanup until unfavorited", async t => {
  const {setSessionFavorite, FAVORITE_EXPIRY} = await import("../src/session-favorites.js");
  const f = fixture();
  t.after(() => f.db.close());
  const id = f.session.logicalSessionId;
  dialogue(f);
  f.db.run("UPDATE content_blobs SET expires_at=?", new Date(Date.now()+86400000).toISOString());
  const now = new Date().toISOString();
  f.db.run(`INSERT INTO agent_connections(connection_id,machine_id,transport_generation,producer_epoch,app_server_epoch,connected_at,hello_at)
    VALUES('c','m',1,'producer','app',?,?)`, now, now);
  f.db.run("UPDATE logical_sessions SET next_session_seq=5");
  const service = new CoordinationService(f.db, f.config);
  setSessionFavorite(f.db, f.principal.workspaceId, id, true);
  const payload = {item:{id:"later",type:"agentMessage",text:"Retain this reply"}};
  const appended = service.appendEvent({connectionId:"c",machineId:"m",workspaceId:f.principal.workspaceId,transportGeneration:1,publicKey:"key"}, {
    eventId:"favorite-history",logicalSessionId:id,executionSegmentId:f.session.executionSegmentId,projectId:"p",
    nativeThreadId:"native",producerEpoch:"producer",appServerEpoch:"app",hostSeq:1,type:"item.completed",schemaVersion:"1.0",
    occurredAt: "2020-01-01T00:00:00.000Z",payload,payloadHash:payloadHash(payload)});
  assert.ok(appended.ok);
  assert.equal(appended.event.payloadState, "present");
  assert.equal(f.db.get<{n:number}>("SELECT count(*) AS n FROM content_blobs WHERE expires_at=?", FAVORITE_EXPIRY)?.n, 5);
  const later = new Date(Date.now()+365*86400000).toISOString();
  assert.equal(service.purgeExpiredContent(later), 0);
  assert.equal(f.registry.getSession(f.principal,id).favoriteKind,"main");
  setSessionFavorite(f.db, f.principal.workspaceId, id, false);
  assert.equal(service.purgeExpiredContent(later), 5);
});

test("listSessionsPage and HTTP /api/sessions filter by favorite and managed with isolated cursors", async t => {
  const { setSessionFavorite } = await import("../src/session-favorites.js");
  const config = {
    ...loadConfig({
      AUTH_MODE: "password",
      ADMIN_EMAIL: "filters@example.test",
      ADMIN_PASSWORD: "fixture-password",
      PUBLIC_ORIGIN: "http://fixture.test",
      COOKIE_SECURE: "false",
      LOG_LEVEL: "silent",
    }),
    databasePath: ":memory:",
  };
  const { app, db } = await buildControlPlane(config);
  t.after(() => app.close());
  const auth = new AuthService(db, config);
  const login = auth.login("filters@example.test", "fixture-password", "127.0.0.1", "fixture");
  const principal = login.principal;
  const at = new Date().toISOString();
  db.run(
    `INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,reachability,compatibility,command_types_json,last_heartbeat_at,created_at,updated_at)
     VALUES('filter-m',?,'key','filter-fp','Host','linux','24','x64','0.30.88','online','compatible','[]',?,?,?)`,
    principal.workspaceId, at, at, at,
  );
  db.run(
    "INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at) VALUES('filter-p',?,'filter-m','filter-p','Demo','/fixture','hash',?,?)",
    principal.workspaceId, at, at,
  );
  const registry = new RegistryService(db, config);
  const managedFav = registry.createSession(principal, "filter-m", "filter-p", "Managed Favorite", "s-1");
  const unmanagedFav = registry.createSession(principal, "filter-m", "filter-p", "Unmanaged Favorite", "s-2");
  const managedOnly = registry.createSession(principal, "filter-m", "filter-p", "Managed Only", "s-3");
  const unmanagedOnly = registry.createSession(principal, "filter-m", "filter-p", "Unmanaged Only", "s-4");
  setSessionFavorite(db, principal.workspaceId, managedFav.logicalSessionId, true);
  setSessionFavorite(db, principal.workspaceId, unmanagedFav.logicalSessionId, true);
  db.run("UPDATE logical_sessions SET managed=0 WHERE logical_session_id IN (?,?)", unmanagedFav.logicalSessionId, unmanagedOnly.logicalSessionId);
  db.run("UPDATE logical_sessions SET updated_at='2026-12-01T00:00:04.000Z' WHERE logical_session_id=?", managedFav.logicalSessionId);
  db.run("UPDATE logical_sessions SET updated_at='2026-12-01T00:00:03.000Z' WHERE logical_session_id=?", unmanagedFav.logicalSessionId);
  db.run("UPDATE logical_sessions SET updated_at='2026-12-01T00:00:02.000Z' WHERE logical_session_id=?", managedOnly.logicalSessionId);
  db.run("UPDATE logical_sessions SET updated_at='2026-12-01T00:00:01.000Z' WHERE logical_session_id=?", unmanagedOnly.logicalSessionId);

  const favPage1 = registry.listSessionsPage(principal, { projectId: "filter-p", favorite: true, limit: 1 });
  assert.equal(favPage1.total, 2);
  assert.deepEqual(favPage1.items.map(item => item.logicalSessionId), [managedFav.logicalSessionId]);
  assert.ok(favPage1.nextCursor);
  const favPage2 = registry.listSessionsPage(principal, { projectId: "filter-p", favorite: true, limit: 1, cursor: favPage1.nextCursor! });
  assert.equal(favPage2.total, 2);
  assert.deepEqual(favPage2.items.map(item => item.logicalSessionId), [unmanagedFav.logicalSessionId]);
  assert.equal(favPage2.nextCursor, null);
  assert.throws(
    () => registry.listSessionsPage(principal, { projectId: "filter-p", limit: 1, cursor: favPage1.nextCursor! }),
    { code: "INVALID_CURSOR" },
  );
  assert.throws(
    () => registry.listSessionsPage(principal, { projectId: "filter-p", favorite: false, limit: 1, cursor: favPage1.nextCursor! }),
    { code: "INVALID_CURSOR" },
  );

  const nonFav = registry.listSessionsPage(principal, { projectId: "filter-p", favorite: false, limit: 10 });
  assert.equal(nonFav.total, 2);
  assert.deepEqual(nonFav.items.map(item => item.logicalSessionId), [managedOnly.logicalSessionId, unmanagedOnly.logicalSessionId]);

  const managed = registry.listSessionsPage(principal, { projectId: "filter-p", managed: true, limit: 10 });
  assert.equal(managed.total, 2);
  assert.deepEqual(managed.items.map(item => item.logicalSessionId), [managedFav.logicalSessionId, managedOnly.logicalSessionId]);

  const cookie = `${config.cookieName}=${login.sessionToken}`;
  const favHttp = await app.inject({ method: "GET", url: "/api/sessions?projectId=filter-p&favorite=true&compact=1", headers: { cookie } });
  assert.equal(favHttp.statusCode, 200, favHttp.body);
  assert.equal(favHttp.json().total, 2);
  assert.deepEqual(
    favHttp.json().items.map((item: { logicalSessionId: string }) => item.logicalSessionId),
    [managedFav.logicalSessionId, unmanagedFav.logicalSessionId],
  );

  const combinedHttp = await app.inject({ method: "GET", url: "/api/sessions?projectId=filter-p&favorite=false&managed=true&compact=1", headers: { cookie } });
  assert.equal(combinedHttp.statusCode, 200, combinedHttp.body);
  assert.equal(combinedHttp.json().total, 1);
  assert.deepEqual(
    combinedHttp.json().items.map((item: { logicalSessionId: string }) => item.logicalSessionId),
    [managedOnly.logicalSessionId],
  );

  const invalidHttp = await app.inject({ method: "GET", url: "/api/sessions?favorite=invalid", headers: { cookie } });
  assert.equal(invalidHttp.statusCode, 400);
  assert.equal(invalidHttp.json().error.code, "INVALID_FILTER");
});

test('replay batches bodies across page boundaries without exposing expired or deleted payloads', t => {
  const f = fixture();
  t.after(() => f.db.close());
  const service = new CoordinationService(f.db, f.config);
  const id = f.session.logicalSessionId;
  f.db.transaction(() => {
    for (let i = 1; i <= 134; i++) f.event('item.completed', { text: String(i) });
    f.db.run("UPDATE content_blobs SET expires_at='2000-01-01' WHERE payload_ref='blob-69'");
    f.db.run("UPDATE content_blobs SET deleted_at='2000-01-01' WHERE payload_ref='blob-70'");
  });
  const reads = t.mock.method(f.db.sqlite, 'prepare');
  const events = service.replayEvents(f.principal, id, 5, 1);
  assert.equal(reads.mock.calls.filter(call => call.arguments[0].includes('b.body_json')).length, 3);
  assert.deepEqual(events.map(event => event.sessionSeq), Array.from({length:129}, (_,i) => i + 6));
  for (const row of events.slice(63,65)) {
    assert.equal(row.payloadState, 'deleted');
    assert.equal('payload' in row, false);
  }
  assert.deepEqual(events.at(-1)?.payload, {text:'134'});
  assert.deepEqual(service.replayEvents(f.principal, id, 134), []);
  assert.throws(() => service.replayEvents(f.principal, id, 5, 2), {code:'PROJECTION_EPOCH_CHANGED'});
});

test('idle maintenance avoids write transactions and still collects orphan images and expired audit', t => {
  const f = fixture();
  t.after(() => f.db.close());
  const service = new CoordinationService(f.db, f.config);
  const operations = new MaintenanceService(f.db);
  const writes = t.mock.method(f.db,'run');
  const transactions = t.mock.method(f.db,'transaction');
  f.db.expireTransientState();
  assert.deepEqual(operations.offers('m'), []);
  assert.equal(service.expireUndispatchedCommands(), 0);
  assert.equal(service.purgeExpiredContent(), 0);
  assert.equal(service.purgeExpiredAudit(), 0);
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(transactions.mock.callCount(), 0);

  f.db.run("INSERT INTO cloud_images(machine_id,image_hash,data_url,size_bytes,created_at) VALUES('m','hash','data',4,?)", new Date().toISOString());
  f.db.run("INSERT INTO cloud_image_refs VALUES('command','missing','m','hash')");
  service.purgeExpiredContent();
  assert.equal(f.db.get("SELECT 1 FROM cloud_images WHERE data_url IS NOT NULL"), undefined);
  assert.equal(f.db.get("SELECT 1 FROM cloud_image_refs"), undefined);
  f.db.audit({workspaceId:f.principal.workspaceId, action:'test.expiry'});
  assert.ok(service.purgeExpiredAudit('2099-01-01') > 0);
});

test('retention batches preserve deletion epochs and roll back every page on failure', t => {
  const f = fixture();
  t.after(() => f.db.close());
  const service = new CoordinationService(f.db, f.config);
  const id = f.session.logicalSessionId;
  f.db.transaction(() => {
    for (let i = 0; i < 260; i++) f.event('item.completed', {text:'expired'});
    f.db.run("UPDATE content_blobs SET expires_at='2000-01-01'");
    f.db.run("UPDATE durable_events SET content_epoch=8 WHERE event_id='event-1'");
    f.event('item.completed', {text:'retained'});
  });
  const run = f.db.run.bind(f.db);
  let pages = 0;
  const fail = t.mock.method(f.db, 'run', (sql: string, ...args: import('node:sqlite').SQLInputValue[]) => {
    if (sql.includes('INSERT INTO content_tombstones') && ++pages === 2) throw new Error('second batch failed');
    return run(sql,...args);
  });
  assert.throws(() => service.purgeExpiredContent(), /second batch failed/);
  fail.mock.restore();
  assert.equal(f.db.get("SELECT 1 FROM content_tombstones"), undefined);
  assert.equal(f.db.get("SELECT 1 FROM content_blobs WHERE deleted_at IS NOT NULL"), undefined);
  assert.equal(f.db.get("SELECT 1 FROM durable_events WHERE payload_ref IS NULL"), undefined);
  assert.equal(service.purgeExpiredContent(undefined, 258), 258);
  assert.equal(service.purgeExpiredContent(), 2);
  assert.equal(service.purgeExpiredContent(), 0);
  assert.equal(f.db.get<{n:number}>("SELECT count(*) AS n FROM content_tombstones WHERE reason='expired' AND tombstone_content_epoch=deleted_content_epoch+1")?.n, 260);
  assert.equal(f.db.get<{content_epoch:number}>("SELECT content_epoch FROM durable_events WHERE event_id='event-1'")?.content_epoch, 9);
  f.db.run("UPDATE logical_sessions SET content_epoch=5 WHERE logical_session_id=?",id);
  assert.equal(service.deleteSessionContent(f.principal,id).deletedEvents,1);
  assert.equal(f.db.get<{n:number}>("SELECT tombstone_content_epoch AS n FROM content_tombstones WHERE reason='user_deleted'")?.n,6);
});
