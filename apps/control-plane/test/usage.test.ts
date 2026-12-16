import { baseline } from "../src/postgres-schema.js";
import { QuotaRefreshService } from "../src/quota-refresh.js";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ControlPlaneDatabase } from "./database-fixture.js";
import { loadConfig } from "../src/config.js";
import { CoordinationService } from "../src/coordination.js";
import { payloadHash } from "../src/crypto.js";
import { RegistryService } from "../src/registry.js";
import { UsageService } from "../src/usage.js";
import { buildControlPlane } from "./server-fixture.js";
const config=()=>({...loadConfig({ AUTH_MODE: "password", ADMIN_EMAIL:"usage@example.test",ADMIN_PASSWORD:randomUUID(),DATABASE_PATH:":memory:",PUBLIC_ORIGIN:"http://usage.test",COOKIE_SECURE:"false"}),databasePath:":memory:"});
function fixture(path=":memory:") {
  const db=new ControlPlaneDatabase(path);const {workspaceId}=db.bootstrap(config());const at=new Date().toISOString();
  for(const machine of ["a","b"]) {
    db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,identity_state,security_state,reachability,compatibility,capacity,created_at,updated_at) VALUES(?,?,?,?,?,'linux','24','x64','0.30.0','active','normal','online','compatible','idle',?,?)`,machine,workspaceId,`key-${machine}`,`fingerprint-${machine}`,machine,at,at);
    db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at) VALUES(?,?,?,?,?,?,?,?,?)`,`p-${machine}`,workspaceId,machine,`p-${machine}`,`Project ${machine}`,`/work/${machine}`,machine,at,at);
    for(const n of [1,2])db.run(`INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,created_at,updated_at) VALUES(?,?,?,?,?,1,'idle','live',?,?)`,`${machine}${n}`,workspaceId,machine,`p-${machine}`,`Session ${machine}${n}`,at,at);
  }
  const service=new UsageService(db);return {db,workspaceId,service,at};
}
const counts=(n:number)=>({inputTokens:n*8,outputTokens:n*2,cachedInputTokens:n*3,reasoningOutputTokens:n,totalTokens:n*10});
const event=(id:string,total:number,last=1,epoch="epoch1")=>({logicalSessionId:id,nativeThreadId:`native-${id}`,appServerEpoch:epoch,occurredAt:new Date().toISOString(),payload:{usage:{total:counts(total),last:counts(last),modelContextWindow:100000}}});
test("usage snapshots exclude earlier history and deduplicate across repeated notifications and reconnects",t=>{
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());
 assert.equal(service.read(workspaceId,"session","a1").recorded,null);
 db.transaction(()=>service.record(event("a1",100)));
 db.transaction(()=>service.record(event("a1",100)));
 db.transaction(()=>service.record(event("a1",100,1,"epoch2")));
 assert.equal(service.read(workspaceId,"session","a1").recorded?.totalTokens,10);
 db.transaction(()=>service.record(event("a1",102,2,"epoch2")));
 db.transaction(()=>service.record(event("a1",101,1,"epoch2")));
 const value=service.read(workspaceId,"session","a1");assert.equal(value.recorded?.totalTokens,30);assert.equal(value.quotaCycle,null);
 assert.equal(value.nativeTotal.totalTokens,1020);assert.equal(value.last.totalTokens,20);
 assert.equal(value.recorded?.inputTokens,24);assert.equal(value.recorded?.cachedInputTokens,9);
});
test("new counter baseline is explicit, malformed values cannot corrupt accounting, deleted sessions leave aggregates",t=>{
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());
 db.transaction(()=>service.record(event("a1",100)));
 db.transaction(()=>service.record(event("a1",2,1,"new-epoch")));
 db.transaction(()=>service.record(event("a1",3,1,"new-epoch")));
 const bad=event("a1",4);bad.payload.usage.total.totalTokens=NaN;db.transaction(()=>service.record(bad));
 assert.equal(service.read(workspaceId,"session","a1").recorded?.totalTokens,20);
 assert.equal(service.read(workspaceId,"session","a1").discontinuities,1);
 db.transaction(()=>service.record(event("a2",80,5)));
 db.transaction(()=>service.record(event("b1",30,9)));
 const project=service.read(workspaceId,"project","p-a");assert.equal(project.recorded?.totalTokens,70);assert.equal(project.topSessions[0]?.id,"a2");
 const host=service.read(workspaceId,"machine","a");assert.equal(host.topProjects[0]?.totalTokens,70);
 assert.throws(()=>service.read("different-workspace","project","p-a"));
 db.run("UPDATE logical_sessions SET deleted_at=? WHERE logical_session_id='a2'",new Date().toISOString());
 assert.equal(service.read(workspaceId,"project","p-a").recorded?.totalTokens,20);
});
test("shared account quota selects one newest snapshot without summing percentages or retaining secrets",t=>{
 const {db,workspaceId,service,at}=fixture();t.after(()=>db.close());const key="a".repeat(64);
 const snapshot={accountKey:key,observedAt:at,windows:[{bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:40,resetsAt:1900000000}],credits:{balance:"2350.5",hasCredits:true,unlimited:false},accessToken:"must-not-persist"};
 service.quota("a",snapshot);service.quota("b",{...snapshot,observedAt:new Date(Date.now()+1000).toISOString(),windows:[{...snapshot.windows[0],usedPercent:60}],credits:null});
 const value=service.read(workspaceId,"machine","a");assert.equal(value.accounts.length,1);assert.equal(value.accounts[0]?.windows[0].remainingPercent,40);
 assert.deepEqual(value.accounts[0]?.credits,{balance:"2350.5",hasCredits:true,unlimited:false});
 assert.equal(value.accounts[0]?.resetCardsAvailable,null);
 service.quota("a",{...snapshot,observedAt:new Date(Date.now()+2000).toISOString(),credits:null,resetCardsAvailable:2});
 const cards=service.read(workspaceId,"machine","a").accounts[0];
 assert.equal(cards?.resetCardsAvailable,2);
 assert.equal(cards?.credits,null);
 assert.equal(value.accounts[0]?.sourceMachine,"b");assert.ok(!JSON.stringify(db.all("SELECT * FROM machine_usage")).includes("must-not-persist"));
 service.quota("a",null);assert.equal(service.read(workspaceId,"machine","a").accounts.length,0);
 service.quota("a",{...snapshot,accountKey:"unknown",observedAt:"2000-01-01T00:00:00Z"});
 assert.equal(service.read(workspaceId,"machine","a").accounts[0]?.stale,true);
});
test("usage routes require authentication and migration creates version 60",async t=>{
 const {app,db}=await buildControlPlane(config());t.after(()=>app.close());
 assert.equal(db.get<{user_version:number}>("PRAGMA user_version")?.user_version,db.backend === "postgresql" ? baseline.sqliteVersion : 76);
 for(const path of ["sessions","projects","machines"])assert.equal((await app.inject({method:"GET",url:`/api/${path}/missing/usage`})).statusCode,401);
});

test("version 25 upgrade and reopen preserve native session identity and usage",t=>{
 const dir=mkdtempSync(join(tmpdir(),"agentfleets-usage-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,"control.sqlite");
 const original=fixture(path);const before=original.db.all("SELECT * FROM logical_sessions");
 original.db.run("DROP TABLE usage_days");original.db.run("DROP TABLE session_usage");original.db.run("DROP TABLE machine_usage");original.db.run("PRAGMA user_version=25");original.db.close();
 const upgraded=new ControlPlaneDatabase(path);assert.deepEqual(upgraded.all("SELECT * FROM logical_sessions"),before);
 new UsageService(upgraded).record(event("a1",100));upgraded.close();
 const reopened=new ControlPlaneDatabase(path);t.after(()=>reopened.close());
 const service=new UsageService(reopened);service.record(event("a1",100));assert.equal(service.read(original.workspaceId,"session","a1").recorded?.totalTokens,10);
 assert.deepEqual(reopened.all("SELECT * FROM logical_sessions"),before);
});

test("durable ingress deduplicates usage and fences stale or content-disabled reports",t=>{
 const {db,workspaceId,service,at}=fixture();t.after(()=>db.close());
 db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,native_thread_id,created_at) VALUES('segment','a1','a','p-a','native-a1',?)",at);
 db.run("INSERT INTO agent_connections(connection_id,machine_id,transport_generation,producer_epoch,app_server_epoch,connected_at,hello_at) VALUES('connection','a',1,'producer','epoch1',?,?)",at,at);
 const coordinator=new CoordinationService(db,config());
 const connection={connectionId:"connection",machineId:"a",workspaceId,transportGeneration:1,publicKey:"key-a"};
 const make=(seq:number,total:number,epoch="epoch1")=>{const sample=event("a1",total,1,epoch);return {...sample,eventId:`usage-event-${seq}`,executionSegmentId:"segment",projectId:"p-a",producerEpoch:"producer",hostSeq:seq,type:"thread.usage",schemaVersion:"1.0",contentEpoch:1,payloadHash:payloadHash(sample.payload)};};
 assert.equal(coordinator.appendEvent(connection,make(1,100)).ok,true);
 assert.equal(coordinator.appendEvent(connection,make(1,100)).ok,true);
 assert.equal(service.read(workspaceId,"session","a1").recorded?.totalTokens,10);
 assert.equal(coordinator.appendEvent(connection,make(2,200,"stale-epoch")).ok,true);
 assert.equal(service.read(workspaceId,"session","a1").recorded?.totalTokens,10);
 db.run("UPDATE projects SET sync_content=0 WHERE project_id='p-a'");
 assert.equal(coordinator.appendEvent(connection,make(3,300)).ok,true);
 assert.equal(service.read(workspaceId,"session","a1").recorded?.totalTokens,10);
});

test("session list usage matches detail counters, includes zero, and keeps missing usage null",t=>{
 const {db,workspaceId,service,at}=fixture();t.after(()=>db.close());
 for(const id of ["a1","a2","b1","b2"])db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,native_thread_id,created_at) VALUES(?,?,?,?,?,?)",`segment-${id}`,id,id[0]!,`p-${id[0]}`,`native-${id}`,at);
 service.record(event("a1",100,3));service.record(event("a2",0,0));
 const principal={workspaceId,userId:"test-user",clientSessionId:"test-client",email:"test@example.test",csrfHash:"test",expiresAt:at};
 const registry=new RegistryService(db,config());
 const items=registry.listSessionsPage(principal,{projectId:"p-a",limit:30}).items;
 assert.equal(items.find(s=>s.logicalSessionId==="a1")?.recordedTokens,service.read(workspaceId,"session","a1").recorded?.totalTokens);
 assert.equal(items.find(s=>s.logicalSessionId==="a2")?.recordedTokens,0);
 assert.equal(registry.getSession(principal,"b1").recordedTokens,null);
});

 test("host cumulative usage and live panel notifications share one deduplicated counter", t => {
  const { db, workspaceId, service } = fixture(); t.after(() => db.close());
  db.transaction(() => service.record(event("a1", 10, 2)));
  const host = { ...event("a1", 15, 1), payload: { ...event("a1", 15, 1).payload, synchronizedFromHost: true } };
  db.transaction(() => service.record(host));
  db.transaction(() => service.record(host));
  db.transaction(() => service.record(event("a1", 15, 1)));
  db.transaction(() => service.record(event("a1", 17, 2)));
  assert.equal(service.read(workspaceId, "session", "a1").recorded?.totalTokens, 90);
 });

test("catalog native usage resolves to the same session without taking ownership and deduplicates replay", t => {
 const {db,workspaceId,service,at}=fixture();t.after(()=>db.close());
 db.run("INSERT INTO agent_connections(connection_id,machine_id,transport_generation,connected_at) VALUES('usage-connection','a',1,?)",at);
 const registry=new RegistryService(db,config());const connection={connectionId:"usage-connection",machineId:"a",workspaceId,transportGeneration:1,publicKey:"key-a"};
 const hello={producerEpoch:"usage-producer",appServerEpoch:"usage-epoch",agentVersion:"0.30.11",codexVersion:"0.154.0",schemaHash:"f3487938786b729cb6773dbc9e83a7efab9c78c845db7094e8f539f373cbacc9",platform:"linux",platformRelease:"24",architecture:"x64",capacity:"idle" as const,
  projects:[{externalId:"p-a",alias:"Project a",canonicalRoot:"/work/a",identityHash:"a",leaseVersion:1}],
  sessions:[{externalId:"host-session",projectExternalId:"p-a",executionSegmentExternalId:"host-segment",nativeThreadId:"host-native",title:"Host session",managed:false,executionState:"running" as const,threadControlVersion:1,turnControlVersion:1,contentEpoch:1,nativeUsage:{occurredAt:new Date().toISOString(),usage:{total:counts(10),last:counts(2)}}}],reconciliationStreams:[{producerEpoch:"usage-producer",throughHostSeq:0}]};
 const result=registry.registerHello(connection,hello);const id=result.sessions['host-session']!;
 assert.equal(service.read(workspaceId,"session",id).recorded?.totalTokens,20);
 registry.registerHello(connection,hello);assert.equal(service.read(workspaceId,"session",id).recorded?.totalTokens,20);
 hello.sessions[0]!.nativeUsage={occurredAt:new Date(Date.now()+1).toISOString(),usage:{total:counts(15),last:counts(1)}};
 registry.registerHello(connection,hello);assert.equal(service.read(workspaceId,"session",id).recorded?.totalTokens,70);
 assert.equal(db.get<{managed:number}>("SELECT managed FROM logical_sessions WHERE logical_session_id=?",id)?.managed,0);
 db.run("UPDATE projects SET sync_content=0 WHERE project_id=(SELECT project_id FROM logical_sessions WHERE logical_session_id=?)",id);
 hello.sessions[0]!.nativeUsage={occurredAt:new Date(Date.now()+2).toISOString(),usage:{total:counts(20),last:counts(1)}};
 registry.registerHello(connection,hello);assert.equal(service.read(workspaceId,"session",id).recorded?.totalTokens,70);
});

test("weekly tokens follow the reported next reset, not UTC dates or a rolling seven days", t => {
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());
 const now=Date.now(), reset=now+2*86400_000+12345, start=reset-7*86400_000;
 const at=(time:number)=>new Date(time).toISOString();
 const report=(time:number,total:number)=>{const e=event("a1",total,1);e.occurredAt=at(time);service.record(e);};
 report(start-1,1);report(start,2);report(now,3);
 const quota=(end:number)=>service.quota("a",{observedAt:at(Date.now()),windows:[{bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:10,resetsAt:Math.floor(end/1000)}]});
 // Use exact second boundaries, as supplied by Codex.
 const exactReset=Math.floor(reset/1000)*1000, exactStart=exactReset-7*86400_000;
 db.run("DELETE FROM usage_intervals");
 for(const [time,total] of [[exactStart-1,90],[exactStart,10],[now,20],[exactReset,80]])db.run("INSERT INTO usage_intervals(logical_session_id,starts_at,ends_at,total_tokens,precision) VALUES('a1',?,?,?,'observation')",at(time!),at(time!),total!);
 quota(reset);
 const cycle=service.read(workspaceId,"session","a1").quotaCycle;
 assert.equal(cycle?.startsAt,at(exactStart));assert.equal(cycle?.resetsAt,at(exactReset));assert.equal(cycle?.recordedTokens,30);
 // A reset adjustment changes the range immediately, not the stored counters.
 quota(now+1*86400_000);
 assert.equal(service.read(workspaceId,"session","a1").quotaCycle?.recordedTokens,120);
 service.quota("a",null);assert.equal(service.read(workspaceId,"session","a1").quotaCycle,null);
 quota(now-1000);assert.equal(service.read(workspaceId,"session","a1").quotaCycle,null);
});

test("coarse historical data crossing a reset boundary is excluded and disclosed", t => {
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());service.record(event("a1",1));
 const reset=Math.floor((Date.now()+2*86400_000)/1000),start=reset*1000-7*86400_000;
 service.quota("a",{observedAt:new Date().toISOString(),windows:[{bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:10,resetsAt:reset}]});
 db.run("INSERT INTO usage_intervals(logical_session_id,starts_at,ends_at,total_tokens,precision) VALUES('a1',?,?,999,'day')",new Date(start-1000).toISOString(),new Date(start+1000).toISOString());
 const cycle=service.read(workspaceId,"session","a1").quotaCycle;assert.equal(cycle?.recordedTokens,10);assert.equal(cycle?.boundaryIncomplete,true);
});

test("v26 daily totals survive migration without inventing intraday timing", t => {
 const dir=mkdtempSync(join(tmpdir(),"agentfleet-cycle-migration-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,"db.sqlite");
 const original=fixture(path);original.service.record(event("a1",1));original.service.record(event("a2",2));
 const before=original.db.all("SELECT * FROM usage_days");original.db.run("DROP TABLE usage_intervals");original.db.run("PRAGMA user_version=26");original.db.close();
 const next=new ControlPlaneDatabase(path);t.after(()=>next.close());assert.deepEqual(next.all("SELECT * FROM usage_days"),before);
 assert.equal(next.get<{n:number}>("SELECT COUNT(*) AS n FROM usage_intervals WHERE precision='day'")?.n,2);
});

test("total and weekly rankings differ, exclude old usage, and follow reset adjustments", t => {
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());
 const now=Math.floor(Date.now()/1000)*1000, reset=now+2*86400_000, start=reset-7*86400_000;
 const at=(n:number)=>new Date(n).toISOString();
 // Two projects on one host; a large old session wins total but not the current cycle.
 db.run("UPDATE projects SET machine_id='a' WHERE project_id='p-b'");
 db.run("UPDATE logical_sessions SET machine_id='a' WHERE project_id='p-b'");
 service.record({...event("a1",100,100),occurredAt:at(start-1000)});
 service.record({...event("a2",2,2),occurredAt:at(now)});
 service.record({...event("b1",5,5),occurredAt:at(now)});
 const quota=(end:number)=>service.quota("a",{observedAt:at(now),windows:[{bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:10,resetsAt:end/1000}]});
 quota(reset);
 const host=service.read(workspaceId,"machine","a");
 assert.deepEqual(host.topProjects.map(p=>[p.id,p.totalTokens]),[["p-a",1020],["p-b",50]]);
 assert.deepEqual(host.topWeeklyProjects?.map(p=>[p.id,p.totalTokens]),[["p-b",50],["p-a",20]]);
 assert.deepEqual(host.topWeeklySessions?.map(s=>s.id),["b1","a2"]);
 assert.equal(host.quotaCycle?.recordedTokens,70);
 assert.equal(host.quotaCycle?.inputTokens,56);
 assert.equal(host.quotaCycle?.cachedInputTokens,21);
 assert.deepEqual(host.topWeeklyProjects?.map(p=>[p.id,p.inputTokens,p.cachedInputTokens]),[["p-b",40,15],["p-a",16,6]]);
 assert.deepEqual(host.projects.map(p=>[p.id,p.totalTokens,p.weeklyTokens,p.weeklyInputTokens,p.weeklyCachedInputTokens]),[["p-b",50,50,40,15],["p-a",1020,20,16,6]]);
 assert.deepEqual(host.sessions.map(s=>s.id),["b1","a2","a1"]);
 assert.equal(service.read(workspaceId,"session","a1").quotaCycle?.recordedTokens,0);
 assert.equal(service.read(workspaceId,"session","b2").quotaCycle?.recordedTokens,null);
 assert.deepEqual(service.read(workspaceId,"project","p-a").topWeeklySessions?.map(s=>s.id),["a2"]);
 quota(reset-86400_000);
 assert.equal(service.read(workspaceId,"machine","a").topWeeklyProjects?.[0]?.totalTokens,1020);
 service.quota("a",null);
 assert.equal(service.read(workspaceId,"machine","a").topWeeklyProjects,null);
});


test("quota demand reuses fresh account data, coalesces viewers and backs off without timers",t=>{
 const {db,service,workspaceId}=fixture();t.after(()=>db.close());
 db.run("UPDATE machines SET agent_version='0.30.12'");
 const at=new Date().toISOString();
 const snapshot={accountKey:"b".repeat(64),observedAt:at,windows:[]};
 service.quota("a",snapshot);service.quota("b",snapshot);
 let calls=0;const refresh=new QuotaRefreshService(db,()=>{calls++;return true;});
 assert.equal(refresh.request(workspaceId,"machine","a"),false);
 db.run("UPDATE machine_usage SET observed_at='2026-01-01T00:00:00.000Z'");
 assert.equal(refresh.request(workspaceId,"machine","a"),true);
 assert.equal(refresh.request(workspaceId,"project","p-b"),false);
 assert.equal(refresh.request(workspaceId,"session","b1"),false);
 assert.equal(refresh.request(workspaceId,"machine","a",true),false);
 assert.equal(calls,1);
 t.mock.timers.enable({apis:["Date"],now:Date.now()});
 t.mock.timers.tick(300_001);assert.equal(refresh.request(workspaceId,"machine","b"),false,"unchanged snapshot backs off");
 t.mock.timers.tick(300_001);assert.equal(refresh.request(workspaceId,"machine","b"),true);
 service.quota("b",{...snapshot,observedAt:new Date().toISOString()});
 assert.equal(refresh.request(workspaceId,"machine","a"),false,"newest peer snapshot is reused");
 assert.equal(calls,2);
});

test("agent providers isolate same-host projects and session pages",t=>{
 const {db,workspaceId,at}=fixture();t.after(()=>db.close());
 const principal={workspaceId,userId:"test-user",clientSessionId:"test-client",email:"test@example.test",csrfHash:"test",expiresAt:at};
 db.run("INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,provider,created_at,last_reported_at) VALUES('p-claude',?,'a','p-claude','Claude project','/work/a','claude-a','claude',?,?)",workspaceId,at,at);
 db.run("INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,created_at,updated_at) VALUES('claude-session',?,'a','p-claude','Claude original',1,'idle','live',?,?)",workspaceId,at,at);
 db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,native_thread_id,history_mode,created_at) VALUES('claude-segment','claude-session','a','p-claude','claude_original','paginated',?)",at);
 const registry=new RegistryService(db,config());
 assert.deepEqual(registry.listProjectsPage(principal,{machineId:"a",provider:"claude",limit:8}).items.map(p=>p.projectId),['p-claude']);
 assert.deepEqual(registry.listProjectsPage(principal,{machineId:"a",provider:"codex",limit:8}).items.map(p=>p.projectId),['p-a']);
 assert.deepEqual(registry.listSessionsPage(principal,{machineId:"a",provider:"claude",limit:30}).items.map(s=>s.logicalSessionId),['claude-session']);
 assert.equal(registry.getSession(principal,'claude-session').provider,'claude');
 assert.equal(registry.getSession(principal,'claude-session').imageInputSupported,true);
 assert.deepEqual(registry.getSession(principal,'claude-session').plugins,[]);
});
test("Claude usage never uses Codex account limits or mixes provider totals", t=>{
 const {db,workspaceId,service,at}=fixture();t.after(()=>db.close());
 db.run("UPDATE projects SET provider='claude' WHERE project_id='p-a'");
 service.record(event("a1",100,2));service.record(event("b1",100,7));
 service.quota("a",{observedAt:at,windows:[{bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:40,resetsAt:Math.floor(Date.now()/1000)+3600}]});
 const project=service.read(workspaceId,"project","p-a");assert.equal(project.provider,"claude");assert.deepEqual(project.accounts,[]);assert.equal(project.quotaCycle,null);assert.equal(project.recorded?.totalTokens,20);
 const claude=service.read(workspaceId,"machine","a","claude");assert.equal(claude.recorded?.totalTokens,20);assert.deepEqual(claude.accounts,[]);
 assert.equal(service.read(workspaceId,"machine","a").recorded,null);
 assert.equal(service.read(workspaceId,"machine","b").recorded?.totalTokens,70);
});
test("native Claude quota persists in discovery, is isolated from Codex and defines Claude's weekly cycle",t=>{
 const {db,workspaceId,service,at}=fixture();t.after(()=>db.close());
 db.run("UPDATE projects SET provider='claude' WHERE project_id='p-a'");service.record(event("a1",100,2));
 service.quota("a",{observedAt:at,windows:[{bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:40,resetsAt:Math.floor(Date.now()/1000)+3600}]});
 const registry=new RegistryService(db,config());
 const resetsAt=Math.floor(Date.now()/1000)+86400;
 registry.updateDiscovery("a",{state:"ready",agentRuntimes:{claude:{installed:true,version:"2.1.285",accessToken:"do-not-store",models:[{model:"claude-opus-5-5",displayName:"Opus 5.5",efforts:["high"]}],quota:{available:true,subscriptionType:"pro",observedAt:at,windows:[{bucket:"claude",window:"seven_day",windowMinutes:10080,usedPercent:1,remainingPercent:999,resetsAt},{bucket:"claude",window:"five_hour",windowMinutes:300,usedPercent:5,resetsAt}]}}}});
 const value=service.read(workspaceId,"project","p-a");
 assert.equal(value.accounts.length,1);assert.equal(value.accounts[0]?.windows[0].remainingPercent,99);assert.equal(value.accounts[0]?.credits,null);assert.equal(value.quotaCycle?.recordedTokens,20);
 assert.equal(service.read(workspaceId,"machine","a").accounts[0]?.windows[0].remainingPercent,60);
 assert.equal(db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='a'")!.discovery_json.includes("do-not-store"),false);
 registry.updateDiscovery("a",{state:"ready",agentRuntimes:{claude:{installed:true,quota:{available:false,observedAt:at,windows:[]}}}});
 assert.deepEqual(service.read(workspaceId,"project","p-a").accounts,[]);
});
test("Claude permission modes are allowlisted host capabilities and settings",async t=>{
 const {parseClaudeSettings}=await import("../src/claude-settings.js");
 const {db,workspaceId,at}=fixture();t.after(()=>db.close());
 db.run("UPDATE machines SET agent_version='0.30.59' WHERE machine_id='a'");db.run("UPDATE projects SET provider='claude' WHERE project_id='p-a'");
 const registry=new RegistryService(db,config());
 registry.updateDiscovery("a",{state:"ready",agentRuntimes:{claude:{installed:true,permissionModes:["default","auto","acceptEdits","bypassPermissions","dontAsk"],models:[{model:"claude-opus-5-5",displayName:"Opus 5.5",efforts:["high"],supportsAutoMode:true}]}}});
 const principal={workspaceId,userId:"test-user",clientSessionId:"test-client",email:"test@example.test",csrfHash:"test",expiresAt:at};
 db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,native_thread_id,history_mode,created_at) VALUES('claude-permission-segment','a1','a','p-a','claude_original','paginated',?)",at);
 const summary=registry.getSession(principal,"a1");assert.deepEqual(summary.claudePermissionModes,["default","auto","acceptEdits","dontAsk"]);assert.equal(summary.claudeModels?.[0]?.supportsAutoMode,true);
 assert.equal(parseClaudeSettings({model:"host",permissionMode:"auto"})?.permissionMode,"auto");assert.throws(()=>parseClaudeSettings({model:"host",permissionMode:"bypassPermissions"}));
 db.run("UPDATE machines SET agent_version='0.30.58' WHERE machine_id='a'");assert.deepEqual(registry.getSession(principal,"a1").claudePermissionModes,[]);
});

test('Grok usage survives smaller subsequent turns and native process reconnect; quota stays provider-scoped',t=>{
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());
 db.run("UPDATE projects SET provider='grok' WHERE project_id='p-a'");
 const at=new Date().toISOString(),reset=Math.floor(Date.now()/1000)+86400;
 db.run("UPDATE machines SET discovery_json=? WHERE machine_id='a'",JSON.stringify({agentRuntimes:{grok:{quota:{observedAt:at,windows:[{bucket:'grok',window:'primary',usedPercent:4,remainingPercent:96,windowMinutes:10080,resetsAt:reset}]}}}}));
 service.record(event('a1',100,5));service.record(event('a1',102,2));service.record(event('a1',102,2,'reconnected'));
 const grok=service.read(workspaceId,'session','a1');
 assert.equal(grok.recorded?.totalTokens,70);assert.equal(grok.last.totalTokens,20);
 assert.equal(grok.accounts[0]?.windows[0].remainingPercent,96);assert.equal(grok.accounts[0]?.identityKnown,false);
 assert.equal(service.read(workspaceId,'machine','a','codex').accounts.length,0);
 assert.equal(service.read(workspaceId,'session','b1').accounts.length,0);
});

test('Cursor quota comes from its own account report, never from Grok; malformed reports are ignored',t=>{
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());
 const at=new Date().toISOString(),reset=Math.floor(Date.now()/1000)+86400;
 const grok={observedAt:at,windows:[{bucket:'grok',window:'primary',usedPercent:40,remainingPercent:60,windowMinutes:10080,resetsAt:reset}]};
 const cursorQuota={observedAt:at,planName:'Super',windows:[{bucket:'cursor',window:'primary',usedPercent:4.6,remainingPercent:95.4,windowMinutes:10080,resetsAt:reset}]};
 const set=(runtimes:unknown)=>db.run("UPDATE machines SET discovery_json=? WHERE machine_id='a'",JSON.stringify({agentRuntimes:runtimes}));
 set({grok:{quota:grok}});
 assert.equal(service.read(workspaceId,'machine','a','cursor').accounts.length,0);
 set({grok:{quota:grok},cursor:{cursorQuota}});
 const cursor=service.read(workspaceId,'machine','a','cursor').accounts as Array<{windows:Array<{remainingPercent:number}>;subscriptionType?:string;identityKnown:boolean}>;
 assert.equal(cursor.length,1);assert.equal(cursor[0]?.windows[0]?.remainingPercent,95.4);assert.equal(cursor[0]?.subscriptionType,'Super');assert.equal(cursor[0]?.identityKnown,false);
 assert.equal(service.read(workspaceId,'machine','a','grok').accounts[0]?.windows[0]?.remainingPercent,60);
 assert.equal(service.read(workspaceId,'machine','b','cursor').accounts.length,0);
 for(const state of ['login_required','missing','error','unverified']){set({cursor:{state,cursorQuota}});assert.equal(service.read(workspaceId,'machine','a','cursor').accounts.length,0);}
 set({cursor:{cursorQuota:{...cursorQuota,windows:[{...cursorQuota.windows[0],usedPercent:140}]}}});
 assert.equal(service.read(workspaceId,'machine','a','cursor').accounts.length,0);
 set({cursor:{cursorQuota:{...cursorQuota,windows:[{...cursorQuota.windows[0],bucket:'grok'}]}}});
 assert.equal(service.read(workspaceId,'machine','a','cursor').accounts.length,0);
});

test("repository usage includes worktrees exactly once while individual lanes and other scopes remain isolated", t => {
  const { db, workspaceId, service, at } = fixture(); t.after(() => db.close());
  for (const [id, machine, provider] of [["lane", "a", "codex"], ["other-agent", "a", "claude"], ["other-host", "b", "codex"]] as const) {
    db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at,repo_root,provider) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      id, workspaceId, machine, id, id, `/work/.a.worktrees/${id}`, id, at, at, "/work/a", provider);
    db.run(`INSERT INTO logical_sessions(logical_session_id,workspace_id,machine_id,project_id,title,managed,execution_state,reachability,created_at,updated_at) VALUES(?,?,?,?,?,1,'idle','live',?,?)`,
      id, workspaceId, machine, id, id, at, at);
  }
  db.run("UPDATE projects SET repo_root=canonical_root WHERE project_id='p-a'");
  db.run("UPDATE projects SET branch='feat/seo' WHERE project_id='lane'");
  db.run("INSERT INTO execution_segments(execution_segment_id,logical_session_id,machine_id,project_id,native_thread_id,created_at) VALUES('lane-segment','lane','a','lane','native-lane',?)", at);
  const summary = new RegistryService(db, config()).getSession({ workspaceId, userId: 'test', clientSessionId: 'test', email: 'test@example.test', csrfHash: '', expiresAt: at }, 'lane');
  assert.deepEqual([summary.canonicalRoot, summary.repoRoot, summary.projectRootAlias, summary.projectBranch], ['/work/.a.worktrees/lane', '/work/a', 'Project a', 'feat/seo']);
  service.quota("a", { accountKey: "a".repeat(64), observedAt: at, windows: [{ bucket: "codex", window: "secondary", windowMinutes: 10080, usedPercent: 10, resetsAt: Math.floor(Date.now()/1000)+86400 }] });
  for (const id of ["a1", "lane", "other-agent", "other-host"]) { service.record(event(id, 100, 2)); service.record(event(id, 100, 2)); }
  const family = service.read(workspaceId, "project", "p-a", "codex", true);
  assert.equal(family.recorded?.totalTokens, 40);
  assert.equal(family.quotaCycle?.recordedTokens, 40);
  assert.deepEqual(new Set(family.topSessions.map(s => s.id)), new Set(["a1", "lane"]));
  assert.equal(service.read(workspaceId, "project", "p-a").recorded?.totalTokens, 20);
  assert.equal(service.read(workspaceId, "project", "lane", "codex", true).recorded?.totalTokens, 20);
  assert.equal(service.read(workspaceId, "machine", "a").recorded?.totalTokens, 40);
  assert.throws(() => service.read("other-workspace", "project", "p-a", "codex", true));
  db.run("UPDATE logical_sessions SET deleted_at=? WHERE logical_session_id='lane'", at);
  assert.equal(service.read(workspaceId, "project", "p-a", "codex", true).recorded?.totalTokens, 20);
});

test("Claude cached quota survives discovery with an explicit failed-refresh marker and unchanged time",t=>{
 const {db,workspaceId,service,at}=fixture();t.after(()=>db.close());
 const registry=new RegistryService(db,config());
 const windows=[{bucket:"claude",window:"seven_day",windowMinutes:10080,usedPercent:37,resetsAt:Math.floor(Date.now()/1000)+86400}];
 const report=(refreshFailed:boolean)=>registry.updateDiscovery("a",{state:"ready",agentRuntimes:{claude:{installed:true,quotaAccountKey:"private",quota:{available:true,observedAt:at,refreshFailed,windows}}}});
 report(true);
 const result=service.read(workspaceId,"machine","a","claude");
 assert.equal(result.accounts[0]?.observedAt,at);
 assert.equal(result.accounts[0]?.windows[0]?.remainingPercent,63);
 assert.equal(result.accounts[0]?.stale,true);
 assert.equal((result.accounts[0] as {refreshFailed?:boolean}).refreshFailed,true);
 assert.equal(JSON.stringify(result).includes("private"),false);
 assert.equal(db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='a'")!.discovery_json.includes("private"),false);
 assert.deepEqual(service.read(workspaceId,"machine","b","claude").accounts,[]);
 report(false);
 assert.equal((service.read(workspaceId,"machine","a","claude").accounts[0] as {refreshFailed?:boolean}).refreshFailed,undefined);
});

test('Antigravity quota is scoped to its provider with stale snapshots retained explicitly',t=>{
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());
 const at=new Date(Date.now()-400000).toISOString(),reset=Math.floor(Date.now()/1000)+86400;
 const quota={observedAt:at,windows:[{bucket:'antigravity-gemini',window:'weekly',windowMinutes:10080,remainingPercent:98,resetsAt:reset},{bucket:'antigravity-3p',window:'5h',windowMinutes:300,remainingPercent:0,resetsAt:null}]};
 const set=()=>db.run("UPDATE machines SET discovery_json=? WHERE machine_id='a'",JSON.stringify({agentRuntimes:{antigravity:{antigravityQuota:quota}}}));set();
 const result=service.read(workspaceId,'machine','a','antigravity');assert.equal(result.accounts.length,1);assert.equal(result.accounts[0]!.windows.length,2);assert.equal(result.accounts[0]!.windows[1]!.resetsAt,null);assert.equal(result.accounts[0]!.stale,false);assert.equal(result.quotaCycle,null);
 assert.equal(service.read(workspaceId,'machine','a','cursor').accounts.length,0);
 Object.assign(quota,{refreshFailed:true});set();assert.equal(service.read(workspaceId,'machine','a','antigravity').accounts[0]!.stale,true);
});

test('Antigravity discovery retains recent quota and model catalog across host reconnects while clearing on logout',t=>{
 const {db,workspaceId,service}=fixture();t.after(()=>db.close());
 const registry=new RegistryService(db,config());
 const observedAt=new Date(Date.now()-60000).toISOString(),reset=Math.floor(Date.now()/1000)+86400;
 const quota={observedAt,windows:[{bucket:'antigravity-gemini',window:'weekly',windowMinutes:10080,remainingPercent:95,resetsAt:reset}]};
 const models=[{value:'gemini-4',name:'Gemini 4'}];
 registry.updateDiscovery('a',{state:'ready',agentRuntimes:{antigravity:{installed:true,version:'1.5.12',state:'ready',checkedAt:observedAt,modelCatalogReadAt:observedAt,antigravityModels:models,antigravityQuota:quota,capabilities:{models:true,usage:true}}}});
 // Host reconnects before async /usage and agy models re-run.
 registry.updateDiscovery('a',{state:'scanning',agentRuntimes:{antigravity:{installed:true,version:'1.5.12',state:'checking',checkedAt:new Date().toISOString(),capabilities:{}}}});
 const retained=service.read(workspaceId,'machine','a','antigravity');
 assert.equal(retained.accounts.length,1);assert.equal(retained.accounts[0]!.windows[0]!.remainingPercent,95);
 const storedAgy=JSON.parse(db.get<{discovery_json:string}>("SELECT discovery_json FROM machines WHERE machine_id='a'")!.discovery_json).agentRuntimes.antigravity;
 assert.deepEqual(storedAgy.antigravityModels,models);assert.equal(storedAgy.modelCatalogReadAt,observedAt);
 // Explicit login_required or antigravityQuotaCleared clears cached quota immediately.
 registry.updateDiscovery('a',{state:'ready',agentRuntimes:{antigravity:{installed:true,version:'1.5.12',state:'login_required',checkedAt:new Date().toISOString(),antigravityQuotaCleared:true,capabilities:{}}}});
 assert.equal(service.read(workspaceId,'machine','a','antigravity').accounts.length,0);
});

test("card summaries retain scoped totals and quotas without returning session breakdowns", t => {
  const {db,workspaceId,service,at}=fixture();t.after(()=>db.close());
  db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,repo_root,identity_hash,created_at,last_reported_at)
    VALUES('worktree',?,'a','worktree','Worktree','/work/a-tree','/work/a','worktree',?,?)`,workspaceId,at,at);
  db.run("UPDATE logical_sessions SET project_id='worktree' WHERE logical_session_id='a2'");
  db.transaction(()=>{
    service.record(event("a1",100,3));
    service.record(event("a2",100,4));
    service.record(event("b1",100,50));
  });
  const now = Math.floor(Date.now()/1000);
  service.quota("a",{observedAt:at,windows:[
    {bucket:"codex",window:"primary",windowMinutes:300,usedPercent:23,resetsAt:now+60},
    {bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:42,resetsAt:now+86400},
  ]});
  for (const [scope,id,includeWorktrees] of [["project","p-a",true],["project","p-a",false],["machine","a",false],["session","a1",false]] as const) {
    const summary=service.read(workspaceId,scope,id,"codex",includeWorktrees,true);
    const full=service.read(workspaceId,scope,id,"codex",includeWorktrees);
    for (const key of ["recorded","quotaCycle","observedSessions","totalSessions","firstObservedAt","lastObservedAt","discontinuities"] as const) {
      assert.deepEqual(summary[key],full[key],key);
    }
    assert.deepEqual(summary.accounts,scope==="machine" ? full.accounts : []);
    assert.deepEqual(summary.sessions,[]);
    assert.deepEqual(summary.topSessions,[]);
    assert.equal(summary.topWeeklySessions,null);
  }
  const targets = [
    {id:"p-b",includeWorktrees:false}, {id:"p-a",includeWorktrees:false},
    {id:"p-a",includeWorktrees:true}, {id:"worktree",includeWorktrees:false},
  ];
  function compareCards() {
    assert.deepEqual(service.projectSummaries(workspaceId,[{id:"missing",includeWorktrees:false},...targets]),
      targets.map(target => ({...target, usage:service.read(workspaceId,"project",target.id,"codex",target.includeWorktrees,true)})));
  }
  compareCards();
  assert.deepEqual(service.projectSummaries("other-workspace",targets),[]);
  const family=service.read(workspaceId,"project","p-a","codex",true,true);
  assert.equal(family.recorded?.totalTokens,70);
  assert.equal(family.quotaCycle?.recordedTokens,70);
  assert.throws(()=>service.read("other-workspace","project","p-a","codex",true,true));
  // Independent root and family scopes share sessions but not totals. Exercise
  // a boundary-crossing interval, missing token detail and a zero-observation project.
  db.run("UPDATE usage_intervals SET starts_at='2000-01-01T00:00:00.000Z' WHERE logical_session_id='a1'");
  db.run("UPDATE usage_intervals SET input_tokens=NULL WHERE logical_session_id='a2'");
  db.run("UPDATE logical_sessions SET deleted_at=? WHERE project_id='p-b'",at);
  compareCards();
  // Imported sessions can still use an account on their original host.
  db.run("UPDATE logical_sessions SET machine_id='b' WHERE logical_session_id='a1'");
  service.quota("b",{observedAt:at,windows:[{bucket:"codex",window:"secondary",windowMinutes:10080,usedPercent:20,resetsAt:now+3600}]});
  compareCards();
});

test("handoff project pages include related worktrees across providers and stay on the source host", t => {
  const { db, workspaceId, at } = fixture();
  t.after(() => db.close());
  const principal = { workspaceId, userId: "test-user", clientSessionId: "test-client", email: "test@example.test", csrfHash: "test", expiresAt: at };
  const insert = (id: string, machine: string, provider: string, path: string, repoRoot: string | null, removed = 0) =>
    db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,repo_root,identity_hash,provider,branch,worktree_removed,created_at,last_reported_at)
      VALUES(?,?,?,?,?,?,?,?,?,'feat/fixture',?,?,?)`, id, workspaceId, machine, id, id, path, repoRoot, id, provider, removed, at, at);
  insert("agy-main", "a", "antigravity", "/work/a", null);
  insert("agy-worktree", "a", "antigravity", "/lanes/test", "/work/a");
  insert("removed", "a", "antigravity", "/lanes/old", "/work/a", 1);
  insert("other-host", "b", "antigravity", "/work/a", "/work/a");
  insert("other-repo", "a", "claude", "/work/unrelated", null);
  const registry = new RegistryService(db, config());
  const page = registry.listProjectsPage(principal, { provider: "antigravity", limit: 1 }, "p-a");
  assert.deepEqual(page.providers, ["antigravity", "codex"]);
  assert.equal(page.total, 2);
  assert.equal(page.items[0]?.projectId, "agy-main");
  assert.ok(page.nextCursor);
  const next = registry.listProjectsPage(principal, { provider: "antigravity", limit: 1, cursor: page.nextCursor }, "p-a");
  assert.equal(next.items[0]?.projectId, "agy-worktree");
  assert.equal(next.items[0]?.branch, "feat/fixture");
  assert.deepEqual(registry.listProjectsPage(principal, { provider: "codex", limit: 1 }, "agy-worktree").items.map(project => project.projectId), ["p-a"]);
  assert.throws(() => registry.listProjectsPage(principal, { provider: "antigravity", limit: 1, cursor: page.nextCursor! }, "p-b"), { code: "INVALID_CURSOR" });
  assert.throws(() => registry.listProjectsPage({ ...principal, workspaceId: "other" }, { limit: 1 }, "p-a"), { code: "RESOURCE_NOT_FOUND" });
});

test("UsageService falls back to last turn counts when a baseline transition yields cached > input delta", t => {
  const { db, workspaceId, service, at } = fixture();
  t.after(() => db.close());
  service.record({
    logicalSessionId: "a1", nativeThreadId: "t-a1", appServerEpoch: "ep-1", occurredAt: at,
    payload: { usage: {
      total: { inputTokens: 150000, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 150000 },
      last: { inputTokens: 150000, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 150000 },
    } },
  });
  service.record({
    logicalSessionId: "a1", nativeThreadId: "t-a1", appServerEpoch: "ep-2", occurredAt: at,
    payload: { usage: {
      total: { inputTokens: 1090000, outputTokens: 7571, cachedInputTokens: 1080000, reasoningOutputTokens: 1000, totalTokens: 1097571 },
      last: { inputTokens: 120000, outputTokens: 1200, cachedInputTokens: 114000, reasoningOutputTokens: 300, totalTokens: 121200 },
    } },
  });
  const summary = service.read(workspaceId, "session", "a1");
  assert.equal(summary.discontinuities, 1);
  assert.deepEqual(summary.recorded, {
    inputTokens: 270000,
    outputTokens: 1200,
    cachedInputTokens: 114000,
    reasoningOutputTokens: 300,
    totalTokens: 271200,
  });
  const intervals = db.all<{ total_tokens: number; input_tokens: number; cached_input_tokens: number }>(
    "SELECT total_tokens, input_tokens, cached_input_tokens FROM usage_intervals WHERE logical_session_id='a1' ORDER BY id ASC",
  );
  assert.deepEqual(intervals.map(row => ({ ...row })), [
    { total_tokens: 150000, input_tokens: 150000, cached_input_tokens: 0 },
    { total_tokens: 121200, input_tokens: 120000, cached_input_tokens: 114000 },
  ]);
});
