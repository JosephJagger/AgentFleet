import assert from "node:assert/strict";
import test from "node:test";
import { retryUpdateDownload } from "../src/update-network.js";
import { expectedCodexSchemaHash } from "../src/constants.js";
import { readFile } from "node:fs/promises";

test("reviewed schemas match the control plane; unknown versions fail closed", async () => {
  assert.equal(expectedCodexSchemaHash("0.156.0"), "995fc3b8f8c469f6787e8fc5be4038c4f31359025edd8480b862e83355f3bf3b");
  assert.equal(expectedCodexSchemaHash("0.159.2"), "81a88c04ae4984b16d73080f4109d0477682bc76c8adbe483e371175ce54c054");
  assert.equal(expectedCodexSchemaHash("0.159.0"), "81a88c04ae4984b16d73080f4109d0477682bc76c8adbe483e371175ce54c054");
  assert.equal(expectedCodexSchemaHash("0.158.0"), "5742a9a7dd41a8b44dca3138f506e013620d4a93573c792b1e5881c053f169a7");
  assert.equal(expectedCodexSchemaHash("0.162.1"), "0bf5254bede109d4ae03ce2e81372e4c93a30b359c0749ec7dce7a9382a7f857");
  assert.equal(expectedCodexSchemaHash("0.162.2"), "unreviewed");
  assert.equal(expectedCodexSchemaHash("0.163.0"), "d204b96d8560d56600127423b89df9db471b3e22338e8809bb91d5a952998978");
  assert.equal(expectedCodexSchemaHash("0.167.0"), "f2576ca5d46be4cfb159906264fbc173efcfcc917ea8fdc38323770e7b657b5a");
  assert.equal(expectedCodexSchemaHash("0.169.0"), "3532041bb3d56639a8e3fd41254daff6e3f0be67893d585c7ceb0f57b1bfc57d");
  assert.equal(expectedCodexSchemaHash("0.169.1"), "3532041bb3d56639a8e3fd41254daff6e3f0be67893d585c7ceb0f57b1bfc57d");
  assert.equal(expectedCodexSchemaHash("0.171.0"), "d5d9aaf55c71f99f9822b33f62dfab506d76b3f3c8751e6e6a056bf9a9d396d9");
  assert.equal(expectedCodexSchemaHash("0.172.0"), "0acee8c04a62c5f78c81d89afae41384833043a1908dee07efb22e4de69df46c");
  assert.equal(expectedCodexSchemaHash("0.173.0"), "f6d1fc869a9913e761dafccca810e1c71096306ecb7bae339410d87630502f9b");
  assert.equal(expectedCodexSchemaHash("0.173.0-alpha.5"), "unreviewed");
  assert.equal(expectedCodexSchemaHash("0.167.2"), "f2576ca5d46be4cfb159906264fbc173efcfcc917ea8fdc38323770e7b657b5a");
  assert.equal(expectedCodexSchemaHash("0.167.1"), "unreviewed");
  assert.equal(expectedCodexSchemaHash("0.166.0"), "e025e54fb11354eb82767ea040b40efa17b34dfc706c9433a6115b5f4771c465");
  assert.equal(expectedCodexSchemaHash("0.166.1"), "unreviewed");
  assert.equal(expectedCodexSchemaHash("0.164.0"), "705a08b903fecb9457a6c888040b16ff20be4bc74682ee3896c61cb27ce43060");
  assert.equal(expectedCodexSchemaHash("0.164.1"), "unreviewed");
  assert.equal(expectedCodexSchemaHash("0.157.0"), "unreviewed");
  assert.equal(await readFile(new URL("../../src/reviewed-codex-schemas.ts", import.meta.url), "utf8"), await readFile(new URL("../../../control-plane/src/reviewed-codex-schemas.ts", import.meta.url), "utf8"));
});
test("transient download failures retry but integrity failures do not", async () => {
  let count = 0;
  assert.equal(await retryUpdateDownload(async () => { if (++count < 3) throw new TypeError("fetch failed"); return "verified"; }), "verified");
  assert.equal(count, 3);
  count = 0;
  await assert.rejects(retryUpdateDownload(async () => { count++; throw new Error("checksum mismatch"); }), /checksum/);
  assert.equal(count, 1);
});
test("cancelled downloads never retry", async () => {
  const abort = new AbortController(); let count = 0;
  await assert.rejects(retryUpdateDownload(async () => { count++; abort.abort(); throw new TypeError("fetch failed"); }, abort.signal));
  assert.equal(count, 1);
});

test("temporary HTTP failures retry; authentication failures remain visible", async () => {
  let calls=0;
  const result=await retryUpdateDownload(async()=>new Response("",{status:++calls<3?503:200}));
  assert.equal(result.status,200); assert.equal(calls,3);
  calls=0;
  const denied=await retryUpdateDownload(async()=>{calls++;return new Response("",{status:403});});
  assert.equal(denied.status,403); assert.equal(calls,1);
});
