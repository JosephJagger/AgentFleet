#!/usr/bin/env node
// No live CODEX_HOME, account credentials, prompts or project files are used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
const [executable, expectedVersion = '0.171.0'] = process.argv.slice(2);
if (!executable || !/^\d+\.\d+\.\d+$/.test(expectedVersion)) throw Error('Usage: node scripts/probe-codex-native-parity.mjs /absolute/path/to/codex [version]');
const home = await mkdtemp(join(tmpdir(), 'af-native-parity-'));
const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: home };
const pending = new Map(); let nextId = 0;
const child = spawn(resolve(executable), ['app-server','--stdio'], {cwd:home,env,stdio:['pipe','pipe','ignore']});
const rejectAll = error => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); } pending.clear(); };
child.on('error', rejectAll);
child.on('exit', () => rejectAll(Error('Isolated Codex exited')));
const lines = createInterface({input:child.stdout});
lines.on('line', line => {
  let response; try { response = JSON.parse(line); } catch { return; }
  const request = pending.get(response.id); if (!request) return;
  pending.delete(response.id); clearTimeout(request.timer);
  if (response.error) request.reject(Error(`Native RPC rejected with code ${response.error.code}`));
  else request.resolve(response.result);
});
function rpc(method,params) {
  const id=++nextId;
  return new Promise((resolve,reject) => {
    const timer=setTimeout(()=>{pending.delete(id);reject(Error(`Timed out: ${method}`));},20000);
    pending.set(id,{resolve,reject,timer});
    child.stdin.write(JSON.stringify({id,method,params})+'\n');
  });
}
try {
  const init=await rpc('initialize',{clientInfo:{name:'agentfleet-parity-test',version:'1'},capabilities:{experimentalApi:true}});
  assert.equal(init.userAgent.split(' ')[0]?.split('/').at(-1), expectedVersion);
  child.stdin.write('{"method":"initialized"}\n');
  const initial=await rpc('modelProvider/list',{}); assert.equal(initial.defaultProviderId,'openai');
  const settings={type:'customGateway',name:'Parity isolated test',baseUrl:'https://example.invalid/v1',envKey:'AF_PARITY_TEST_KEY'};
  const saved=await rpc('modelProvider/config/write',{settings});
  const providerId=saved.provider.id; assert.equal(saved.provider.settings.auth.envKey,settings.envKey);
  const edited=await rpc('modelProvider/config/write',{settings:{type:'customGateway',providerId,name:'Parity edited',baseUrl:settings.baseUrl}});
  assert.equal(edited.provider.settings.auth.envKey,settings.envKey,'Omission must preserve auth');
  const selected=await rpc('modelProvider/default/set',{providerId}); assert.equal(selected.status,'ok');
  const listed=await rpc('modelProvider/list',{}); assert.equal(listed.defaultProviderId,providerId);
  const thread=await rpc('thread/start',{cwd:home,model:'test-model',modelProvider:providerId,approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:'workspace-write'});
  assert.equal(thread.approvalsReviewer,'auto_review'); assert.equal(thread.approvalPolicy,'on-request');
  // Acceptance is not proof of restart persistence or of any model's risk decision.
  assert.deepEqual(await rpc('thread/settings/update',{threadId:thread.thread.id,summary:'concise',approvalsReviewer:'auto_review'}),{});
  console.log(JSON.stringify({version:expectedVersion,providerList:true,gatewayWrite:true,authPreserved:true,defaultProvider:true,guardianAccepted:true,threadSettingsAccepted:true,promptsSent:0}));
} finally {
  lines.close();
  if (child.exitCode===null && child.signalCode===null) {
    const exit=once(child,'exit'); child.kill();
    const timer=setTimeout(()=>child.kill('SIGKILL'),5000); timer.unref();
    await exit; clearTimeout(timer);
  }
  rejectAll(Error('Probe complete'));
  await rm(home,{recursive:true,force:true});
}
