import test from 'node:test';
import assert from 'node:assert/strict';
import {createMultiRuntime} from '../src/multi-runtime.js';
import {AcpRuntime} from '../src/acp-runtime.js';
import type {AppServerCallbacks} from '../src/app-server.js';
for(const fail of [false,true])test(`Antigravity update pauses only its adapter and restores discovery after outcome: failure=${fail}`,async t=>{
 const calls:string[]=[];
 t.mock.method(AcpRuntime.prototype,'assertUpdateIdle',async function(this:AcpRuntime){calls.push('idle:'+this.provider);});
 t.mock.method(AcpRuntime.prototype,'stop',async function(this:AcpRuntime){calls.push('stop:'+this.provider);});
 t.mock.method(AcpRuntime.prototype,'start',async function(this:AcpRuntime){calls.push('start:'+this.provider);});
 t.mock.method(AcpRuntime.prototype,'listThreads',async function(this:AcpRuntime){calls.push('scan:'+this.provider);return [];});
 const runtime=createMultiRuntime({onCatalogChanged:()=>{calls.push('changed');}} as unknown as AppServerCallbacks,{codexReadable:false});
 const work=runtime.withAntigravityUpdate!(async()=>{calls.push('update');await runtime.listThreads();assert.equal(calls.includes('scan:antigravity'),false);if(fail)throw Error('updater failed');return {ok:true};});
 if(fail)await assert.rejects(work,/updater failed/);else assert.deepEqual(await work,{ok:true});
 assert.deepEqual(calls.filter(c=>c.startsWith('stop:')),['stop:antigravity']);
 assert.deepEqual(calls.filter(c=>c.startsWith('start:')),['start:antigravity']);assert.ok(calls.indexOf('stop:antigravity')<calls.indexOf('update'));assert.ok(calls.indexOf('start:antigravity')>calls.indexOf('update'));assert.ok(calls.includes('changed'));
});
