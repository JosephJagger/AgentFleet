import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm, symlink, lstat, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { downloadFileReference,parseFileReferences,type FileDownloadContext } from '../src/file-transfers.js';
import type { PairingCredential } from '../src/types.js';
const CHUNK=1024*1024;
const ref=(data:Buffer)=>({id:'upl_'+'a'.repeat(32),name:'test.txt',relativePath:'test.txt',mimeType:'text/plain',size:data.length,sha256:createHash('sha256').update(data).digest('hex')});
const context:FileDownloadContext={pairing:{controlPlaneUrl:'https://uploads.test',machineId:'machine',agentToken:'token'} as PairingCredential,identity:{sign:()=> 'signed'},commandId:'cmd-1'};
async function fixture(t:import('node:test').TestContext){const root=await mkdtemp(join(tmpdir(),'host-file-test-'));t.after(()=>rm(root,{recursive:true,force:true}));return join(root,'test.txt');}

test('resumes a large file, validates all bytes, and reuses an already verified destination without network',async t=>{
  const path=await fixture(t),bytes=Buffer.alloc(5*CHUNK+71,65),f=ref(bytes),offsets:number[]=[];
  await writeFile(join(dirname(path),`.af-part-${f.sha256}`),bytes.subarray(0,CHUNK));
  t.mock.method(globalThis,'fetch',async(input:any,init:RequestInit)=>{
    const url=new URL(String(input)),offset=Number(url.pathname.split('/').at(-1));offsets.push(offset);
    assert.equal((init.headers as Record<string,string>)['x-agent-token'],'token');assert.equal(init.redirect,'error');
    return new Response(bytes.subarray(offset,offset+CHUNK));
  });
  await downloadFileReference(f,path,context);assert.deepEqual(await readFile(path),bytes);
  assert.deepEqual(offsets,[CHUNK,2*CHUNK,3*CHUNK,4*CHUNK,5*CHUNK]);
  await downloadFileReference(f,path,context);assert.equal(offsets.length,5);
  await assert.rejects(()=>lstat(join(dirname(path),`.af-part-${f.sha256}`)),{code:'ENOENT'});
});

test('corrupt downloads never publish a file; auth failures do not retry; network retries are bounded',async t=>{
  const path=await fixture(t),bytes=Buffer.from('original'),f=ref(bytes);let count=0;
  const fetch=t.mock.method(globalThis,'fetch',async()=>{count++;return new Response('modified');});
  await assert.rejects(()=>downloadFileReference(f,path,context),/checksum/);await assert.rejects(()=>readFile(path),{code:'ENOENT'});assert.equal(count,1);
  fetch.mock.mockImplementation(async()=>{count++;return new Response('',{status:401});});
  await assert.rejects(()=>downloadFileReference(f,path,context),/HTTP 401/);assert.equal(count,2);
  fetch.mock.mockImplementation(async()=>{count++;throw new TypeError('connection reset');});
  await assert.rejects(()=>downloadFileReference(f,path,context),/connection reset/);assert.equal(count,5);
});

test('refuses unsafe manifests, symlink destinations and existing files; abort stops downloads',async t=>{
  const path=await fixture(t),bytes=Buffer.from('hello'),f=ref(bytes);
  for(const relativePath of ['../test.txt','C:/test.txt','folder\\test.txt','NUL.txt'])assert.throws(()=>parseFileReferences([{...f,relativePath}]));
  assert.throws(()=>parseFileReferences([{...f,size:51*CHUNK}]));assert.throws(()=>parseFileReferences([f,f]));
  assert.deepEqual(parseFileReferences([f]),[f]);
  await writeFile(path,'different');await assert.rejects(()=>downloadFileReference(f,path,context));
  await rm(path);await writeFile(`${path}.target`,bytes);await symlink(`${path}.target`,path);
  await assert.rejects(()=>downloadFileReference(f,path,context),/destination/);
  await rm(path);const abort=new AbortController();abort.abort();
  let fetched=0;t.mock.method(globalThis,'fetch',async()=>{fetched++;return new Response(bytes);});
  await assert.rejects(()=>downloadFileReference(f,path,{...context,signal:abort.signal}));assert.equal(fetched,0);
});


test('partial-file symlinks and hard links cannot create or overwrite another file',async t=>{
  const path=await fixture(t),bytes=Buffer.from('hello'),f=ref(bytes),partial=join(dirname(path),`.af-part-${f.sha256}`),outside=`${path}.outside`;
  await symlink(outside,partial);await assert.rejects(()=>downloadFileReference(f,path,context));await assert.rejects(()=>lstat(outside),{code:'ENOENT'});
  await rm(partial);await writeFile(outside,'keep');await link(outside,partial);
  await assert.rejects(()=>downloadFileReference(f,path,context),/staging/);assert.equal(await readFile(outside,'utf8'),'keep');
});
