import {CoordinationService} from '../src/coordination.js';
import {AntigravityDelayedApproval,currentAutoApproval} from '../src/antigravity-delayed-approval.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ControlPlaneDatabase} from './database-fixture.js';
import {loadConfig} from '../src/config.js';
import type {Principal} from '../src/auth.js';
import {AntigravityPreferencesService} from '../src/antigravity-preferences.js';
import {parseAntigravitySettings,parseAntigravityOptions} from '../src/antigravity-settings.js';

test('Antigravity preferences are session/workspace isolated, version checked, revision checked and native validated',t=>{
 const dir=mkdtempSync(join(tmpdir(),"antigravity-prefs-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,"db.sqlite");let db=new ControlPlaneDatabase(path);t.after(()=>db.close());
 const cfg=loadConfig({AUTH_MODE:"password",ADMIN_EMAIL:"antigravity-prefs@example.test",ADMIN_PASSWORD:randomUUID(),DATABASE_PATH:path,PUBLIC_ORIGIN:"http://test",COOKIE_SECURE:"false"});
 const {workspaceId}=db.bootstrap(cfg);const at=new Date().toISOString();
 const user=db.get<{user_id:string}>("SELECT user_id FROM users LIMIT 1")!;
 const principal={workspaceId,userId:user.user_id} as Principal;
 db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,identity_state,security_state,reachability,compatibility,capacity,created_at,updated_at) VALUES('m',?,'key','fingerprint','host','linux','24','x64','0.30.178','active','normal','online','compatible','idle',?,?)`,workspaceId,at,at);
 db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,provider,created_at,last_reported_at) VALUES('p',?,'m','p','project','/work','hash','antigravity',?,?)`,workspaceId,at,at);
 for(const id of ["s1","s2"])db.run(`INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,created_at,updated_at) VALUES(?,?,'m','p','session',1,'idle','live',?,?)`,id,workspaceId,at,at);
 db.run(`INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,created_at) VALUES('seg','s1','m','p',?)`,at);

 const service=new AntigravityPreferencesService(db);
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse(at)});
 const expires=new Date(Date.now()+600000).toISOString();
 db.run("INSERT INTO client_sessions(client_session_id,workspace_id,user_id,token_hash,csrf_hash,created_at,last_seen_at,expires_at) VALUES('client',?,?,'token','csrf',?,?,?)",workspaceId,user.user_id,at,at,expires);
 db.run("INSERT INTO commands(command_id,client_mutation_id,payload_hash,workspace_id,actor_user_id,actor_client_session_id,logical_session_id,execution_segment_id,type,precondition_json,payload_json,created_at,expires_at) VALUES('cmd','mutation-one','hash',?,?,'client','s1','seg','turn.start','{}','{}',?,?)",workspaceId,user.user_id,at,expires);
 db.run("UPDATE logical_sessions SET active_turn_id='turn' WHERE logical_session_id='s1'");
 db.run("INSERT INTO project_turn_reservations(project_id,logical_session_id,command_id,native_turn_id,state,version,reserved_at,updated_at,bound_producer_epoch,bound_app_server_epoch,binding_state) VALUES('p','s1','cmd','turn','active',1,?,?,'producer','epoch','bound')",at,at);
 db.run("INSERT INTO antigravity_preferences VALUES(?,'s1',?,0,?)",workspaceId,JSON.stringify({options:{mode:'auto'}}),at);
 const context={action:{reason:'native permission',assistedAutoTurnId:'turn'},scope:'once',policyVersion:'native-acp-v1',expiresAt:expires};
 for(const id of ['allowed','denied','question'])db.run("INSERT INTO approvals(approval_id,logical_session_id,execution_segment_id,action_hash,app_server_epoch,version,context_json,state,created_at) VALUES(?,'s1','seg','hash','epoch',1,?,'pending',?)",id,JSON.stringify(id==='question'?{...context,action:{kind:'user_input'}}:context),at);
 const approved:string[]=[];
 const timer=new AntigravityDelayedApproval(db,{createCommand:(actor,session,command)=>{
   assert.equal(actor.clientSessionId,'client');assert.equal(session,'s1');assert.equal(command.payload?.scope,'once');
   approved.push(String(command.precondition?.approvalId));return {duplicate:false,command:{}};
 }},()=>true,()=>{},error=>{throw error;});
 timer.schedule();timer.schedule();
 t.mock.timers.tick(4999);assert.deepEqual(approved,[]);
 db.run("UPDATE approvals SET state='rejected' WHERE approval_id='denied'");
 t.mock.timers.tick(1);assert.deepEqual(approved,['allowed']);
 // A hello refresh can begin between accepting the decision and the host claiming it.
 const coordination=new CoordinationService(db,cfg);
 db.run("INSERT INTO agent_connections(connection_id,machine_id,transport_generation,connected_at) VALUES('conn','m',1,?)",at);
 db.run("UPDATE machines SET discovery_json=? WHERE machine_id='m'",JSON.stringify({agentRuntimes:{antigravity:{installed:true,state:'ready',capabilities:{approval:true}}}}));
 db.run("INSERT INTO commands(command_id,client_mutation_id,payload_hash,workspace_id,actor_user_id,actor_client_session_id,logical_session_id,execution_segment_id,type,precondition_json,payload_json,created_at,expires_at) VALUES('decision','delayed-approval-allowed','hash',?,?,'client','s1','seg','approval.decide_once','{}','{}',?,?)",workspaceId,user.user_id,at,expires);
 db.run("INSERT INTO command_projection(command_id,state,updated_at) VALUES('decision','accepted',?)",at);
 db.run("UPDATE approvals SET state='approved',decision_command_id='decision',version=2 WHERE approval_id='allowed'");
 const target={machineId:'m',transportGeneration:1,producerEpoch:'producer',appServerEpoch:'epoch'};
 const conn={connectionId:'conn',machineId:'m',workspaceId,transportGeneration:1,publicKey:'key'};
 const offer=()=>String(coordination.createDispatchAttempt('decision',target)!.dispatchAttemptId);
 const first=offer();
 const defer=(id:string)=>coordination.transitionAttempt(conn,id,'invalidated',{code:'RECONCILIATION_INCOMPLETE'});
 coordination.markOffered(first);
 assert.equal(defer(first).deferredUntilReconciliation,true);
 assert.equal(defer(first).duplicate,true);
 const second=offer();
 assert.notEqual(second,first);
 assert.equal(coordination.createDispatchAttempt('decision',target),null);
 coordination.markOffered(second);
 coordination.transitionAttempt(conn,second,'claimed');
 coordination.transitionAttempt(conn,second,'invoking');
 assert.throws(()=>defer(second),/Cannot transition/);
 coordination.transitionAttempt(conn,second,'responded');
 coordination.transitionAttempt(conn,second,'applied',{delivered:true});
 assert.equal(coordination.createDispatchAttempt('decision',target),null);
 assert.equal(currentAutoApproval(db,'s1','decision','different-epoch'),false);
 db.run("UPDATE antigravity_preferences SET settings_json=? WHERE logical_session_id='s1'",JSON.stringify({terminalSandbox:'off',options:{mode:'auto'}}));
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),false);
 db.run("UPDATE antigravity_preferences SET settings_json=? WHERE logical_session_id='s1'",JSON.stringify({options:{mode:'auto'}}));
 db.run("UPDATE logical_sessions SET active_turn_id='different' WHERE logical_session_id='s1'");
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),false);
 db.run("UPDATE logical_sessions SET active_turn_id='turn' WHERE logical_session_id='s1'");
 timer.schedule();db.run("DELETE FROM antigravity_preferences WHERE logical_session_id='s1'");t.mock.timers.tick(5000);assert.deepEqual(approved,['allowed']);
 const unsandboxed={terminalSandbox:'off',autoApproveUnsandboxed:true};
 db.run("INSERT INTO antigravity_preferences VALUES(?,'s1',?,0,?)",workspaceId,JSON.stringify(unsandboxed),at);
 const now=new Date().toISOString();
 for(const [id,action] of [
  ['terminal',{...context.action,assistedAutoSandboxOff:true,command:'printf test'}],
  ['project-edit',{...context.action,assistedAutoSandboxOff:true,assistedAutoProjectEdit:true,paths:['/work/file.ts']}],
  ['project-read',{...context.action,assistedAutoSandboxOff:true,assistedAutoProjectRead:true,paths:['/release-worktree/file.ts']}],
  ['shopify-query',{...context.action,assistedAutoSandboxOff:true,assistedAutoShopifyQuery:true}],
  ['shopify-unmarked',{...context.action,assistedAutoSandboxOff:true,reason:'MCP Tool shopify_admin_graphql'}],
  ['shopify-reject',{...context.action,assistedAutoSandboxOff:true,assistedAutoShopifyQuery:true}],
  ['ambiguous-read',{...context.action,assistedAutoSandboxOff:true,assistedAutoProjectRead:true,paths:['/work/file.ts','/work/other.ts']}],
  ['unmarked-write',{...context.action,assistedAutoSandboxOff:true,paths:['/work/file.ts']}],
  ['edit-without-target',{...context.action,assistedAutoSandboxOff:true,assistedAutoProjectEdit:true}],
  ['edit-not-allowed',{...context.action,assistedAutoSandboxOff:true,assistedAutoProjectEdit:true,paths:['/work/other.ts']}],
  ['nonterminal',{...context.action,assistedAutoSandboxOff:true}],
  ['native-auto',context.action],
  ['manual-reject',{...context.action,assistedAutoSandboxOff:true,command:'printf other'}],
 ] as const)db.run("INSERT INTO approvals(approval_id,logical_session_id,execution_segment_id,action_hash,app_server_epoch,version,context_json,state,created_at) VALUES(?,'s1','seg','hash','epoch',1,?,'pending',?)",id,JSON.stringify({...context,action}),now);
 timer.schedule();t.mock.timers.tick(4999);assert.deepEqual(approved,['allowed']);
 db.run("UPDATE approvals SET state='rejected' WHERE approval_id IN ('manual-reject','edit-not-allowed','shopify-reject')");
 t.mock.timers.tick(1);assert.deepEqual(approved,['allowed','terminal','project-edit','project-read','shopify-query']);
 db.run("UPDATE approvals SET decision_command_id=NULL WHERE approval_id='allowed'");
 db.run("UPDATE approvals SET state='approved',decision_command_id='decision' WHERE approval_id='terminal'");
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),true);
 db.run("UPDATE approvals SET decision_command_id=NULL WHERE approval_id='terminal'");
 db.run("UPDATE approvals SET state='approved',decision_command_id='decision' WHERE approval_id='project-edit'");
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),true);
 db.run("UPDATE approvals SET decision_command_id=NULL WHERE approval_id='project-edit'");
 db.run("UPDATE approvals SET state='approved',decision_command_id='decision' WHERE approval_id='project-read'");
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),true);
 db.run("UPDATE approvals SET decision_command_id=NULL WHERE approval_id='project-read'");
 db.run("UPDATE approvals SET state='approved',decision_command_id='decision' WHERE approval_id='shopify-query'");
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),true);
 const revocableAction={...context.action,assistedAutoSandboxOff:true,assistedAutoShopifyQuery:true};
 db.run("INSERT INTO approvals(approval_id,logical_session_id,execution_segment_id,action_hash,app_server_epoch,version,context_json,state,created_at) VALUES('opt-out','s1','seg','hash','epoch',1,?,'pending',?)",JSON.stringify({...context,action:revocableAction}),new Date().toISOString());
 timer.schedule();t.mock.timers.tick(4999);
 db.run("UPDATE antigravity_preferences SET settings_json=? WHERE logical_session_id='s1'",JSON.stringify({terminalSandbox:'off'}));
 t.mock.timers.tick(1);assert.deepEqual(approved,['allowed','terminal','project-edit','project-read','shopify-query']);
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),false);

 // Unsandboxed 5s auto-approval works in accept-edits mode, stays disabled in plan mode.
 db.run("UPDATE approvals SET state='rejected' WHERE approval_id='opt-out'");
 db.run("UPDATE antigravity_preferences SET settings_json=? WHERE logical_session_id='s1'",JSON.stringify({...unsandboxed,options:{mode:'accept-edits'}}));
 db.run("INSERT INTO approvals(approval_id,logical_session_id,execution_segment_id,action_hash,app_server_epoch,version,context_json,state,created_at) VALUES('accept-edits-cmd','s1','seg','hash','epoch',1,?,'pending',?)",JSON.stringify({...context,action:{...context.action,assistedAutoSandboxOff:true,command:'printf ok'}}),new Date().toISOString());
 timer.schedule();t.mock.timers.tick(5000);
 assert.deepEqual(approved,['allowed','terminal','project-edit','project-read','shopify-query','accept-edits-cmd']);
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),true);
 db.run("UPDATE antigravity_preferences SET settings_json=? WHERE logical_session_id='s1'",JSON.stringify({...unsandboxed,options:{mode:'plan'}}));
 assert.equal(currentAutoApproval(db,'s1','decision','epoch'),false);
 db.run("INSERT INTO approvals(approval_id,logical_session_id,execution_segment_id,action_hash,app_server_epoch,version,context_json,state,created_at) VALUES('plan-cmd','s1','seg','hash','epoch',1,?,'pending',?)",JSON.stringify({...context,action:{...context.action,assistedAutoSandboxOff:true,command:'printf blocked'}}),new Date().toISOString());
 timer.schedule();t.mock.timers.tick(5000);
 assert.deepEqual(approved,['allowed','terminal','project-edit','project-read','shopify-query','accept-edits-cmd']);

 timer.close();db.run("DELETE FROM antigravity_preferences WHERE logical_session_id='s1'");
 assert.equal(service.read(principal,'s1').supported,true);
 assert.equal(service.read(principal,'s1').models.length,0);
 service.record('s1',{effectivePolicy:{antigravityOptions:[{id:'model',name:'Model',currentValue:'native',options:[{value:'native',name:'Native model'}]},{id:'mode',name:'Mode',currentValue:'agent',options:['agent','plan','ask']}]}},at);
 assert.equal(service.read(principal,'s1').options[0]?.current,'native');
 const settings={options:{model:'native',mode:'plan'}};
 assert.deepEqual(JSON.parse(JSON.stringify(service.write(principal,'s1',{settings,revision:0}).settings)),settings);
 assert.throws(()=>service.write(principal,'s1',{settings,revision:0}),{code:'SETTINGS_REVISION_CONFLICT'});
 assert.throws(()=>service.write(principal,'s1',{settings:{options:{model:'grok'}},revision:1}),{code:'ANTIGRAVITY_OPTION_UNAVAILABLE'});
 assert.throws(()=>service.write(principal,'s1',{settings:{permissionMode:'auto'},revision:1}),{code:'ANTIGRAVITY_SETTINGS_INVALID'});
 assert.throws(()=>service.read({...principal,workspaceId:'other'},'s1'),{code:'SESSION_NOT_FOUND'});
 assert.equal(service.read(principal,'s2').settings,null);
 const runtime={installed:true,state:'ready',antigravityModels:[{value:'host-only',name:'Host model'}]};
 db.run("UPDATE machines SET discovery_json=? WHERE machine_id='m'",JSON.stringify({agentRuntimes:{antigravity:runtime}}));
 assert.deepEqual(service.read(principal,'s2').options,[{id:'model',category:'model',name:'Model',values:runtime.antigravityModels}]);
 assert.equal(service.write(principal,'s2',{settings:{options:{model:'host-only'}},revision:0}).settings?.options?.model,'host-only');
 assert.throws(()=>service.validate(principal,'s1',{options:{model:'host-only'}}),{code:'ANTIGRAVITY_OPTION_UNAVAILABLE'});
 const refreshed={...runtime,modelCatalogReadAt:at,antigravityModels:[{value:'native',name:'Native model'},{value:'new-family',name:'New family'}]};
 db.run("UPDATE machines SET discovery_json=? WHERE machine_id='m'",JSON.stringify({agentRuntimes:{antigravity:refreshed}}));
 const oldSession=service.read(principal,'s1');
 assert.deepEqual(oldSession.options[0]?.values,refreshed.antigravityModels);
 assert.equal(oldSession.options[0]?.current,'native');
 assert.equal(oldSession.settings?.options?.mode,'plan');
 assert.equal(service.validate(principal,'s1',{options:{model:'new-family',mode:'plan'}})?.options?.model,'new-family');
 service.record('s2',{antigravityOptions:[]},at);
 assert.deepEqual(service.read(principal,'s2').options,[]);
 service.record('s1',{antigravityOptions:[]},'2000-01-01T00:00:00Z');
 assert.equal(service.read(principal,'s1').options.length,2);
 db.close();db=new ControlPlaneDatabase(path);
 const reopened=new AntigravityPreferencesService(db);
 assert.equal(reopened.read(principal,'s1').settings?.options?.mode,'plan');
 assert.equal(reopened.read(principal,'s1').options.length,2);
 db.run("UPDATE machines SET agent_version='0.30.177' WHERE machine_id='m'");
 assert.throws(()=>reopened.write(principal,'s1',{settings,revision:1}),{code:'ANTIGRAVITY_AGENT_UPDATE_REQUIRED'});
 db.run("UPDATE machines SET agent_version='0.30.178' WHERE machine_id='m'");
 const sandboxSettings={terminalSandbox:'off'} as const;
 assert.throws(()=>reopened.validate(principal,'s2',sandboxSettings),{code:'ANTIGRAVITY_SANDBOX_UNAVAILABLE'});
 db.run("UPDATE machines SET agent_version='0.30.213',discovery_json=? WHERE machine_id='m'",
  JSON.stringify({agentRuntimes:{antigravity:{...runtime,version:'1.5.18'}}}));
 assert.equal(reopened.read(principal,'s2').terminalSandboxSupported,true);
 assert.equal(reopened.write(principal,'s2',{settings:sandboxSettings,revision:1}).settings?.terminalSandbox,'off');
 const autoSettings={...sandboxSettings,autoApproveUnsandboxed:true};
 assert.throws(()=>reopened.validate(principal,'s2',autoSettings),{code:'ANTIGRAVITY_AUTO_APPROVAL_UPDATE_REQUIRED'});
 db.run("UPDATE machines SET agent_version='0.30.215' WHERE machine_id='m'");
 assert.equal(reopened.read(principal,'s2').unsandboxedAutoApprovalSupported,true);
 assert.equal(reopened.read(principal,'s2').projectEditAutoApprovalSupported,false);
 db.run("UPDATE machines SET agent_version='0.30.217' WHERE machine_id='m'");
 assert.equal(reopened.read(principal,'s2').projectEditAutoApprovalSupported,true);
 db.run("UPDATE machines SET agent_version='0.30.224' WHERE machine_id='m'");
 assert.equal(reopened.read(principal,'s2').shopifyQueryAutoApprovalSupported,false);
 db.run("UPDATE machines SET agent_version='0.30.225' WHERE machine_id='m'");
 assert.equal(reopened.read(principal,'s2').shopifyQueryAutoApprovalSupported,true);
 assert.equal(reopened.write(principal,'s2',{settings:autoSettings,revision:2}).settings?.autoApproveUnsandboxed,true);
 const turbo={terminalSandbox:'off',toolPermission:'always-proceed'} as const;
 assert.equal(reopened.read(principal,'s2').turboSupported,false);
 assert.throws(()=>reopened.validate(principal,'s2',turbo),{code:'ANTIGRAVITY_TURBO_UNAVAILABLE'});
 db.run("UPDATE machines SET agent_version='0.30.226' WHERE machine_id='m'");
 assert.deepEqual(reopened.write(principal,'s2',{settings:turbo,revision:3}).settings,turbo);
 const review={terminalSandbox:'off',toolPermission:'request-review'} as const;
 const sandboxDefault={toolPermission:'proceed-in-sandbox'} as const;
 assert.throws(()=>reopened.validate(principal,'s2',review),{code:'ANTIGRAVITY_AGENT_UPDATE_REQUIRED'});
 db.run("UPDATE machines SET agent_version='0.30.227' WHERE machine_id='m'");
 assert.deepEqual(reopened.validate(principal,'s2',review),review);
 assert.throws(()=>reopened.validate(principal,'s2',sandboxDefault),{code:'ANTIGRAVITY_SANDBOX_UNAVAILABLE'});
 db.run("UPDATE machines SET discovery_json=? WHERE machine_id='m'",JSON.stringify({agentRuntimes:{antigravity:{...runtime,version:'1.5.22',antigravitySandboxAvailable:true}}}));
 assert.deepEqual(reopened.write(principal,'s2',{settings:sandboxDefault,revision:4}).settings,sandboxDefault);
 // Explicit task mode under execution presets validates against session mode options.
 reopened.record('s2',{antigravityOptions:[{id:'model',name:'Model',options:['host-only']},{id:'mode',name:'Mode',options:['default','accept-edits','plan','auto']}]},new Date(Date.now()+2000).toISOString());
 assert.deepEqual(JSON.parse(JSON.stringify(reopened.validate(principal,'s2',{...review,options:{mode:'plan'}}))),{...review,options:{mode:'plan'}});
 assert.throws(()=>reopened.validate(principal,'s2',{terminalSandbox:'off',options:{mode:'unknown-mode'}}),{code:'ANTIGRAVITY_OPTION_UNAVAILABLE'});
 assert.equal(parseAntigravitySettings({...autoSettings,...turbo}),undefined);
 assert.equal(parseAntigravitySettings({toolPermission:'always-proceed'}),undefined);
 assert.equal(reopened.read(principal,'s1').settings?.terminalSandbox,undefined);
 assert.equal(parseAntigravitySettings({autoApproveUnsandboxed:true}),undefined);
 assert.throws(()=>reopened.validate(principal,'s2',{terminalSandbox:'always'}),{code:'ANTIGRAVITY_SETTINGS_INVALID'});
 db.run("UPDATE projects SET provider='codex' WHERE project_id='p'");
 assert.throws(()=>reopened.read(principal,'s1'),{code:'ANTIGRAVITY_SESSION_REQUIRED'});
});

test('Antigravity config normalization bounds and labels opaque native ids without accepting arbitrary settings',()=>{
 assert.equal(parseAntigravitySettings({options:JSON.parse('{"__proto__":"test"}')}),undefined);
 assert.equal(parseAntigravitySettings({permissionMode:'always'}),undefined);
 assert.equal(parseAntigravitySettings({sandbox:'bypass'}),undefined);
 const parsed=parseAntigravityOptions([{id:'model',type:'select',name:'Model',currentValue:'native/high',options:[{group:'Hosted',options:[{value:'native/high',name:'Native High'}]}]}]);
 assert.equal(parsed[0]?.values[0]?.name,'Native High');
 assert.equal(parsed[0]?.current,'native/high');
});

test('Antigravity preferences persist native slash commands without breaking legacy array-only rows',t=>{
 const dir=mkdtempSync(join(tmpdir(),'agy-cmds-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const path=join(dir,'db.sqlite');const db=new ControlPlaneDatabase(path);t.after(()=>db.close());
 const cfg=loadConfig({AUTH_MODE:'password',ADMIN_EMAIL:'agy-cmds@example.test',ADMIN_PASSWORD:randomUUID(),DATABASE_PATH:path,PUBLIC_ORIGIN:'http://test',COOKIE_SECURE:'false'});
 const {workspaceId}=db.bootstrap(cfg);const at=new Date().toISOString();
 const user=db.get<{user_id:string}>('SELECT user_id FROM users LIMIT 1')!;
 const principal={workspaceId,userId:user.user_id} as Principal;
 db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,identity_state,security_state,reachability,compatibility,capacity,created_at,updated_at) VALUES('m',?,'key','fingerprint','host','linux','24','x64','0.30.199','active','normal','online','compatible','idle',?,?)`,workspaceId,at,at);
 db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,provider,created_at,last_reported_at) VALUES('p',?,'m','p','project','/work','hash','antigravity',?,?)`,workspaceId,at,at);
 db.run(`INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,created_at,updated_at) VALUES('s1',?,'m','p','session',1,'idle','live',?,?)`,workspaceId,at,at);
 const service=new AntigravityPreferencesService(db);
 db.run(`INSERT INTO antigravity_native_options(workspace_id,logical_session_id,options_json,observed_at) VALUES(?,?,?,?)`,workspaceId,'s1',JSON.stringify([{id:'model',name:'Model',values:[{value:'gemini-4',name:'Gemini 4'}]}]),at);
 assert.deepEqual(service.read(principal,'s1').commands,[]);
 service.record('s1',{antigravityOptions:[{id:'model',name:'Model',options:['gemini-4']}],antigravityCommands:[{name:'/compact',description:'Compact conversation',hint:'optional'}]},new Date(Date.now()+1000).toISOString());
 const loaded=service.read(principal,'s1');
 assert.equal(loaded.options[0]?.values[0]?.value,'gemini-4');
 assert.deepEqual(loaded.commands,[{name:'compact',description:'Compact conversation',hint:'optional'}]);
});
