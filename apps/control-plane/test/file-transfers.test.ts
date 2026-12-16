import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildControlPlane, cookieFromSetCookie, csrfHeaders } from './server-fixture.js';
import { loadConfig } from '../src/config.js';
import { FileTransfers, FILE_CHUNK_BYTES, resolveFileReferences, bindFileReferences } from '../src/file-transfers.js';
import type { Principal } from '../src/auth.js';
import { sha256, nowIso, futureIso } from '../src/crypto.js';

async function fixture(t: import('node:test').TestContext) {
  const dir=await mkdtemp(join(tmpdir(),'file-transfer-test-'));
  const origin='http://upload.test', password='attachment-test-password';
  const result=await buildControlPlane({...loadConfig({AUTH_MODE:'password',ADMIN_EMAIL:'upload@example.test',ADMIN_PASSWORD:password,PUBLIC_ORIGIN:origin,COOKIE_SECURE:'false',LOG_LEVEL:'silent'}),databasePath:':memory:'});
  t.after(async()=>{await result.app.close();await rm(dir,{recursive:true,force:true});});
  const {db,app}=result;
  const login=await app.inject({method:'POST',url:'/api/auth/login',headers:{origin},payload:{email:'upload@example.test',password}});
  const headers={cookie:cookieFromSetCookie(login.headers['set-cookie']),...csrfHeaders(login.json().csrfToken,origin)};
  const user=db.get<{user_id:string;client_session_id:string;workspace_id:string}>('SELECT user_id,client_session_id,workspace_id FROM client_sessions')!;
  const p={userId:user.user_id,workspaceId:user.workspace_id,clientSessionId:user.client_session_id} as Principal;
  const key=generateKeyPairSync('ed25519');const publicKey=key.publicKey.export({type:'spki',format:'pem'}).toString();
  db.run(`INSERT INTO machines(machine_id,workspace_id,public_key_spki,public_key_fingerprint,name,platform,platform_release,architecture,agent_version,compatibility,reachability,capacity,created_at,updated_at,last_heartbeat_at) VALUES('m',?,?,'fp','host','linux','24','x64','0.30.177','compatible','online','idle',?,?,?)`,p.workspaceId,publicKey,nowIso(),nowIso(),nowIso());
  db.run(`INSERT INTO projects(project_id,workspace_id,machine_id,external_id,alias,canonical_root,identity_hash,created_at,last_reported_at) VALUES('p',?,'m','p','project','/tmp/uploads','hash',?,?)`,p.workspaceId,nowIso(),nowIso());
  const created=await app.inject({method:'POST',url:'/api/sessions',headers,payload:{machineId:'m',projectId:'p',title:'uploads'}});
  assert.equal(created.statusCode,200,created.body);const session=created.json();
  const store=new FileTransfers(db,join(dir,'db.sqlite'));
  return {...result,store,p,session,headers,key,dir};
}
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const metadata=(bytes:Buffer,name='report.txt')=>({name,relativePath:`docs/${name}`,mimeType:'text/plain',size:bytes.length,sha256:digest(bytes)});

test('large uploads resume confirmed chunks, verify bytes, isolate ownership, and command JSON contains references only',async t=>{
  const {db,store,p,session,key,dir}=await fixture(t),sid=session.logicalSessionId;
  const bytes=Buffer.alloc(5*FILE_CHUNK_BYTES+13,97),meta=metadata(bytes);
  const first=store.create(p,sid,meta);
  assert.throws(()=>resolveFileReferences(db,p,sid,[first.id]),/上传/);
  await store.chunk(p,sid,first.id,0,bytes.subarray(0,FILE_CHUNK_BYTES));
  assert.equal(store.create(p,sid,meta).received,FILE_CHUNK_BYTES);
  const restarted=new FileTransfers(db,join(dir,'db.sqlite'));
  await restarted.chunk(p,sid,first.id,0,bytes.subarray(0,FILE_CHUNK_BYTES));
  await assert.rejects(()=>store.chunk(p,sid,first.id,0,Buffer.alloc(FILE_CHUNK_BYTES,98)),/differs/);
  await assert.rejects(()=>store.complete(p,sid,first.id),/上传完成/);
  for(let offset=FILE_CHUNK_BYTES;offset<bytes.length;offset+=FILE_CHUNK_BYTES)await store.chunk(p,sid,first.id,offset,bytes.subarray(offset,offset+FILE_CHUNK_BYTES));
  const ready=await store.complete(p,sid,first.id);assert.equal(ready.state,'ready');
  assert.throws(()=>store.status({...p,userId:'someone-else'},sid,first.id));
  assert.throws(()=>resolveFileReferences(db,p,'other-session',[first.id]));
  const refs=resolveFileReferences(db,p,sid,[first.id]);
  assert.equal(refs[0]?.sha256,meta.sha256);assert.ok(JSON.stringify(refs).length<500);
  db.run(`INSERT INTO commands(command_id,client_mutation_id,payload_hash,workspace_id,actor_user_id,actor_client_session_id,logical_session_id,execution_segment_id,type,precondition_json,payload_json,created_at,expires_at) VALUES('cmd-file','mutation-file','hash',?,?,?,?,?,'turn.start','{}','{}',?,?)`,p.workspaceId,p.userId,p.clientSessionId,sid,session.executionSegmentId,nowIso(),futureIso(3600));
  bindFileReferences(db,refs,'cmd-file');
  db.run("INSERT INTO command_projection(command_id,state,updated_at) VALUES('cmd-file','queued',?)",nowIso());
  db.run('INSERT INTO machine_credentials(credential_id,machine_id,token_hash,created_at,expires_at) VALUES(?,?,?,?,?)','cred','m',sha256('secret'),nowIso(),futureIso(3600));
  const timestamp=nowIso(),signature=sign(null,Buffer.from(`file-chunk\n${first.id}\ncmd-file\n0\n${timestamp}`),key.privateKey).toString('base64');
  assert.deepEqual(await store.download(first.id,'cmd-file',0,'m','secret',timestamp,signature),bytes.subarray(0,FILE_CHUNK_BYTES));
  await assert.rejects(()=>store.download(first.id,'cmd-file',0,'m','wrong',timestamp,signature));
  await assert.rejects(()=>store.download(first.id,'cmd-other',0,'m','secret',timestamp,signature));
  await store.remove(p,sid,first.id);assert.equal(store.status(p,sid,first.id).state,'ready','sent attachments cannot be removed by draft cancellation');
  db.run('UPDATE file_transfers SET expires_at=? WHERE upload_id=?','2000-01-01',first.id);
  await store.cleanup();assert.ok(db.get('SELECT 1 FROM file_transfers WHERE upload_id=?',first.id),'queued delivery is retained');
  db.run("UPDATE command_projection SET state='applied' WHERE command_id='cmd-file'");await store.cleanup();
  assert.equal(db.get('SELECT 1 FROM file_transfers WHERE upload_id=?',first.id),undefined);
});

test('invalid checksum, old/offline agents, unsafe paths and quota fail without starting a task',async t=>{
  const {db,store,p,session}=await fixture(t),sid=session.logicalSessionId;
  const bytes=Buffer.from('hello'),meta=metadata(bytes);
  for(const path of ['../report.txt','C:/report.txt','a\\report.txt','a/CON.txt'])assert.throws(()=>store.create(p,sid,{...meta,relativePath:path,name:path.split('/').at(-1)}));
  assert.throws(()=>store.create(p,sid,{...meta,size:50*FILE_CHUNK_BYTES+1}));
  db.run("UPDATE machines SET agent_version='0.30.176'");assert.throws(()=>store.create(p,sid,meta),/0.30.177/);
  db.run("UPDATE machines SET agent_version='0.30.177',reachability='offline'");assert.throws(()=>store.create(p,sid,meta),/离线/);
  db.run("UPDATE machines SET reachability='online'");
  const row=store.create(p,sid,{...meta,sha256:'0'.repeat(64)});await store.chunk(p,sid,row.id,0,bytes);
  await assert.rejects(()=>store.complete(p,sid,row.id),/校验失败/);await store.remove(p,sid,row.id);
  assert.throws(()=>store.status(p,sid,row.id));
  for(let i=0;i<10;i++)store.create(p,sid,{...meta,name:`${i}.txt`,relativePath:`${i}.txt`,size:50*FILE_CHUNK_BYTES});
  assert.throws(()=>store.create(p,sid,meta),/空间已满/);
});

test('binary upload routes enforce CSRF, session scope and request size',async t=>{
  const {app,db,p,headers,session}=await fixture(t),sid=session.logicalSessionId;
  const bytes=Buffer.from('bounded binary body'),meta=metadata(bytes);
  const create=await app.inject({method:'POST',url:`/api/sessions/${sid}/uploads`,headers,payload:meta});
  assert.equal(create.statusCode,200,create.body);const id=create.json().id;
  const url=`/api/sessions/${sid}/uploads/${id}/chunks/0`;
  const bad=await app.inject({method:'PUT',url,headers:{cookie:headers.cookie,'content-type':'application/octet-stream'},payload:bytes});assert.equal(bad.statusCode,403);
  const put=await app.inject({method:'PUT',url,headers:{...headers,'content-type':'application/octet-stream'},payload:bytes});assert.equal(put.statusCode,200,put.body);
  const finish=await app.inject({method:'POST',url:`/api/sessions/${sid}/uploads/${id}/complete`,headers,payload:{}});assert.equal(finish.statusCode,200,finish.body);
  const oversized=await app.inject({method:'PUT',url,headers:{...headers,'content-type':'application/octet-stream'},payload:Buffer.alloc(FILE_CHUNK_BYTES+1)});assert.equal(oversized.statusCode,413);
  assert.ok(resolveFileReferences(db,p,sid,[id])[0]);
  const deleted=await app.inject({method:'DELETE',url:`/api/sessions/${sid}/uploads/${id}`,headers,payload:{}});assert.equal(deleted.statusCode,200,deleted.body);
});

test('turn commands bind ready references without embedding bytes, remain idempotent, and reject forged manifests',async t=>{
  const {app,db,store,p,session,headers}=await fixture(t),sid=session.logicalSessionId;
  db.run('UPDATE machines SET command_types_json=?,permission_profiles=1,codex_catalog_json=?',JSON.stringify(['turn.start','turn.queue']),JSON.stringify({models:[{model:'test-model',displayName:'Test',efforts:['medium'],defaultEffort:'medium',isDefault:true}],modes:['default'],fileInput:true,fetchedAt:nowIso()}));
  const bytes=Buffer.from('upload is not command content'),meta=metadata(bytes),upload=store.create(p,sid,meta);
  await store.chunk(p,sid,upload.id,0,bytes);await store.complete(p,sid,upload.id);
  const lease=await app.inject({method:'POST',url:`/api/sessions/${sid}/control-lease`,headers,payload:{expectedVersion:0}});assert.equal(lease.statusCode,200,lease.body);
  const payload={clientMutationId:'file-command-test-1',controlLeaseId:lease.json().leaseId,type:'turn.start',precondition:{executionSegmentId:session.executionSegmentId,threadControlVersion:session.threadControlVersion,expectedActiveTurnId:null,projectLeaseVersion:session.projectLeaseVersion},payload:{prompt:'',attachmentRefs:[upload.id]}};
  const send=()=>app.inject({method:'POST',url:`/api/sessions/${sid}/commands`,headers,payload});
  const result=await send();assert.equal(result.statusCode,202,result.body);
  const content=db.get<{body_json:string}>("SELECT body_json FROM command_contents ORDER BY created_at DESC LIMIT 1")!.body_json;
  assert.equal(content.includes(bytes.toString('base64')),false);assert.equal(content.includes('attachmentRefs'),false);
  assert.deepEqual(JSON.parse(content).fileReferences,[{id:upload.id,...meta}]);
  assert.equal(db.get<{count:number}>('SELECT COUNT(*) AS count FROM file_transfer_commands')!.count,1);
  assert.equal((await send()).statusCode,200);assert.equal(db.get<{count:number}>('SELECT COUNT(*) AS count FROM commands')!.count,1);
  const forged=await app.inject({method:'POST',url:`/api/sessions/${sid}/commands`,headers,payload:{...payload,clientMutationId:'file-command-forged',payload:{prompt:'file',fileReferences:[{id:upload.id,...meta}]}}});assert.equal(forged.statusCode,400,forged.body);
});
