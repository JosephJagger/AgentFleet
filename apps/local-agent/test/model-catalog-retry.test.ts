import assert from "node:assert/strict";
import test from "node:test";
import { SessionAppServer } from "../src/session-app-server.js";
import { CodexAppServer, type AppServerCallbacks, type AppServerClient } from "../src/app-server.js";
import type { CodexCatalog } from "../src/codex-settings.js";
const failed = (): CodexCatalog => ({models:[],modes:[],fetchedAt:"2026-11-12T00:00:00Z",error:"model/list did not respond in time"});
const ready = (): CodexCatalog => ({models:[{model:"host-model",displayName:"Host model",efforts:["low"],defaultEffort:"low"}],modes:["default"],fetchedAt:"2026-11-12T00:01:00Z"});
const flush = async () => { for(let i=0;i<20;i++) await Promise.resolve(); };
function fixture(read: () => Promise<void>) {
  let catalog=failed(), changes=0, readers=0;
  const server = new SessionAppServer({onModelsChanged:()=>{changes++;}} as unknown as AppServerCallbacks,(_cb,epoch)=>{
    readers++;
    return {appServerEpoch:epoch,start:async()=>{},stop:async()=>{},getCodexCatalog:()=>catalog,
      refreshCodexCatalog:async(modelsOnly:boolean)=>{assert.equal(modelsOnly,true);await read();},
    } as unknown as AppServerClient;
  });
  return {server,set:(next:CodexCatalog)=>{catalog=next;},changes:()=>changes,readers:()=>readers};
}
test("startup failure recovers once, notifies registry, and never creates task writers",async t=>{
 t.mock.timers.enable({apis:["setTimeout"]});
 let reads=0;const f=fixture(async()=>{reads++;f.set(ready());});
 await f.server.start(); t.mock.timers.tick(4_999);await flush();assert.equal(reads,0);
 t.mock.timers.tick(1);await flush();assert.equal(reads,1);assert.equal(f.changes(),1);
 t.mock.timers.tick(600_000);await flush();assert.equal(reads,1);assert.equal(f.readers(),1);
 await f.server.stop();
});
test("unreachable model reader stops after three backed-off attempts; explicit retry still works",async t=>{
 t.mock.timers.enable({apis:["setTimeout"]});let reads=0;const f=fixture(async()=>{reads++;});
 await f.server.start();for(const wait of [5_000,30_000,120_000]){t.mock.timers.tick(wait);await flush();}
 assert.equal(reads,3);assert.equal(f.changes(),0,"repeated failures do not resend registry snapshots");t.mock.timers.tick(86_400_000);await flush();assert.equal(reads,3);
 await f.server.refreshCodexCatalog(true);assert.equal(reads,4);await f.server.stop();
});
test("manual clicks share one in-flight read and stop cancels scheduled retries",async t=>{
 t.mock.timers.enable({apis:["setTimeout"]});let reads=0;let finish!:()=>void;
 const f=fixture(()=>{reads++;return new Promise(resolve=>{finish=resolve;});});await f.server.start();
 const a=f.server.refreshCodexCatalog(true),b=f.server.refreshCodexCatalog(true);await flush();assert.equal(reads,1);
 await f.server.stop();finish();await Promise.all([a,b]);t.mock.timers.tick(600_000);await flush();assert.equal(reads,1);assert.equal(f.changes(),0);
});
test("models-only refresh skips plugins and replaces an earlier timeout error",async()=>{
 const server=new CodexAppServer({} as AppServerCallbacks,"test");const methods:string[]=[];
 (server as unknown as {request:(method:string)=>Promise<unknown>}).request=async method=>{
  methods.push(method);
  if(method==="model/list")return {data:[{id:"host-model",model:"host-model",displayName:"Host model",supportedReasoningEfforts:[{reasoningEffort:"low"}],defaultReasoningEffort:"low"}]};
  if(method==="collaborationMode/list")return {data:[{mode:"default"}]};
  throw new Error("unexpected read");
 };
 await server.refreshCodexCatalog(true);assert.equal(server.getCodexCatalog().error,undefined);
 assert.equal(server.getCodexCatalog().models.length,1);assert.deepEqual(methods,["model/list","collaborationMode/list"]);
});
