import assert from 'node:assert/strict';
import test from 'node:test';
import {tmpdir} from 'node:os';
import {AcpConnection} from '../src/acp-connection.js';
import {classifyAcpAccess,antigravityAccessError} from '../src/acp-access-error.js';
import {AgentError} from '../src/errors.js';

test('account eligibility is not inferred from generic auth_required or permission errors',()=>{
 assert.equal(classifyAcpAccess({code:-32000,message:'Authentication required'}),undefined);
 assert.equal(classifyAcpAccess({code:403,message:'Permission denied'}),undefined);
 assert.equal(classifyAcpAccess('Account ineligible: not currently available in your location.'),'region');
 assert.equal(classifyAcpAccess({data:{reason:'UNSUPPORTED_REGION'}}),'region');
 assert.equal(classifyAcpAccess('Your account is not eligible for Antigravity'),'eligibility');
 assert.equal(classifyAcpAccess('No saved credentials'),'credentials');
 assert.equal(antigravityAccessError(new AgentError('ACP_REMOTE_ERROR','Native request rejected (-32000)'))?.code,'ANTIGRAVITY_AUTH_OR_ACCESS');
});
for(const diagnoseAccess of [true,false])test(`native diagnostics retain only a safe reason (opt-in ${diagnoseAccess})`,async t=>{
 const source=String.raw`
 process.stdin.once('data',data=>{
  const m=JSON.parse(data);
  process.stderr.write('token=private-secret Account ineligible: not currently available in your loca');
  setTimeout(()=>process.stderr.write('tion. account=private@example.test\n'),10);
  setTimeout(()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'Authentication required'}})+'\n'),40);
 });`;
 const c=new AcpConnection({executable:process.execPath,args:['-e',source],cwd:tmpdir(),diagnoseAccess,notification:()=>{},request:async()=>null,exit:()=>{}});
 c.start();t.after(()=>c.close());
 await assert.rejects(c.call('initialize',{},5000),(error:unknown)=>{
  assert.ok(error instanceof AgentError);
  assert.equal(error.code,'ACP_REMOTE_ERROR');assert.equal(error.details?.accessReason,diagnoseAccess?'region':undefined);
  assert.equal(JSON.stringify(error).includes('private'),false);assert.equal(error.message.includes('private'),false);
  return true;
 });
});
