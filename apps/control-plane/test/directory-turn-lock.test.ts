import test from 'node:test';
import assert from 'node:assert/strict';
import {ControlPlaneDatabase} from './database-fixture.js';
import {loadConfig} from '../src/config.js';
import {AuthService} from '../src/auth.js';
import {RegistryService} from '../src/registry.js';
import {CoordinationService} from '../src/coordination.js';
import {sessionActions} from '../src/capabilities.js';
import {directoryProjectIds, directoryTurnConflict, prefetchDirectoryTurnConflicts} from '../src/directory-turn-lock.js';

function fixture() {
  const config={...loadConfig({AUTH_MODE:'password',ADMIN_EMAIL:'lock@example.test',ADMIN_PASSWORD:'directory-test-password',PUBLIC_ORIGIN:'http://lock.test',COOKIE_SECURE:'false',LOG_LEVEL:'silent'}),databasePath:':memory:'};
  const db=new ControlPlaneDatabase(':memory:');const {workspaceId}=db.bootstrap(config);
  const principal=new AuthService(db,config).servicePrincipal('directory-lock');
  const at=new Date().toISOString();
  db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,reachability,compatibility,command_types_json,last_heartbeat_at,created_at,updated_at) VALUES('m',?,'key','fingerprint','Mac','linux','24','x64','0.30.97','online','compatible','["turn.start","turn.queue"]',?,?,?)`,workspaceId,at,at,at);
  db.run('UPDATE machines SET discovery_json=?', JSON.stringify({agentRuntimes:{claude:{installed:true},antigravity:{installed:true,state:'ready',capabilities:{create:true,prompt:true}}}}));
  const registry=new RegistryService(db,config), coordination=new CoordinationService(db,config);
  const add=(id:string,root:string,provider='codex')=>{
    db.run('INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at,provider) VALUES(?,?,\'m\',?,?,?,?,?,?,?)',id,workspaceId,id,id,root,id,at,at,provider);
    return registry.createSession(principal,'m',id,id,`mutation-${id}`);
  };
  const codex=add('codex','/fixture');const claude=add('claude','/fixture','claude');const worktree=add('worktree','/fixture-other','claude');
  const start=(session:typeof codex,id:string)=>{
    const lease=coordination.acquireLease(principal,session.logicalSessionId);
    return coordination.createCommand(principal,session.logicalSessionId,{type:'turn.start',controlLeaseId:lease.leaseId,clientMutationId:id,payload:{prompt:'Inspect the project'},precondition:{executionSegmentId:session.executionSegmentId,threadControlVersion:session.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:session.projectLeaseVersion}});
  };
  return {db,principal,coordination,codex,claude,worktree,start,add};
}

test('ordinary commands serialize Codex and Claude in the same physical directory, but allow other worktrees',t=>{
  const f=fixture();t.after(()=>f.db.close());
  f.start(f.codex,'codex-start');
  assert.throws(()=>f.start(f.claude,'claude-start'),{code:'PROJECT_TURN_RESERVED'});
  assert.equal(sessionActions(f.db,f.claude.logicalSessionId,f.principal.clientSessionId).start.reasonCode,'PROJECT_TURN_RESERVED');
  assert.equal(sessionActions(f.db,f.worktree.logicalSessionId,f.principal.clientSessionId).start.allowed,true);
  assert.equal(f.db.get<{n:number}>('SELECT count(*) AS n FROM commands')?.n,1,'rejected command transaction is rolled back');
  f.start(f.worktree,'worktree-start');
  assert.equal(f.db.get<{n:number}>('SELECT count(*) AS n FROM project_turn_reservations')?.n,2);
  f.db.run("UPDATE project_turn_reservations SET state='unknown' WHERE project_id='codex'");
  assert.throws(()=>f.start(f.claude,'claude-retry'),{code:'PROJECT_TURN_RESERVED'});
  f.db.run("DELETE FROM project_turn_reservations WHERE project_id='codex'");
  f.start(f.claude,'claude-after-release');
});

test('unmanaged native activity and uncertain directory owners block a new turn',t=>{
  const f=fixture();t.after(()=>f.db.close());
  for(const state of ['running','awaiting_approval','unknown']) {
    f.db.run('UPDATE logical_sessions SET managed=0,execution_state=? WHERE logical_session_id=?',state,f.claude.logicalSessionId);
    assert.throws(()=>f.start(f.codex,`blocked-${state}`),{code:'PROJECT_TURN_RESERVED'});
  }
  f.db.run("UPDATE logical_sessions SET execution_state='idle' WHERE logical_session_id=?",f.claude.logicalSessionId);
  f.start(f.codex,'idle-external');
});

test('queue promotion rechecks the cross-provider reservation before creating an attempt',t=>{
  const f=fixture();t.after(()=>f.db.close());
  f.db.run("UPDATE logical_sessions SET active_turn_id='original',execution_state='running' WHERE logical_session_id=?",f.claude.logicalSessionId);
  f.coordination.createCommand(f.principal,f.claude.logicalSessionId,{type:'turn.queue',clientMutationId:'queue-next-job',payload:{prompt:'Next job'},precondition:{executionSegmentId:f.claude.executionSegmentId,threadControlVersion:f.claude.threadControlVersion,expectedActiveTurnId:'original',projectLeaseVersion:f.claude.projectLeaseVersion,queueVersion:0}});
  f.db.run("UPDATE logical_sessions SET active_turn_id=NULL,execution_state='completed' WHERE logical_session_id=?",f.claude.logicalSessionId);
  f.start(f.codex,'start-between-turns');
  assert.equal(sessionActions(f.db,f.claude.logicalSessionId,f.principal.clientSessionId).queue.reasonCode,'QUEUE_NOT_NEEDED','idle queue is unavailable even with an existing waiting item');
  assert.equal(f.coordination.activateNextQueued(f.claude.logicalSessionId),null);
  assert.equal(f.db.get<{state:string}>('SELECT state FROM turn_queue')?.state,'queued');
  f.db.run("DELETE FROM project_turn_reservations WHERE project_id='codex'");
  assert.ok(f.coordination.activateNextQueued(f.claude.logicalSessionId));
  assert.equal(f.db.get<{state:string}>('SELECT state FROM turn_queue')?.state,'dispatching');
});

test('missing unmanaged history without an active turn does not lock its directory',t=>{
  const f=fixture();t.after(()=>f.db.close());
  // Registry reconciliation marks disappeared external history exactly this way.
  f.db.run("UPDATE logical_sessions SET managed=0,execution_state='unknown',reachability='unreachable' WHERE logical_session_id=?",f.claude.logicalSessionId);
  assert.equal(sessionActions(f.db,f.codex.logicalSessionId,f.principal.clientSessionId).start.allowed,true);
  f.start(f.codex,'start-with-missing-history');
});

test('reclaim availability and command acceptance ignore missing external history',t=>{
  const f=fixture();t.after(()=>f.db.close());
  f.db.run("UPDATE machines SET command_types_json='[\"thread.claim\",\"turn.start\"]'");
  f.db.run("UPDATE logical_sessions SET managed=0,execution_state='unknown',reachability='unreachable' WHERE logical_session_id=?",f.claude.logicalSessionId);
  // State after a successful release: native identity retained, management off.
  f.db.run('UPDATE logical_sessions SET managed=0 WHERE logical_session_id=?',f.codex.logicalSessionId);
  f.db.run("UPDATE execution_segments SET native_thread_id='original-native',history_mode='legacy' WHERE logical_session_id=?",f.codex.logicalSessionId);
  assert.equal(sessionActions(f.db,f.codex.logicalSessionId,f.principal.clientSessionId).claim.allowed,true);
  const lease=f.coordination.acquireLease(f.principal,f.codex.logicalSessionId);
  assert.doesNotThrow(()=>f.coordination.createCommand(f.principal,f.codex.logicalSessionId,{
    type:'thread.claim',clientMutationId:'reclaim-with-missing-history',controlLeaseId:lease.leaseId,payload:{},
    precondition:{nativeThreadId:'original-native',threadControlVersion:f.codex.threadControlVersion,
      projectLeaseVersion:f.codex.projectLeaseVersion,expectedActiveTurnId:null},
  }));
});

test('unreachable sessions still block other providers when active',t=>{
  const f=fixture();t.after(()=>f.db.close());
  for(const [managed,state,turn] of [[0,'unknown','active'],[1,'unknown','active'],[0,'running',null],[0,'awaiting_approval',null]] as const) {
    f.db.run("UPDATE logical_sessions SET managed=?,execution_state=?,active_turn_id=?,reachability='unreachable' WHERE logical_session_id=?",managed,state,turn,f.claude.logicalSessionId);
    assert.ok(directoryTurnConflict(f.db,'codex',f.codex.logicalSessionId));
  }
});

test('old managed Claude sessions without work no longer block Antigravity or Codex', t => {
  const f=fixture(); t.after(()=>f.db.close());
  const antigravity=f.add('antigravity','/fixture','antigravity');
  const secondClaude=f.add('claude-peer','/fixture','claude');
  f.db.run("UPDATE logical_sessions SET execution_state='unknown',reachability='live' WHERE project_id IN ('claude','claude-peer')");
  const read=prefetchDirectoryTurnConflicts(f.db,f.principal.workspaceId,['antigravity','codex','claude']);
  for (const target of [f.codex,antigravity]) {
    assert.equal(read(target.projectId,target.logicalSessionId).start,undefined);
    assert.equal(sessionActions(f.db,target.logicalSessionId,f.principal.clientSessionId).start.allowed,true);
    assert.equal(sessionActions(f.db,target.logicalSessionId,f.principal.clientSessionId,read).start.allowed,true);
  }
  assert.equal(read('claude',f.claude.logicalSessionId).start?.logical_session_id,secondClaude.logicalSessionId);
  assert.ok(directoryTurnConflict(f.db,'codex',''),'worktree maintenance still sees directory uncertainty');
  f.start(antigravity,'start-with-old-claude-history');
});

test('managed uncertainty blocks other providers when a turn command still needs recovery', t => {
  const f=fixture(); t.after(()=>f.db.close());
  f.start(f.claude,'claude-pending');
  f.db.run("DELETE FROM project_turn_reservations WHERE project_id='claude'");
  f.db.run("UPDATE logical_sessions SET execution_state='unknown' WHERE project_id='claude'");
  f.db.run("UPDATE command_projection SET state='unknown'");
  const read=prefetchDirectoryTurnConflicts(f.db,f.principal.workspaceId,['codex']);
  assert.equal(read('codex',f.codex.logicalSessionId).start?.logical_session_id,f.claude.logicalSessionId);
  assert.throws(()=>f.start(f.codex,'blocked-by-unsettled'),{code:'PROJECT_TURN_RESERVED'});
  f.db.run("UPDATE command_projection SET state='applied'");
  f.db.run(`INSERT INTO approvals(approval_id,logical_session_id,execution_segment_id,action_hash,app_server_epoch,version,context_json,state,created_at)
    VALUES('pending-claude',?,?,'hash','epoch',1,'{}','pending',?)`,
    f.claude.logicalSessionId,f.claude.executionSegmentId,new Date().toISOString());
  assert.equal(directoryTurnConflict(f.db,'codex',f.codex.logicalSessionId)?.logical_session_id,f.claude.logicalSessionId);
});

test('Windows drive/UNC aliases compare equally without merging sibling paths or Linux case',t=>{
  const f=fixture();t.after(()=>f.db.close());
  f.db.run("UPDATE machines SET platform='win32'");
  for (const [a,b] of [['C:\\Work\\Repo','c:/work/repo/'],['\\\\Server\\Share\\Repo','//server/share/repo/']] as const) {
    f.db.run("UPDATE projects SET canonical_root=? WHERE project_id='codex'",a);
    f.db.run("UPDATE projects SET canonical_root=? WHERE project_id='claude'",b);
    assert.deepEqual(new Set(directoryProjectIds(f.db,'codex')),new Set(['codex','claude']));
  }
  f.db.run("UPDATE machines SET platform='linux'");
  f.db.run("UPDATE projects SET canonical_root='/Fixture' WHERE project_id='codex'");
  f.db.run("UPDATE projects SET canonical_root='/fixture' WHERE project_id='claude'");
  assert.deepEqual(directoryProjectIds(f.db,'codex'),['codex']);
});

test('live voice on the other provider locks the directory while its own typed turn remains allowed',t=>{
  const f=fixture();t.after(()=>f.db.close());
  const lease=f.coordination.acquireLease(f.principal,f.codex.logicalSessionId);
  const at=new Date().toISOString();
  f.db.run("INSERT INTO voice_sessions(voice_id,logical_session_id,project_id,machine_id,owner_id,lease_id,binding_json,state,created_at,updated_at) VALUES('voice',?,'codex','m',?,?,'{}','active',?,?)",f.codex.logicalSessionId,f.principal.clientSessionId,lease.leaseId,at,at);
  assert.throws(()=>f.start(f.claude,'voice-conflict'),{code:'PROJECT_TURN_RESERVED'});
  f.start(f.codex,'own-voice-typed');
});


test('queue availability requires an active managed session and project content sync, without taking a directory lock',t=>{
  const f=fixture();t.after(()=>f.db.close());
  const queue=()=>sessionActions(f.db,f.claude.logicalSessionId,f.principal.clientSessionId).queue;
  assert.equal(queue().reasonCode,'QUEUE_NOT_NEEDED');
  f.start(f.codex,'directory-owner');
  f.db.run("UPDATE logical_sessions SET active_turn_id='native-active',execution_state='running' WHERE logical_session_id=?",f.claude.logicalSessionId);
  assert.equal(queue().allowed,true,'existing activity can be queued despite another provider directory reservation');
  f.db.run("UPDATE projects SET sync_content=0 WHERE project_id='claude'");
  assert.equal(queue().reasonCode,'QUEUE_REQUIRES_CONTENT_SYNC');
  f.db.run("UPDATE projects SET sync_content=1 WHERE project_id='claude'");
  f.db.run('UPDATE logical_sessions SET managed=0 WHERE logical_session_id=?',f.claude.logicalSessionId);
  assert.equal(queue().reasonCode,'EXTERNAL_SESSION_READ_ONLY');
  f.db.run('UPDATE logical_sessions SET managed=1 WHERE logical_session_id=?',f.claude.logicalSessionId);
  f.db.run("UPDATE machines SET reachability='offline'");
  assert.equal(queue().reasonCode,'MACHINE_OFFLINE');
});


test('page directory snapshots preserve live verdicts across providers, paths, uncertainty and voice states', t => {
  const f=fixture(); t.after(()=>f.db.close());
  const sessions=[f.codex,f.claude,f.worktree];
  const check=()=>{
    const read=prefetchDirectoryTurnConflicts(f.db,f.principal.workspaceId,['codex','claude','worktree']);
    for(const session of sessions) {
      const project=session.projectId, id=session.logicalSessionId;
      assert.equal(read(project,id).start?.logical_session_id,directoryTurnConflict(f.db,project,id,true)?.logical_session_id);
      assert.equal(read(project,id).directory?.logical_session_id,directoryTurnConflict(f.db,project,id,false)?.logical_session_id);
      assert.deepEqual(sessionActions(f.db,id,f.principal.clientSessionId,read),sessionActions(f.db,id,f.principal.clientSessionId));
    }
    return read;
  };
  const initial=check();
  for(const [managed,state,reachability,turn] of [
    [0,'running','live',null],[0,'awaiting_approval','live',null],
    [0,'unknown','live',null],[0,'unknown','unreachable',null],
    [1,'unknown','unreachable',null],[0,'unknown','unreachable','turn'],
  ]) {
    f.db.run('UPDATE logical_sessions SET managed=?,execution_state=?,reachability=?,active_turn_id=? WHERE logical_session_id=?',managed!,state!,reachability!,turn!,f.claude.logicalSessionId);
    check();
  }
  assert.equal(initial('codex',f.codex.logicalSessionId).start,undefined,'snapshot is request-local');
  assert.ok(directoryTurnConflict(f.db,'codex',f.codex.logicalSessionId),'live admission still sees new activity');
  for(const [platform,a,b] of [
    ['win32','C:\\Work\\Repo','c:/work/repo/'],
    ['windows','\\\\Server\\Share\\Repo','//server/share/repo/'],
    ['linux','/Fixture','/fixture'],['linux','/fixture/./','/fixture/'],
  ]) {
    f.db.run('UPDATE machines SET platform=?',platform!);
    f.db.run("UPDATE projects SET canonical_root=? WHERE project_id='codex'",a!);
    f.db.run("UPDATE projects SET canonical_root=? WHERE project_id='claude'",b!);
    check();
  }
  f.db.run("UPDATE logical_sessions SET execution_state='idle',active_turn_id=NULL,managed=1,reachability='live'");
  const lease=f.coordination.acquireLease(f.principal,f.codex.logicalSessionId), at=new Date().toISOString();
  f.db.run("INSERT INTO voice_sessions(voice_id,logical_session_id,project_id,machine_id,owner_id,lease_id,binding_json,state,created_at,updated_at) VALUES('voice',?,'codex','m',?,?,'{}','active',?,?)",f.codex.logicalSessionId,f.principal.clientSessionId,lease.leaseId,at,at);
  for(const state of ['active','starting','closing','closed']) {
    f.db.run("UPDATE voice_sessions SET state=? WHERE voice_id='voice'",state);
    check();
  }
  f.start(f.codex,'reservation');
  for(const state of ['active','unknown','migration_conflict']) {
    f.db.run('UPDATE project_turn_reservations SET state=?',state);
    check();
  }
});

test('directory prefetch is bounded, does not cross hosts, and refreshes between pages', t => {
  const f=fixture(); t.after(()=>f.db.close());
  const at=new Date().toISOString();
  f.db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,created_at,updated_at)
    VALUES('other',?,'other-key','other-fingerprint','other','linux','6','x64',?,?)`,f.principal.workspaceId,at,at);
  f.db.run("UPDATE projects SET machine_id='other' WHERE project_id='claude'");
  f.db.run("UPDATE logical_sessions SET machine_id='other',execution_state='running' WHERE project_id='claude'");
  const ids=['codex','claude','worktree'];
  for(let i=0;i<201;i++) {
    const id='extra-'+i;ids.push(id);
    f.db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at)
      VALUES(?,?,'m',?,?,?,?,?,?)`,id,f.principal.workspaceId,id,id,'/fixture',id,at,at);
  }
  const original=f.db.all.bind(f.db); let queries=0;
  t.mock.method(f.db,'all',(...args: Parameters<typeof f.db.all>)=>{queries++;assert.ok(args.length<=202);return original(...args);});
  const read=prefetchDirectoryTurnConflicts(f.db,f.principal.workspaceId,ids);
  assert.equal(queries,8,'two project chunks and two chunks for each occupant table');
  for(const id of ids.filter(id=>id!=='claude')) assert.equal(read(id,f.codex.logicalSessionId).start,undefined);
  assert.equal(queries,8,'reading prefetched verdicts does not perform further SQL');
  f.db.run("UPDATE logical_sessions SET execution_state='running' WHERE project_id='codex'");
  const fresh=prefetchDirectoryTurnConflicts(f.db,f.principal.workspaceId,ids);
  assert.ok(fresh('extra-0','different-session').start);
  assert.equal(read('extra-0','different-session').start,undefined);
});
