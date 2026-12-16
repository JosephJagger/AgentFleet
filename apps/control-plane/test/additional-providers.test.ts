import {DevinPreferencesService} from '../src/devin-preferences.js';
import {AntigravityPreferencesService} from '../src/antigravity-preferences.js';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {ControlPlaneDatabase} from './database-fixture.js';
import {loadConfig} from '../src/config.js';
import {AuthService} from '../src/auth.js';
import {RegistryService} from '../src/registry.js';
import {CoordinationService} from '../src/coordination.js';
import {payloadHash} from '../src/crypto.js';
import {FileTransfers} from '../src/file-transfers.js';
import {GrokPreferencesService} from '../src/grok-preferences.js';
import {sessionActions} from '../src/capabilities.js';
import {ACP_PROVIDER_IDS,ACTIVE_ACP_PROVIDER_IDS,unavailableCapabilities} from '../src/provider-catalog.js';
const ready={installed:true,version:'fixture-1.0.0',state:'ready',checkedAt:new Date().toISOString(),capabilities:{...unavailableCapabilities(),create:true,prompt:true,resume:true,history:true,approval:true,input:true,cancel:true}};
function fixture(path=':memory:'){
 const config={...loadConfig({AUTH_MODE:'password',ADMIN_EMAIL:'acp@example.test',ADMIN_PASSWORD:'provider-fixture-password',PUBLIC_ORIGIN:'http://provider.test',COOKIE_SECURE:'false',LOG_LEVEL:'silent'}),databasePath:':memory:'};
 const db=new ControlPlaneDatabase(path);const {workspaceId}=db.bootstrap(config);const principal=new AuthService(db,config).servicePrincipal('additional-providers');
 const at=new Date().toISOString();
 db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,reachability,compatibility,command_types_json,last_heartbeat_at,created_at,updated_at) VALUES('m',?,'key','fingerprint','Synthetic host','linux','24','x64','0.30.107','online','compatible','["turn.start","turn.queue","thread.claim","thread.release","turn.cancel","turn.steer","codex.manage","approval.decide_once","input.respond"]',?,?,?)`,workspaceId,at,at,at);
 const registry=new RegistryService(db,config),coordination=new CoordinationService(db,config);
 registry.updateDiscovery('m',{state:'ready',agentRuntimes:Object.fromEntries(ACP_PROVIDER_IDS.map(p=>[p,ready]))});
 for(const provider of ACP_PROVIDER_IDS)db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at,provider) VALUES(?,?,'m',?,?,?,?,?,?,?)`,provider,workspaceId,provider,provider,`/fixture/${provider}`,provider,at,at,provider);
 return {db,registry,coordination,principal};
}
test('ACP providers survive storage and discovery without becoming Codex',t=>{
 const f=fixture();t.after(()=>f.db.close());
 for(const provider of ACTIVE_ACP_PROVIDER_IDS){
  const s=f.registry.createSession(f.principal,'m',provider,undefined,`new-${provider}`);
  assert.equal(f.registry.getSession(f.principal,s.logicalSessionId).provider,provider);
  const actions=sessionActions(f.db,s.logicalSessionId,f.principal.clientSessionId);
  assert.equal(actions.start.allowed,true);assert.equal(actions.steer.allowed,false);assert.equal(actions.manage.allowed,false);
  const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
  const input={type:'turn.start' as const,controlLeaseId:lease.leaseId,clientMutationId:`start-${provider}`,payload:{prompt:'Synthetic task'},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}};
  f.coordination.createCommand(f.principal,s.logicalSessionId,input);
  assert.equal(f.coordination.createCommand(f.principal,s.logicalSessionId,input).duplicate,true);
  const command=f.db.get<{payload_json:string}>("SELECT payload_json FROM commands WHERE client_mutation_id=?",`start-${provider}`);
  assert.equal(JSON.parse(command!.payload_json).settings,undefined,'Codex preferences must never be injected');
 }
 assert.equal(f.db.all('PRAGMA foreign_key_check').length,0);
 assert.throws(()=>f.db.run("UPDATE projects SET provider='copilot'"));
});
test('unverified native capability and unsupported input never reach a task',t=>{
 const f=fixture();t.after(()=>f.db.close());const s=f.registry.createSession(f.principal,'m','qwen',undefined,'new-qwen-test');
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 const input={type:'turn.start' as const,controlLeaseId:lease.leaseId,clientMutationId:'invalid-start',payload:{prompt:'Synthetic',settings:{model:'codex'}},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}};
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,input),{code:'AGENT_INPUT_UNSUPPORTED'});
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{qwen:{...ready,state:'unverified'}}});
 assert.equal(sessionActions(f.db,s.logicalSessionId,f.principal.clientSessionId).start.allowed,false);
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,{...input,payload:{prompt:'Synthetic'}}),{code:'AGENT_CAPABILITY_UNAVAILABLE'});
 assert.equal(f.db.get<{n:number}>('SELECT count(*) AS n FROM commands')?.n,0);
});

test('independent provider readiness cannot make Codex writable on an incompatible host',t=>{
 const f=fixture();t.after(()=>f.db.close());f.db.run("UPDATE machines SET compatibility='incompatible',runtime_read_only=1");
 const s=f.registry.createSession(f.principal,'m','kimi',undefined,'independent-kimi');
 assert.equal(sessionActions(f.db,s.logicalSessionId,f.principal.clientSessionId).start.allowed,true);
 f.db.run("UPDATE projects SET provider='codex' WHERE project_id='kimi'");
 assert.equal(sessionActions(f.db,s.logicalSessionId,f.principal.clientSessionId).start.allowed,false);
 assert.equal(f.db.get<{compatibility:string}>('SELECT compatibility FROM machines')?.compatibility,'incompatible');
});


test('schema 60 migration preserves project IDs, sessions, references and reopens safely',t=>{
 const dir=mkdtempSync(join(tmpdir(),'providers-migration-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'synthetic.sqlite');const f=fixture(path);
 f.db.run("UPDATE projects SET provider='codex'");const session=f.registry.createSession(f.principal,'m','qwen','Retained synthetic history','before-migration');
 const original=f.db.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='table' AND name='projects'")!.sql;
 const indexes=f.db.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='projects' AND type IN ('index','trigger') AND sql IS NOT NULL");
 f.db.sqlite.exec('PRAGMA foreign_keys=OFF');
 f.db.transaction(()=>{
  f.db.sqlite.exec(original.replace(/CREATE TABLE ["`]?projects["`]?/i,'CREATE TABLE projects_v60').replace("'codex','claude','qwen','kimi','cursor','codebuddy','grok','antigravity','devin'","'codex','claude'"));
  f.db.sqlite.exec('INSERT INTO projects_v60 SELECT * FROM projects;DROP TABLE projects;ALTER TABLE projects_v60 RENAME TO projects');
  for(const index of indexes)f.db.sqlite.exec(index.sql);f.db.sqlite.exec('PRAGMA user_version=60');
 });f.db.close();
 let upgraded=new ControlPlaneDatabase(path);
 assert.equal(upgraded.get<{n:number}>('SELECT count(*) AS n FROM projects')?.n,ACP_PROVIDER_IDS.length);
 assert.equal(upgraded.get<{title:string}>('SELECT title FROM logical_sessions WHERE logical_session_id=?',session.logicalSessionId)?.title,'Retained synthetic history');
 assert.deepEqual(upgraded.all('PRAGMA foreign_key_check'),[]);
 upgraded.run("UPDATE projects SET provider='qwen' WHERE project_id='qwen'");upgraded.close();upgraded=new ControlPlaneDatabase(path);
 assert.equal(upgraded.get<{provider:string}>("SELECT provider FROM projects WHERE project_id='qwen'")?.provider,'qwen');upgraded.close();
});

test('schema 61 runtime-operation migration preserves existing receipts and indexes',t=>{
 const dir=mkdtempSync(join(tmpdir(),'provider-management-migration-'));const path=join(dir,'db.sqlite');const f=fixture(path);t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const at=new Date().toISOString();
 f.db.run(`INSERT INTO machine_operations(operation_id,machine_id,workspace_id,actor_client_session_id,client_mutation_id,type,state,created_at,updated_at,expires_at,result_json) VALUES('old-operation','m',?,?,'unique-mutation','catalog.refresh','succeeded',?,?,?,?)`,f.principal.workspaceId,f.principal.clientSessionId,at,at,at,JSON.stringify({kept:true}));
 const schema=f.db.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE name='machine_operations'")!.sql;const indexes=f.db.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='machine_operations' AND type='index' AND sql IS NOT NULL");
 f.db.transaction(()=>{f.db.sqlite.exec('ALTER TABLE machine_operations RENAME TO old_ops');f.db.sqlite.exec(schema.replace(",'provider.runtime'",''));f.db.sqlite.exec('INSERT INTO machine_operations SELECT * FROM old_ops; DROP TABLE old_ops');for(const index of indexes)f.db.sqlite.exec(index.sql);f.db.sqlite.exec('PRAGMA user_version=61');});f.db.close();
 const upgraded=new ControlPlaneDatabase(path);t.after(()=>upgraded.close());assert.equal(upgraded.get<{user_version:number}>('PRAGMA user_version')?.user_version,76);
 assert.equal(upgraded.get<{result_json:string}>("SELECT result_json FROM machine_operations WHERE operation_id='old-operation'")?.result_json,JSON.stringify({kept:true}));
 assert.ok(upgraded.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE name='machine_operations'")?.sql.includes("'provider.runtime'"));assert.equal(upgraded.all('PRAGMA foreign_key_check').length,0);
 for(const index of indexes)assert.ok(upgraded.get('SELECT 1 FROM sqlite_master WHERE sql=?',index.sql));
});

test('saved Grok settings inject only after the host can apply them',t=>{
 const f=fixture();t.after(()=>f.db.close());
 const preferences=new GrokPreferencesService(f.db);
 const idle=f.registry.createSession(f.principal,'m','grok',undefined,'grok-inactive-session');
 assert.throws(()=>preferences.write(f.principal,idle.logicalSessionId,{settings:{permissionMode:'default'},revision:0}),{code:'GROK_AGENT_UPDATE_REQUIRED'});
 f.db.run("UPDATE machines SET agent_version='0.30.117' WHERE machine_id='m'");
 assert.throws(()=>preferences.write(f.principal,idle.logicalSessionId,{settings:{permissionMode:'default'},revision:0}),{code:'GROK_PERMISSION_UNAVAILABLE'});
 f.db.run("UPDATE machines SET discovery_json=json_set(discovery_json,'$.agentRuntimes.grok.nativeManagement',json('true'),'$.agentRuntimes.grok.grokControls',json('{\"permissionSync\":true}')) WHERE machine_id='m'");
 assert.deepEqual(preferences.write(f.principal,idle.logicalSessionId,{settings:{permissionMode:'default'},revision:0}).settings,{permissionMode:'default'});
 const lease=f.coordination.acquireLease(f.principal,idle.logicalSessionId);
 f.coordination.createCommand(f.principal,idle.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:'start-grok-off',payload:{prompt:'Inactive settings stay native'},precondition:{executionSegmentId:idle.executionSegmentId,threadControlVersion:idle.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:idle.projectLeaseVersion}});
 const stored=(mutation:string)=>JSON.parse(f.db.get<{body_json:string}>('SELECT cc.body_json FROM commands c JOIN command_contents cc USING(command_id) WHERE c.client_mutation_id=?',mutation)!.body_json).settings;
 assert.deepEqual(stored('start-grok-off'),{permissionMode:'default'});
 f.db.run("UPDATE machines SET discovery_json=json_set(discovery_json,'$.agentRuntimes.grok.nativeManagement',json('true'),'$.agentRuntimes.grok.grokControls',json('{\"planMode\":true,\"permissionSync\":true}')) WHERE machine_id='m'");
 const at=new Date().toISOString();
 f.db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at,provider) VALUES('grok-2',?,'m','grok-2','grok-2','/fixture/grok-2','grok-2-hash',?,?,'grok')`,f.principal.workspaceId,at,at);
 const active=f.registry.createSession(f.principal,'m','grok-2',undefined,'grok-active-session');
 preferences.write(f.principal,active.logicalSessionId,{settings:{model:'grok-4.6',permissionMode:'always',mode:'plan'},revision:0});
 const activeLease=f.coordination.acquireLease(f.principal,active.logicalSessionId);
 f.coordination.createCommand(f.principal,active.logicalSessionId,{type:'turn.start',controlLeaseId:activeLease.leaseId,clientMutationId:'start-grok-on',payload:{prompt:'Apply saved settings'},precondition:{executionSegmentId:active.executionSegmentId,threadControlVersion:active.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:active.projectLeaseVersion}});
 assert.deepEqual(stored('start-grok-on'),{model:'grok-4.6',permissionMode:'always',mode:'plan'});
});

test('provider policy heartbeat preserves newest revision without exposing arbitrary host fields',t=>{
 const f=fixture();t.after(()=>f.db.close());f.registry.updateDiscovery('m',{state:'ready',managedEligibilitySupport:true,managedEligibility:{claude:{state:'ready',checkedAt:'2026-10-01T00:00:00Z',email:'private',token:'secret'},grok:{state:'unknown',checkedAt:'2026-10-01T00:00:00Z'},evil:{state:'ready',checkedAt:'2026-10-01T00:00:00Z'}},providerRuntimePolicy:{revision:7,mode:'auto',phase:'waiting_idle',stableVersion:'2.1.292',token:'secret',binaryPath:'/private/claude'}});
 const discovery=JSON.parse(f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json);
 assert.equal(discovery.managedEligibilitySupport,true);assert.deepEqual(discovery.managedEligibility,{claude:{state:'ready',checkedAt:'2026-10-01T00:00:00Z'}});
 assert.deepEqual(discovery.providerRuntimePolicy,{revision:7,mode:'auto',phase:'waiting_idle',stableVersion:'2.1.292'});
 f.registry.updateDiscovery('m',{state:'ready',providerRuntimePolicy:{revision:-1,mode:'evil'}});assert.equal(JSON.parse(f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json).providerRuntimePolicy,undefined);
});

const imageFixture='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
for(const provider of [...ACTIVE_ACP_PROVIDER_IDS,'claude'] as const)test(`${provider}: image-only command uses its own capability at admission and dispatch`,t=>{
 const f=fixture();t.after(()=>f.db.close());
 if(provider==='claude'){f.db.run("UPDATE projects SET provider='claude' WHERE project_id='qwen'");f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{claude:{installed:true,version:'2.1.296'}}});}
 else f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{[provider]:{...ready,capabilities:{...ready.capabilities,images:true}}}});
 const s=f.registry.createSession(f.principal,'m',provider==='claude'?'qwen':provider,undefined,`image-${provider}`);
 assert.equal(f.registry.getSession(f.principal,s.logicalSessionId).imageInputSupported,true);
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 const input={type:'turn.start' as const,controlLeaseId:lease.leaseId,clientMutationId:`image-start-${provider}`,payload:{prompt:'',images:[imageFixture]},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}};
 const created=f.coordination.createCommand(f.principal,s.logicalSessionId,input);
 assert.equal(f.coordination.createCommand(f.principal,s.logicalSessionId,input).duplicate,true);
 assert.equal(f.db.get<{n:number}>('SELECT count(*) AS n FROM commands')?.n,1);
 const commandId=String(created.command.commandId);
 const target={machineId:'m',transportGeneration:1,producerEpoch:'image-epoch',appServerEpoch:'image-app'};
 assert.ok(f.coordination.createDispatchAttempt(commandId,target),'Codex image catalog is absent but this provider supports images');
});
for(const provider of ACTIVE_ACP_PROVIDER_IDS)test(`${provider}: missing images capability refuses input and capability loss invalidates queued delivery`,t=>{
 const f=fixture();t.after(()=>f.db.close());
 const s=f.registry.createSession(f.principal,'m',provider,undefined,`image-loss-${provider}`);
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 const input={type:'turn.start' as const,controlLeaseId:lease.leaseId,clientMutationId:`image-loss-${provider}`,payload:{prompt:'Synthetic image',images:[imageFixture]},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}};
 assert.equal(f.registry.getSession(f.principal,s.logicalSessionId).imageInputSupported,false);
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,input),{code:'AGENT_IMAGE_UNSUPPORTED'});
 assert.equal(f.db.get<{n:number}>('SELECT count(*) AS n FROM commands')?.n,0);
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{[provider]:{...ready,capabilities:{...ready.capabilities,images:true}}}});
 const created=f.coordination.createCommand(f.principal,s.logicalSessionId,input);
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{[provider]:ready}});
 const commandId=String(created.command.commandId);
 assert.equal(f.coordination.createDispatchAttempt(commandId,{machineId:'m',transportGeneration:1,producerEpoch:'image-epoch',appServerEpoch:'image-app'}),null);
 assert.equal(f.coordination.getCommand(f.principal,commandId).state,'invalidated');
});

test('Grok discovery supplies a bounded native catalog to an empty session without exposing metadata',t=>{
 const f=fixture();t.after(()=>f.db.close());
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{grok:{...ready,models:[{id:'grok-native',name:'Native',efforts:['low','high'],secret:'must not travel'},{id:'invalid model',efforts:['low']}]}}});
 const s=f.registry.createSession(f.principal,'m','grok',undefined,'catalog-draft');
 const prefs=new GrokPreferencesService(f.db).read(f.principal,s.logicalSessionId);
 assert.deepEqual(prefs.models,[{id:'grok-native',name:'Native',efforts:['low','high']}]);
 assert.deepEqual(prefs.options.find(o=>o.id==='model')?.values,['grok-native']);
 assert.equal(f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json.includes('must not travel'),false);
 assert.equal(f.db.get<{n:number}>("SELECT count(*) AS n FROM commands")!.n,0);
});

test('Grok discovery retains only validated quota fields and drops raw billing data',t=>{
 const f=fixture();t.after(()=>f.db.close());
 const quota={observedAt:new Date().toISOString(),windows:[{bucket:'grok',window:'primary',usedPercent:4,remainingPercent:96,windowMinutes:10080,resetsAt:Math.floor(Date.now()/1000)+86400}],accessToken:'never-store',history:['never-store']};
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{grok:{...ready,quota,billing:{token:'never-store'}}}});
 const json=f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json;
 assert.equal(JSON.parse(json).agentRuntimes.grok.quota.windows[0].remainingPercent,96);
 assert.equal(json.includes('never-store'),false);
});


for(const provider of ['grok','claude','antigravity'] as const)test(`${provider} append requires explicit support, exact active turn and deduplicates commands`,t=>{
 const f=fixture();t.after(()=>f.db.close());
 if(provider==='claude'){f.db.run("UPDATE projects SET provider='claude' WHERE project_id='grok'");f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{claude:{installed:true,version:'2.1.296'}}});}
 const s=f.registry.createSession(f.principal,'m',provider==='claude'?'grok':provider,'Native append test','steer-test');
 const nativeId=provider==='claude'?'claude_original':`acp_${provider}_original`;
 f.db.run("UPDATE logical_sessions SET active_turn_id='active-turn',execution_state='running' WHERE logical_session_id=?",s.logicalSessionId);
 f.db.run("UPDATE execution_segments SET native_thread_id=? WHERE logical_session_id=?",nativeId,s.logicalSessionId);
 const input={type:'turn.steer' as const,clientMutationId:'append-once',payload:{prompt:'Supplement the current task'},precondition:{nativeTurnId:'active-turn',turnControlVersion:s.turnControlVersion}};
 assert.equal(sessionActions(f.db,s.logicalSessionId,f.principal.clientSessionId).steer.allowed,false);
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,input),{code:'AGENT_CAPABILITY_UNAVAILABLE'});
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{[provider]:provider==='claude'?{installed:true,version:'2.1.296',steerSupported:true}:{...ready,capabilities:{...ready.capabilities,steer:true}}}});
 assert.equal(sessionActions(f.db,s.logicalSessionId,f.principal.clientSessionId).steer.allowed,true);
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,{...input,clientMutationId:'stale-append-request',precondition:{...input.precondition,nativeTurnId:'old'}}),{code:'ACTIVE_TURN_CONFLICT'});
 f.coordination.createCommand(f.principal,s.logicalSessionId,input);
 assert.equal(f.coordination.createCommand(f.principal,s.logicalSessionId,input).duplicate,true);
 assert.equal(f.db.get<{n:number}>("SELECT count(*) n FROM commands WHERE type='turn.steer'")?.n,1);
});


test('Grok native management survives discovery sanitization and enforces exact managed target',t=>{
 const f=fixture();t.after(()=>f.db.close());
 f.db.run("UPDATE machines SET command_types_json='[\"grok.manage\",\"turn.start\"]'");
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{grok:{...ready,nativeManagement:true,commands:[{name:'goal',description:'Native goal',secret:'must-not-leak'}]}}});
 const discovery=f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json;
 assert.equal(JSON.parse(discovery).agentRuntimes.grok.nativeManagement,true);assert.equal(discovery.includes('must-not-leak'),false);
 const s=f.registry.createSession(f.principal,'m','grok',undefined,'manage-test');
 f.db.run("UPDATE execution_segments SET native_thread_id='acp_grok_original' WHERE logical_session_id=?",s.logicalSessionId);
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 const input={type:'grok.manage' as const,controlLeaseId:lease.leaseId,clientMutationId:'manage-read',payload:{operation:'tasks.list',arguments:{}},precondition:{nativeThreadId:'acp_grok_original',executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}};
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,{...input,clientMutationId:'unconfirmed',payload:{operation:'session.fork',arguments:{}}}),{code:'GROK_OPERATION_INVALID'});
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,{...input,clientMutationId:'wrong-target',precondition:{...input.precondition,nativeThreadId:'other'}}),{code:'GROK_TARGET_CHANGED'});
 f.db.run("INSERT INTO panel_voice_calls(voice_id,workspace_id,user_id,owner_id,machine_id,binding_json,state,created_at) VALUES('synthetic-voice',?,?,?,'m','{}','active',?)",f.principal.workspaceId,f.principal.userId,f.principal.clientSessionId,new Date().toISOString());
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,{...input,clientMutationId:'during-voice',payload:{operation:'memory.flush',arguments:{},confirmed:true}}),{code:'HOST_BUSY'});
 f.coordination.createCommand(f.principal,s.logicalSessionId,input);
 assert.equal(f.coordination.createCommand(f.principal,s.logicalSessionId,input).duplicate,true);
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,{...input,clientMutationId:'concurrent'}),{code:'GROK_OPERATION_PENDING'});
});

test('schema 65 upgrade preserves commands, contents, projection and indexes',t=>{
 const dir=mkdtempSync(join(tmpdir(),'grok-schema-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'db.sqlite');const f=fixture(path);
 const s=f.registry.createSession(f.principal,'m','grok',undefined,'migration-session'),lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 f.coordination.createCommand(f.principal,s.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:'migration-command',payload:{prompt:'retain this'},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}});
 const before=f.db.all('SELECT * FROM commands'),contents=f.db.all('SELECT * FROM command_contents'),projection=f.db.all('SELECT * FROM command_projection');
 const schema=f.db.get<{sql:string}>("SELECT sql FROM sqlite_master WHERE name='commands'")!.sql;
 const indexes=f.db.all<{sql:string}>("SELECT sql FROM sqlite_master WHERE tbl_name='commands' AND type IN ('index','trigger') AND sql IS NOT NULL");
 f.db.sqlite.exec('PRAGMA foreign_keys=OFF');f.db.transaction(()=>{
  f.db.sqlite.exec(schema.replace(/CREATE TABLE ["`]?commands["`]?/i,'CREATE TABLE commands_old_fixture').replace(",'grok.manage'",''));
  f.db.sqlite.exec('INSERT INTO commands_old_fixture SELECT * FROM commands; DROP TABLE commands; ALTER TABLE commands_old_fixture RENAME TO commands');
  for(const i of indexes)f.db.sqlite.exec(i.sql);f.db.sqlite.exec('PRAGMA user_version=65');
 });f.db.close();
 for(let reopen=0;reopen<2;reopen++){
  const db=new ControlPlaneDatabase(path);
  assert.equal(db.get<{user_version:number}>('PRAGMA user_version')?.user_version,76);
  assert.deepEqual(db.all('SELECT * FROM commands'),before);assert.deepEqual(db.all('SELECT * FROM command_contents'),contents);assert.deepEqual(db.all('SELECT * FROM command_projection'),projection);
  for(const i of indexes)assert.ok(db.get('SELECT 1 FROM sqlite_master WHERE sql=?',i.sql));assert.deepEqual(db.all('PRAGMA foreign_key_check'),[]);db.close();
 }
});

test('pending Grok reads allow unrelated provider starts; native mutations fence them',t=>{
 for(const write of [false,true]){
  const f=fixture();t.after(()=>f.db.close());f.db.run("UPDATE machines SET command_types_json='[\"grok.manage\",\"turn.start\"]'");
  f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{grok:{...ready,nativeManagement:true},qwen:ready}});
  const s=f.registry.createSession(f.principal,'m','grok',undefined,'read-fence'),lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
  f.db.run("UPDATE execution_segments SET native_thread_id='acp_grok_original' WHERE logical_session_id=?",s.logicalSessionId);
  f.coordination.createCommand(f.principal,s.logicalSessionId,{type:'grok.manage',controlLeaseId:lease.leaseId,clientMutationId:'read-or-write',payload:{operation:write?'memory.flush':'tasks.list',arguments:{},...(write?{confirmed:true}:{})},precondition:{nativeThreadId:'acp_grok_original',executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}});
  const q=f.registry.createSession(f.principal,'m','qwen',undefined,'other-provider'),ql=f.coordination.acquireLease(f.principal,q.logicalSessionId);
  const start=()=>f.coordination.createCommand(f.principal,q.logicalSessionId,{type:'turn.start',controlLeaseId:ql.leaseId,clientMutationId:'other-start',payload:{prompt:'Synthetic task'},precondition:{executionSegmentId:q.executionSegmentId,threadControlVersion:q.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:q.projectLeaseVersion}});
  if(write)assert.throws(start,{code:'GROK_OPERATION_PENDING'});else assert.doesNotThrow(start);
 }
});

test('extended Grok settings follow live capabilities and startup options lock after native creation',t=>{
 const f=fixture();t.after(()=>f.db.close());f.db.run("UPDATE machines SET agent_version='0.30.135'");
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{grok:{...ready,nativeManagement:true,grokTools:['x_keyword_search','x_semantic_search'],models:[{id:'grok',name:'Grok',efforts:['high'],contextWindows:[256000,500000]}]}}});
 const s=f.registry.createSession(f.principal,'m','grok',undefined,'extended-settings'),prefs=new GrokPreferencesService(f.db);
 assert.equal(prefs.read(f.principal,s.logicalSessionId).canConfigureStartup,true);
 const settings={model:'grok',contextWindow:500000,rules:'Project rule',agentProfile:'reviewer',xSearch:{fromDate:'2026-10-01',toDate:'2026-10-20'}};
 assert.equal(prefs.write(f.principal,s.logicalSessionId,{revision:0,settings}).revision,1);
 assert.throws(()=>prefs.write(f.principal,s.logicalSessionId,{revision:1,settings:{...settings,contextWindow:123}}),{code:'GROK_OPTION_UNAVAILABLE'});
 assert.throws(()=>prefs.write(f.principal,s.logicalSessionId,{revision:1,settings:{...settings,xSearch:{fromDate:'2026-02-31'}}}),{code:'GROK_SETTINGS_INVALID'});
 f.db.run("UPDATE execution_segments SET native_thread_id='acp_grok_existing' WHERE logical_session_id=?",s.logicalSessionId);
 assert.equal(prefs.read(f.principal,s.logicalSessionId).canConfigureStartup,false);
 assert.throws(()=>prefs.write(f.principal,s.logicalSessionId,{revision:1,settings:{...settings,rules:'Replace previous'}}),{code:'GROK_STARTUP_LOCKED'});
 assert.equal(prefs.write(f.principal,s.logicalSessionId,{revision:1,settings:{...settings,contextWindow:256000}}).revision,2);
 assert.throws(()=>prefs.write(f.principal,s.logicalSessionId,{revision:1,settings}),{code:'SETTINGS_REVISION_CONFLICT'});
});

test('direct Grok turn payloads cannot bypass native plan or permission capability checks',t=>{
 const f=fixture();t.after(()=>f.db.close());f.db.run("UPDATE machines SET agent_version='0.30.153' WHERE machine_id='m'");
 const s=f.registry.createSession(f.principal,'m','grok',undefined,'grok-direct-controls');const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 for(const [settings,code] of [[{mode:'plan'},'GROK_MODE_UNAVAILABLE'],[{permissionMode:'auto'},'GROK_PERMISSION_UNAVAILABLE'],[{permissionMode:'default'},'GROK_PERMISSION_UNAVAILABLE']] as const){
  assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:code,payload:{prompt:'must not run',settings},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}}),{code});
 }
 assert.equal(f.db.get<{n:number}>('SELECT count(*) AS n FROM commands')?.n,0);
});

test('approving or abandoning a Grok plan stores the next request as default inside the command',t=>{
 const f=fixture();t.after(()=>f.db.close());
 f.db.run("UPDATE machines SET agent_version='0.30.154' WHERE machine_id='m'");
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{grok:{...ready,nativeManagement:true,grokControls:{planMode:true,permissionSync:true}}}});
 const preferences=new GrokPreferencesService(f.db);
 const session=f.registry.createSession(f.principal,'m','grok',undefined,'plan-exit-session');
 const saved={mode:'plan' as const,model:'grok-4.6',effort:'high',permissionMode:'always' as const,rules:'Keep the plan'};
 assert.equal(preferences.write(f.principal,session.logicalSessionId,{revision:0,settings:saved}).revision,1);
 const read=()=>preferences.read(f.principal,session.logicalSessionId);
 const respond=(suffix:string,answer:string)=>{
  const approvalId=`plan-exit-${suffix}`;
  f.db.run(`INSERT INTO approvals(approval_id,logical_session_id,execution_segment_id,action_hash,app_server_epoch,version,context_json,state,created_at) VALUES(?,?,?,?,'epoch',1,?,'pending',?)`,approvalId,session.logicalSessionId,session.executionSegmentId,`hash-${suffix}`,JSON.stringify({expiresAt:new Date(Date.now()+60_000).toISOString(),action:{kind:'user_input',toolName:'exit_plan_mode',questions:[{id:'grok_plan_review'}]}}),new Date().toISOString());
  const input={type:'input.respond' as const,clientMutationId:`plan-exit-${suffix}`,precondition:{approvalId,approvalVersion:1,actionHash:`hash-${suffix}`,appServerEpoch:'epoch'},payload:{answers:{grok_plan_review:{answers:[answer]}}}};
  f.coordination.createCommand(f.principal,session.logicalSessionId,input);
  return input;
 };
 respond('keep','暂不执行，继续计划');
 respond('note','Please add tests');
 assert.equal(read().revision,1);
 assert.equal(read().settings?.mode,'plan');
 const approved=respond('approve','批准计划并开始执行');
 assert.equal(read().revision,2);
 assert.deepEqual(read().settings,{...saved,mode:'default'});
 assert.equal(f.coordination.createCommand(f.principal,session.logicalSessionId,approved).duplicate,true);
 assert.equal(read().revision,2);
 respond('already-default','放弃本次计划');
 assert.equal(read().revision,2);
 assert.equal(preferences.write(f.principal,session.logicalSessionId,{revision:2,settings:saved}).revision,3);
 const abandoned=respond('abandon','放弃本次计划');
 assert.equal(read().revision,4);
 assert.equal(read().settings?.mode,'default');
 assert.equal(read().settings?.rules,'Keep the plan');
 assert.equal(f.coordination.createCommand(f.principal,session.logicalSessionId,abandoned).duplicate,true);
 assert.equal(read().revision,4);
 assert.equal(f.db.get<{n:number}>("SELECT count(*) AS n FROM audit_entries WHERE action='grok.preferences.plan_exit'")?.n,2);
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{grok:{...ready,nativeManagement:true,grokControls:{planMode:false,permissionSync:true}}}});
 const other=f.registry.createSession(f.principal,'m','grok',undefined,'plan-exit-unavailable');
 f.db.run("INSERT INTO grok_preferences(workspace_id,logical_session_id,settings_json,revision,updated_at) VALUES(?,?,?,?,?)",f.principal.workspaceId,other.logicalSessionId,JSON.stringify(saved),1,new Date().toISOString());
 f.db.run(`INSERT INTO approvals(approval_id,logical_session_id,execution_segment_id,action_hash,app_server_epoch,version,context_json,state,created_at) VALUES('plan-exit-unavailable',?,?, 'hash-unavailable','epoch',1,?,'pending',?)`,other.logicalSessionId,other.executionSegmentId,JSON.stringify({expiresAt:new Date(Date.now()+60_000).toISOString(),action:{kind:'user_input',toolName:'exit_plan_mode',questions:[{id:'grok_plan_review'}]}}),new Date().toISOString());
 f.coordination.createCommand(f.principal,other.logicalSessionId,{type:'input.respond',clientMutationId:'plan-exit-unavailable',precondition:{approvalId:'plan-exit-unavailable',approvalVersion:1,actionHash:'hash-unavailable',appServerEpoch:'epoch'},payload:{answers:{grok_plan_review:{answers:['批准计划并开始执行']}}}});
 assert.equal(preferences.read(f.principal,other.logicalSessionId).revision,1);
 assert.equal(preferences.read(f.principal,other.logicalSessionId).settings?.mode,'plan');
});

test('Antigravity saved native options enter start commands without changing other providers',t=>{
 const f=fixture();t.after(()=>f.db.close());
 f.db.run("UPDATE machines SET agent_version='0.30.178'");
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{antigravity:{...ready,antigravityModels:[{value:'antigravity-native',name:'Native Antigravity',configOptions:[]}],grokSecret:'never-forward'}}});
 const stored=JSON.parse(f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json);
 assert.deepEqual(stored.agentRuntimes.antigravity.antigravityModels,[{value:'antigravity-native',name:'Native Antigravity'}]);assert.equal(stored.agentRuntimes.antigravity.grokSecret,undefined);
 const s=f.registry.createSession(f.principal,'m','antigravity',undefined,'antigravity-prefs');
 const prefs=new AntigravityPreferencesService(f.db);
 prefs.record(s.logicalSessionId,{effectivePolicy:{antigravityOptions:[{id:'model',category:'model',currentValue:'gemini-native',options:[{value:'antigravity-native',name:'Native Gemini'}]}]}},new Date().toISOString());
 prefs.write(f.principal,s.logicalSessionId,{revision:0,settings:{options:{model:'antigravity-native'}}});
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 f.coordination.createCommand(f.principal,s.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:'antigravity-start',payload:{prompt:'synthetic'},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}});
 const command=f.db.get<{payload_json:string}>("SELECT cc.body_json AS payload_json FROM commands c JOIN command_contents cc USING(command_id) WHERE client_mutation_id='antigravity-start'")!;
 assert.deepEqual(JSON.parse(command.payload_json).settings,{options:{model:'antigravity-native'}});
 assert.equal(f.db.all('PRAGMA foreign_key_check').length,0);
});

test('Antigravity worktree drafts use host mode and validate effort for the selected model before the first prompt',t=>{
 const f=fixture();t.after(()=>f.db.close());
 f.db.run("UPDATE machines SET agent_version='0.30.207'");
 f.db.run("UPDATE projects SET repo_root='/shop' WHERE project_id='antigravity'");
 const thought={id:'thought_level',category:'thought_level',name:'Thinking Level',current:'high',values:[{value:'high',name:'High'},{value:'xhigh',name:'Extra'}]};
 const mode={id:'mode',name:'Mode',current:'default',values:[{value:'default',name:'Default'},{value:'auto',name:'Auto'}]};
 const models=[{value:'neon',name:'Neon'},{value:'carbon',name:'Carbon',configOptions:[{...thought,current:undefined,values:[{value:'high',name:'High'}]}]}];
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{antigravity:{...ready,antigravityModels:models,
  antigravityDraftOptions:[{id:'model',name:'Model',current:'neon',values:models},thought,mode]}}});
 const s=f.registry.createSession(f.principal,'m','antigravity','Check content','antigravity-worktree-draft');
 const prefs=new AntigravityPreferencesService(f.db);
 assert.deepEqual(prefs.read(f.principal,s.logicalSessionId).options.map(o=>o.id),['model','thought_level','mode']);
 assert.throws(()=>prefs.write(f.principal,s.logicalSessionId,{revision:0,settings:{options:{model:'carbon',thought_level:'xhigh'}}}),{code:'ANTIGRAVITY_OPTION_UNAVAILABLE'});
 const settings={options:{model:'carbon',thought_level:'high',mode:'auto'}};
 assert.deepEqual(JSON.stringify(prefs.write(f.principal,s.logicalSessionId,{revision:0,settings}).settings),JSON.stringify(settings));
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 f.coordination.createCommand(f.principal,s.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:'antigravity-first-prompt',payload:{prompt:'synthetic'},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}});
 const command=f.db.get<{body_json:string}>("SELECT cc.body_json FROM commands c JOIN command_contents cc USING(command_id) WHERE client_mutation_id='antigravity-first-prompt'")!;
 assert.deepEqual(JSON.parse(command.body_json).settings,settings);
 f.db.run("UPDATE execution_segments SET native_thread_id='native-123' WHERE logical_session_id=?",s.logicalSessionId);
 prefs.record(s.logicalSessionId,{antigravityOptions:[mode]},new Date().toISOString());
 assert.deepEqual(prefs.read(f.principal,s.logicalSessionId).options.map(o=>o.id),['mode']);
});

test('Devin saved native options enter start commands without changing other providers',t=>{
 const f=fixture();t.after(()=>f.db.close());
 f.db.run("UPDATE machines SET agent_version='0.30.183'");
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{devin:{...ready,devinModels:[{value:'devin-native',name:'Native Devin',configOptions:[]}],grokSecret:'never-forward'}}});
 const stored=JSON.parse(f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json);
 assert.equal(stored.agentRuntimes.devin.devinModels,undefined);assert.equal(stored.agentRuntimes.devin.grokSecret,undefined);
 const s=f.registry.createSession(f.principal,'m','devin',undefined,'devin-prefs');
 const prefs=new DevinPreferencesService(f.db);
 prefs.record(s.logicalSessionId,{effectivePolicy:{devinOptions:[{id:'model',category:'model',currentValue:'swe-native',options:[{value:'devin-native',name:'Native SWE'}]}]}},new Date().toISOString());
 prefs.write(f.principal,s.logicalSessionId,{revision:0,settings:{options:{model:'devin-native'}}});
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 f.coordination.createCommand(f.principal,s.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:'devin-start',payload:{prompt:'synthetic'},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}});
 const command=f.db.get<{payload_json:string}>("SELECT cc.body_json AS payload_json FROM commands c JOIN command_contents cc USING(command_id) WHERE client_mutation_id='devin-start'")!;
 assert.deepEqual(JSON.parse(command.payload_json).settings,{options:{model:'devin-native'}});
 assert.equal(f.db.all('PRAGMA foreign_key_check').length,0);
});

test('Antigravity quota keeps model groups separate and drops raw host data',t=>{
 const f=fixture();t.after(()=>f.db.close());
 const at=new Date().toISOString(),reset=Math.floor(Date.now()/1000)+86400;
 const windows=['antigravity-gemini','antigravity-3p'].flatMap(bucket=>[{bucket,window:'weekly',windowMinutes:10080,remainingPercent:98,resetsAt:reset},{bucket,window:'5h',windowMinutes:300,remainingPercent:0,resetsAt:reset}]);
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{antigravity:{...ready,antigravityQuota:{observedAt:at,windows,token:'never-store'},raw:'never-store'}}});
 const raw=f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json;
 assert.equal(raw.includes('never-store'),false);const q=JSON.parse(raw).agentRuntimes.antigravity.antigravityQuota;
 assert.equal(q.windows.length,4);assert.equal(q.windows[1].usedPercent,100);
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{antigravity:{...ready,antigravityQuota:{observedAt:at,windows:[...windows,windows[0]]}}}});
 assert.equal(JSON.parse(f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json).agentRuntimes.antigravity.antigravityQuota,undefined);
});

test('Antigravity file transfers and commands require advertised files capability',t=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-files-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const f=fixture(join(dir,'db.sqlite'));t.after(()=>f.db.close());
 f.db.run("UPDATE machines SET agent_version='0.30.199' WHERE machine_id='m'");
 const s=f.registry.createSession(f.principal,'m','antigravity',undefined,'agy-files');
 const uploads=new FileTransfers(f.db,join(dir,'db.sqlite'));
 const meta={name:'doc.txt',relativePath:'doc.txt',mimeType:'text/plain',size:5,sha256:'2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'};
 assert.throws(()=>uploads.create(f.principal,s.logicalSessionId,meta),{code:'AGENT_FILE_UNSUPPORTED'});
 assert.equal(f.registry.getSession(f.principal,s.logicalSessionId).fileInputSupported,false);

 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{antigravity:{...ready,capabilities:{...ready.capabilities,files:true}}}});
 assert.equal(f.registry.getSession(f.principal,s.logicalSessionId).fileInputSupported,true);
 const created=uploads.create(f.principal,s.logicalSessionId,meta);
 assert.ok(created.id.startsWith('upl_'));

 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 const cmd=f.coordination.createCommand(f.principal,s.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:'agy-inline-file',payload:{prompt:'read',attachments:[{name:'doc.txt',relativePath:'doc.txt',mimeType:'text/plain',data:Buffer.from('hello').toString('base64')}]},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}});
 // Before dispatch, simulate native files capability disappearing (e.g. downgrade).
 f.registry.updateDiscovery('m',{state:'ready',agentRuntimes:{antigravity:{...ready,capabilities:{...ready.capabilities,files:false}}}});
 assert.equal(f.coordination.createDispatchAttempt(String(cmd.command.commandId),{machineId:'m',transportGeneration:1,producerEpoch:'p',appServerEpoch:'e'}),null);
 assert.equal(f.coordination.getCommand(f.principal,String(cmd.command.commandId)).state,'invalidated');
});

test('Antigravity preview thread.updated never overwrites user-defined session title and turn.start forwards sessionTitle',t=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-title-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const f=fixture(join(dir,'db.sqlite'));t.after(()=>f.db.close());
 const s=f.registry.createSession(f.principal,'m','antigravity','My Custom Antigravity Session','agy-custom-title');
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 const cmd=f.coordination.createCommand(f.principal,s.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:'agy-title-turn',payload:{prompt:'hi'},precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion}});
 const stored=f.db.get<{body_json:string}>("SELECT body_json FROM command_contents WHERE command_id=?",String(cmd.command.commandId))!;
 assert.equal(JSON.parse(stored.body_json).sessionTitle,'My Custom Antigravity Session');

 const ts=new Date().toISOString();
 f.db.run("INSERT INTO agent_connections(connection_id,machine_id,transport_generation,producer_epoch,app_server_epoch,connected_at) VALUES('conn-1','m',1,'p','e',?)",ts);
 const conn={machineId:'m',workspaceId:f.principal.workspaceId,publicKey:'key',connectionId:'conn-1',transportGeneration:1,producerEpoch:'p',appServerEpoch:'e'};
 const previewPayload={title:'AI Model Identity Inquiry',titleSource:'preview'};
 const previewAck=f.coordination.appendEvent(conn,{
   eventId:'evt-agy-preview-title',payloadHash:payloadHash(previewPayload),hostSeq:1,producerEpoch:'p',appServerEpoch:'e',
   projectId:'antigravity',logicalSessionId:s.logicalSessionId,executionSegmentId:s.executionSegmentId,contentEpoch:1,
   nativeThreadId:'antigravity:sess-1',type:'thread.updated',schemaVersion:'1.0',occurredAt:ts,
   payload:previewPayload,
 });
 assert.equal(previewAck.ok,true);
 assert.equal(f.registry.getSession(f.principal,s.logicalSessionId).title,'My Custom Antigravity Session');

 // Explicit native rename (no preview titleSource) still updates title.
 const renamePayload={title:'Explicit User Rename'};
 const renameAck=f.coordination.appendEvent(conn,{
   eventId:'evt-agy-explicit-title',payloadHash:payloadHash(renamePayload),hostSeq:2,producerEpoch:'p',appServerEpoch:'e',
   projectId:'antigravity',logicalSessionId:s.logicalSessionId,executionSegmentId:s.executionSegmentId,contentEpoch:1,
   nativeThreadId:'antigravity:sess-1',type:'thread.updated',schemaVersion:'1.0',occurredAt:ts,
   payload:renamePayload,
 });
 assert.equal(renameAck.ok,true);
 assert.equal(f.registry.getSession(f.principal,s.logicalSessionId).title,'Explicit User Rename');
});

test('retired Cursor discovery and stale capabilities cannot start or create sessions', t => {
 const f=fixture();t.after(()=>f.db.close());
 const stored=JSON.parse(f.db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='m'")!.discovery_json);
 assert.equal(stored.agentRuntimes.cursor,undefined);
 assert.equal(stored.agentRuntimes.grok.state,'ready');
 const s=f.registry.createSession(f.principal,'m','qwen','Preserved history','legacy-cursor');
 f.db.run("UPDATE projects SET provider='cursor' WHERE project_id='qwen'");
 f.db.run("UPDATE machines SET discovery_json=? WHERE machine_id='m'",JSON.stringify({agentRuntimes:{cursor:ready}}));
 assert.throws(()=>f.registry.createSession(f.principal,'m','cursor',undefined,'new-cursor'),{code:'CURSOR_RUNTIME_RETIRED'});
 assert.equal(f.registry.getSession(f.principal,s.logicalSessionId).provider,'cursor');
 assert.equal(sessionActions(f.db,s.logicalSessionId,f.principal.clientSessionId).start.reasonCode,'CURSOR_RUNTIME_RETIRED');
 const lease=f.coordination.acquireLease(f.principal,s.logicalSessionId);
 assert.throws(()=>f.coordination.createCommand(f.principal,s.logicalSessionId,{
  type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:'cursor-start',payload:{prompt:'Synthetic task'},
  precondition:{executionSegmentId:s.executionSegmentId,threadControlVersion:s.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:s.projectLeaseVersion},
 }),{code:'CURSOR_RUNTIME_RETIRED'});
});

test('configuration cleanup preserves an existing Cursor session on database reopen', t => {
 const directory=mkdtempSync(join(tmpdir(),'cursor-retirement-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const path=join(directory,'before.sqlite');
 const f=fixture(path);
 const s=f.registry.createSession(f.principal,'m','qwen','Preserved history','legacy-config');
 f.db.run("UPDATE projects SET provider='cursor' WHERE project_id='qwen'");
 f.db.run("INSERT INTO cursor_preferences VALUES(?,?,?,1,?)",f.principal.workspaceId,s.logicalSessionId,'{}',new Date().toISOString());
 f.db.run("INSERT INTO cursor_native_options VALUES(?,?,?,?)",f.principal.workspaceId,s.logicalSessionId,'[]',new Date().toISOString());
 f.db.sqlite.exec('PRAGMA user_version=75');
 f.db.close();

 const reopened=new ControlPlaneDatabase(path);
 t.after(()=>reopened.close());
 assert.equal(reopened.get<{n:number}>('SELECT count(*) AS n FROM cursor_preferences')?.n,0);
 assert.equal(reopened.get<{n:number}>('SELECT count(*) AS n FROM cursor_native_options')?.n,0);
 assert.ok(reopened.get("SELECT 1 FROM logical_sessions WHERE logical_session_id=?",s.logicalSessionId));
});
