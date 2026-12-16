import test from 'node:test';
import assert from 'node:assert/strict';
import {updateNativeAntigravity} from '../src/native-provider-update.js';
import {AgentError} from '../src/errors.js';
import {parseProviderRuntimeRequest} from '../src/provider-runtime-policy.js';
const exe={executable:'/native/agy',prefix:[] as string[],version:'1.5.9'};
function fixture(){
 const controller=new AbortController(),phases:string[]=[],calls:string[]=[];
 let idle=true,admitted=false,updated=false,busy=false,version='1.5.9',updateError:Error|undefined,probeError:Error|undefined;
 const options={store:{tryBeginUpdate:async()=>{calls.push('admit');if(!idle)return false;admitted=true;return true;},finishUpdateAdmission:async()=>{calls.push('release');admitted=false;}},operationId:'op-native',expectedVersion:'1.5.9',signal:controller.signal,expiresAt:new Date(Date.now()+60000).toISOString(),progress:async(r:Record<string,unknown>)=>{phases.push(String(r.phase));},activate:async(work:()=>Promise<Record<string,unknown>>)=>{assert.equal(admitted,true);if(busy){busy=false;throw new AgentError('PROVIDER_NATIVE_BUSY','in use');}return work();}};
 const deps={detect:async()=>{calls.push('detect');return {...exe,version};},version:async()=>{calls.push('version');return updated?'1.5.10':version;},update:async(e:typeof exe)=>{assert.deepEqual(e,exe);assert.equal(admitted,true);calls.push('update');if(updateError)throw updateError;updated=true;},probe:async()=>{calls.push('probe');assert.equal(updated,true);if(probeError)throw probeError;},sleep:async(_ms:number,signal?:AbortSignal)=>{calls.push('sleep');assert.equal(admitted,false);signal?.throwIfAborted();idle=true;}};
 return {options,deps,calls,phases,controller,isAdmitted:()=>admitted,setIdle:(v:boolean)=>{idle=v;},setBusy:()=>{busy=true;},setVersion:(v:string)=>{version=v;},failUpdate:()=>{updateError=new AgentError('PROVIDER_UPDATE_FAILED','failed');},failProbe:()=>{probeError=new AgentError('ACP_INCOMPATIBLE','failed');}};
}
test('native update request has a fixed provider, action and observed-version guard',()=>{
 const q={action:'update-native',provider:'antigravity',expectedVersion:'1.5.9'};
 assert.deepEqual(parseProviderRuntimeRequest(q),q);
 for(const bad of [{...q,provider:'codex'},{...q,expectedVersion:'latest'},{...q,expectedVersion:'1.5.9;echo x'},{...q,url:'https://evil'},{...q,path:'/tmp/agy'},{...q,args:['--force']}])assert.throws(()=>parseProviderRuntimeRequest(bad));
});
test('waits locally without draining running tasks, invokes once and verifies the installed version and ACP',async()=>{
 const f=fixture();f.setIdle(false);const r=await updateNativeAntigravity(f.options,f.deps);
 assert.equal(r.version,'1.5.10');assert.equal(r.updated,true);assert.equal(r.protocolVerified,true);
 assert.deepEqual(f.calls,['admit','sleep','admit','detect','version','update','version','probe','release']);
 assert.deepEqual(f.phases,['waiting_idle','updating','verifying']);assert.equal(f.isAdmitted(),false);
});
test('native terminal occupancy releases admission while waiting and never terminates that client',async()=>{
 const f=fixture();f.setBusy();await updateNativeAntigravity(f.options,f.deps);
 assert.ok(f.phases.includes('waiting_native'));assert.equal(f.calls.filter(x=>x==='update').length,1);assert.equal(f.calls.filter(x=>x==='release').length,2);
});
for(const failure of ['version','update','probe'] as const)test(`failed ${failure} cannot become a successful update or automatic retry`,async()=>{
 const f=fixture();if(failure==='version')f.setVersion('1.5.10');if(failure==='update')f.failUpdate();if(failure==='probe')f.failProbe();
 await assert.rejects(updateNativeAntigravity(f.options,f.deps));assert.equal(f.isAdmitted(),false);assert.equal(f.calls.filter(x=>x==='update').length,failure==='version'?0:1);assert.equal(f.calls.includes('sleep'),false);
});
test('shutdown or expired confirmation cannot dispatch an update',async()=>{
 const f=fixture();f.controller.abort();await assert.rejects(updateNativeAntigravity(f.options,f.deps));assert.equal(f.calls.includes('update'),false);
 const g=fixture();g.options.expiresAt='2000-01-01T00:00:00Z';await assert.rejects(updateNativeAntigravity(g.options,g.deps),{code:'PROVIDER_UPDATE_EXPIRED'});assert.equal(g.calls.length,0);
});

test('native subprocess updates the selected executable and probes ACP without a task or credentials',async t=>{
 const {mkdtemp,writeFile,readFile,rm}=await import('node:fs/promises');const {join}=await import('node:path');const {tmpdir}=await import('node:os');
 const dir=await mkdtemp(join(tmpdir(),'native-update-fixture-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const script=join(dir,'agy.cjs'),state=join(dir,'version'),log=join(dir,'calls');await writeFile(state,'1.5.9');
 await writeFile(script,`const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');if(args[0]==='--version')console.log(fs.readFileSync(${JSON.stringify(state)},'utf8'));else if(args[0]==='update')fs.writeFileSync(${JSON.stringify(state)},'1.5.10');else if(args[0]==='acp')require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},m.method+'\\n');if(m.method!=='initialize')process.exit(9);console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1,agentCapabilities:{}}}));});else process.exit(8);`);
 const f=fixture();const actual=await updateNativeAntigravity(f.options,{detect:async()=>({executable:process.execPath,prefix:[script],version:'1.5.9'})});
 assert.equal(actual.version,'1.5.10');assert.equal(actual.protocolVerified,true);
 const calls=await readFile(log,'utf8');assert.match(calls,/initialize/);assert.equal(calls.includes('session/prompt'),false);assert.equal(calls.includes('login'),false);assert.equal(calls.match(/\["update"\]/g)?.length,1);assert.equal(f.isAdmitted(),false);
});
