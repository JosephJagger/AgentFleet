import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkDevinAuth,devinEnvironment} from '../src/devin-native.js';

test('Devin strips Desktop host auth routing without changing native credentials or model settings',()=>{
 const source={ACP_BACKEND:'desktop',WINDSURF_API_KEY:'test-key',DEVIN_MODEL:'native-choice',PATH:'/bin'};
 assert.deepEqual(devinEnvironment(source),{WINDSURF_API_KEY:'test-key',DEVIN_MODEL:'native-choice',PATH:'/bin'});
 assert.equal(source.ACP_BACKEND,'desktop');
});
for(const outcome of ['ready','signed-out','broken'])test(`Devin read-only authentication: ${outcome}`,async t=>{
 const dir=await mkdtemp(join(tmpdir(),'devin-auth-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'auth.cjs');
 await writeFile(file,`const assert=require('node:assert/strict');assert.deepEqual(process.argv.slice(2),['auth','status','--process-model','in-process']);console.log(${JSON.stringify(outcome==='ready'?'Logged in.':outcome==='signed-out'?'Not logged in. Credentials path: private':'Network unavailable: private-token')});process.exit(${outcome==='ready'?0:1});`);
 const owned=new Set<number>();const pending=checkDevinAuth({executable:process.execPath,prefix:[file],version:'fixture'},owned);
 assert.equal(owned.size,1);
 if(outcome==='ready')await pending;
 else await assert.rejects(pending,(e:{code?:string;message?:string})=>{assert.equal(e.code,outcome==='signed-out'?'DEVIN_LOGIN_REQUIRED':'DEVIN_AUTH_CHECK_FAILED');assert.equal(e.message?.includes('private'),false);return true;});
 assert.equal(owned.size,0);
});
