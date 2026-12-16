import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, {type TestContext} from "node:test";
import { downloadRuntime } from "../src/runtime-download.js";

const bytes = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz");
async function fixture(t:TestContext) {
  const dir=await mkdtemp(join(tmpdir(),"runtime-download-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {url:new URL("https://downloads.example/runtime"),path:join(dir,"binary.part"),size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),chunkBytes:8};
}
function response(range:string) {
  const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(range)!;
  return new Response(bytes.subarray(Number(a),Number(b)+1),{status:206,headers:{"content-range":`bytes ${a}-${b}/${bytes.length}`}});
}
test("downloads bounded ranges, resumes a previous check and reports monotonic progress",async t=>{
  const options=await fixture(t); await writeFile(options.path,bytes.subarray(0,5));
  const ranges:string[]=[],progress:number[]=[];
  t.mock.method(globalThis,"fetch",async (_url:unknown,init?:RequestInit)=>{const range=new Headers(init?.headers).get("range")!;ranges.push(range);return response(range);});
  await downloadRuntime({...options,onProgress:p=>progress.push(p)});
  assert.equal(ranges[0],"bytes=5-12");assert.equal(ranges.at(-1),"bytes=29-35");
  assert.deepEqual(await readFile(options.path),bytes);
  assert.equal(progress.at(-1),100);assert.deepEqual(progress,[...progress].sort((a,b)=>a-b));
});
test("zero-byte cache can be retried, while ignored ranges fail without a full-file fallback",async t=>{
  const options=await fixture(t);await writeFile(options.path,"");let calls=0;
  const fetch=t.mock.method(globalThis,"fetch",async()=>{calls++;return new Response(bytes);});
  await assert.rejects(downloadRuntime(options),/分段数据/);assert.equal(calls,1);
  fetch.mock.mockImplementation(async(_url:unknown,init?:RequestInit)=>response(new Headers(init?.headers).get("range")!));
  await downloadRuntime(options);assert.deepEqual(await readFile(options.path),bytes);
});
test("corrupt contents never pass verification and are removed",async t=>{
  const options=await fixture(t);
  await writeFile(options.path,Buffer.alloc(bytes.length));
  t.mock.method(globalThis,"fetch",async()=>assert.fail("complete cache does not need network"));
  await assert.rejects(downloadRuntime(options),{code:"RUNTIME_CHECKSUM_FAILED"});
  await assert.rejects(readFile(options.path),{code:"ENOENT"});
});
test("a truncated range resumes from bytes actually written instead of redownloading them",async t=>{
  const options=await fixture(t);const ranges:string[]=[];
  t.mock.method(globalThis,"fetch",async(_url:unknown,init?:RequestInit)=>{
    const range=new Headers(init?.headers).get("range")!;ranges.push(range);
    if(ranges.length===1)return new Response(bytes.subarray(0,3),{status:206,headers:{"content-range":`bytes 0-7/${bytes.length}`}});
    return response(range);
  });
  await downloadRuntime(options);assert.equal(ranges[1],"bytes=3-10");assert.deepEqual(await readFile(options.path),bytes);
});
test("a real stalled HTTP body times out, stops after three attempts, and retains received bytes",async t=>{
  const options=await fixture(t);let calls=0;
  const server=createServer((req,res)=>{
    calls++;const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range!)!;
    res.writeHead(206,{"content-range":`bytes ${a}-${b}/${bytes.length}`});
    res.write(bytes.subarray(Number(a),Number(a)+1)); // Intentionally never finishes.
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const address=server.address() as {port:number};
  await assert.rejects(downloadRuntime({...options,url:new URL(`http://127.0.0.1:${address.port}`),idleTimeoutMs:50}),/已保留/);
  assert.equal(calls,3);assert.deepEqual(await readFile(options.path),bytes.subarray(0,3));
});
test("an aborted request does not retry and leaves earlier chunks reusable",async t=>{
  const options=await fixture(t);await writeFile(options.path,bytes.subarray(0,8));
  const controller=new AbortController();controller.abort(new Error("user stopped"));
  t.mock.method(globalThis,"fetch",async()=>assert.fail("no request after cancellation"));
  await assert.rejects(downloadRuntime({...options,signal:controller.signal}),/user stopped/);
  assert.deepEqual(await readFile(options.path),bytes.subarray(0,8));
});
