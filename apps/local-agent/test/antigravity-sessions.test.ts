import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile,stat,symlink,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {listAntigravityLocalSessions,createAntigravityWorkspaceReader} from '../src/antigravity-sessions.js';

test('discovers empty native workspace summaries without opening conversation bodies or changing the index',async t=>{
 const root=await mkdtemp(join(tmpdir(),'agy-catalog-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=join(root,'项目 with spaces');await mkdir(cwd);await mkdir(join(root,'conversations'));
 const index=join(root,'conversation_summaries.db'),db=new DatabaseSync(index);
 db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT, nesting_depth INTEGER, step_count INTEGER, raw_summary BLOB)');
 const insert=db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,0,zeroblob(1000000))');
 const id=(n:number)=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
 const uri=pathToFileURL(cwd).href;
 for(let n=1;n<=8;n++)await writeFile(join(root,'conversations',id(n)+'.db'),'not a database: must never be opened during discovery');
 insert.run(id(1),'',JSON.stringify([uri]),'',0);
 insert.run(id(2),'Child',JSON.stringify([uri]),id(1),1);
 insert.run(id(3),'Missing directory',JSON.stringify([pathToFileURL(join(root,'removed')).href]),'',0);
 insert.run(id(4),'Remote',JSON.stringify(['https://example.com/project']),'',0);
 insert.run(id(5),'Invalid','not json','',0);
 insert.run(id(6),'Multi-folder',JSON.stringify([uri,uri+'/other']),'',0);
 insert.run(id(7),'Nested',JSON.stringify([uri]),'',1);
 insert.run(id(9),'Orphan',JSON.stringify([uri]),'',0);
 insert.run('../escape','Unsafe ID',JSON.stringify([uri]),'',0);
 insert.run(id(8),'Named session',JSON.stringify([uri]),'',0);
 db.close();const before=await readFile(index);
 const rows=await listAntigravityLocalSessions(root);
 assert.deepEqual(rows,[{id:id(1),cwd,title:'Antigravity'},{id:id(8),cwd,title:'Named session'}]);
 assert.deepEqual(await readFile(index),before);
 await rm(join(root,'conversations',id(1)+'.db'));assert.equal((await listAntigravityLocalSessions(root)).length,1);
});

test('missing store creates nothing and incompatible/corrupt stores fail without claiming an empty catalog',async t=>{
 const root=await mkdtemp(join(tmpdir(),'agy-missing-'));t.after(()=>rm(root,{recursive:true,force:true}));
 assert.deepEqual(await listAntigravityLocalSessions(root),[]);
 const path=join(root,'conversation_summaries.db');await assert.rejects(stat(path),{code:'ENOENT'});
 await writeFile(path,'broken');await assert.rejects(listAntigravityLocalSessions(root),{code:'ANTIGRAVITY_CATALOG_UNAVAILABLE'});
 await rm(path);const db=new DatabaseSync(path);db.exec('CREATE TABLE other(id TEXT)');db.close();
 await assert.rejects(listAntigravityLocalSessions(root),{code:'ANTIGRAVITY_CATALOG_UNAVAILABLE'});
});

test('terminal workspace discovery works without conversations, rejects unrelated logs and bounds reads',async t=>{
 const root=await mkdtemp(join(tmpdir(),'agy-workspaces-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const log=join(root,'log'),a=join(root,'Shopify'),b=join(root,'项目 with spaces');
 await Promise.all([mkdir(log),mkdir(a),mkdir(b)]);
 const marker=(cwd:string)=>`I1117 16:53:06.148587       1 manager.go:556] Initializing CLI store manager for workspace ${cwd}\n`;
 const first=join(log,'cli-20261117_165039.log');await writeFile(first,marker(a));
 await writeFile(join(log,'cli-20261117_165306.log'),marker(b));
 await writeFile(join(log,'acp-server-20261117_165021-123.log'),marker(root));
 await writeFile(join(log,'cli-20261117_170000.log'),'User text: '+marker(root)+marker('../relative')+marker(join(root,'removed')));
 await writeFile(join(log,'cli-20261117_170001.log'),'x'.repeat(32768)+'\n'+marker(root));
 await writeFile(join(root,'external.log'),marker(root));await symlink(join(root,'external.log'),join(log,'cli-20261117_170002.log'));
 const read=createAntigravityWorkspaceReader(root);
 assert.deepEqual((await read()).sort(),[a,b].sort());
 assert.deepEqual((await read()).sort(),[a,b].sort(),'cached read keeps directories');
 await rm(a,{recursive:true});assert.deepEqual(await read(),[b],'removed directory is not rediscovered');
 await writeFile(first,'startup pending\n');await appendFile(first,marker(root));
 assert.deepEqual((await read()).sort(),[root,b].sort(),'changed startup log refreshes cached metadata');
 assert.deepEqual(await listAntigravityLocalSessions(root),[],'no synthetic conversation is written');
});

test('native rename preserves annotations, rejects changed names and unsafe targets', async t => {
  const {writeAntigravityTitle, readAntigravityTitle} = await import('../src/antigravity-title.js');
  const root = await mkdtemp(join(tmpdir(), 'agy-title-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const id = '00000000-0000-0000-0000-000000000001';
  const dir = join(root, 'annotations'), path = join(dir, id + '.pbtxt');
  await mkdir(dir);
  await writeFile(path, 'pinned:true title:"old" tags:"title: untouched"');
  const title = '移动端 "编辑"';
  await writeAntigravityTitle(id, title, 'old', root);
  assert.equal(await readFile(path, 'utf8'), 'pinned:true title:' + JSON.stringify(title) + ' tags:"title: untouched"');
  assert.equal(await readAntigravityTitle(id, root), title);
  await assert.rejects(writeAntigravityTitle(id, 'stale', 'old', root), {code:'THREAD_NAME_CONFLICT'});
  await writeFile(path, 'unknown:{ title:"nested" }');
  await assert.rejects(writeAntigravityTitle(id, 'unsafe', 'nested', root), {code:'THREAD_NAME_CONFLICT'});
  assert.equal(await readFile(path,'utf8'), 'unknown:{ title:"nested" }');
  await rm(path);
  await writeAntigravityTitle(id, 'first', 'preview', root);
  assert.equal((await readFile(path,'utf8')).trim(), 'title:"first"');
  await assert.rejects(writeAntigravityTitle('../other','unsafe','',root), {code:'THREAD_NAME_CONFLICT'});
});
