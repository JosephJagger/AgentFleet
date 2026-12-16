import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { codeModeName, stageCodeModeHost, validCodeModeArtifact } from "../src/managed-code-mode.js";
import { parseManagedRuntimeTarget } from "../src/managed-runtime-update.js";
import { checkCodeMode } from "../src/preflight.js";
import { probeCodeModeHost } from "../src/code-mode-probe.js";

test("Code Mode staging rejects missing, mismatched, oversized and corrupt artifacts before execution", async t => {
  const root = await mkdtemp(join(tmpdir(), "agentfleet-code-mode-test-")); t.after(() => rm(root, { recursive: true, force: true }));
  const platform = `${process.platform}-${process.arch}`, version = "0.153.4";
  const bytes = "not-executable-fixture", sha256 = createHash("sha256").update(bytes).digest("hex");
  const artifact = { file: `codex-code-mode-host-${platform}-${version}-${sha256.slice(0, 16)}${process.platform === "win32" ? ".exe" : ""}`, sha256, size: bytes.length, format: "raw" as const };
  assert.equal(validCodeModeArtifact(artifact, version, platform), true);
  for (const value of [{ ...artifact, file: "../../codex" }, { ...artifact, size: 193 * 1024 * 1024 }, { ...artifact, sha256: "bad" }]) assert.equal(validCodeModeArtifact(value, version, platform), false);
  await assert.rejects(stageCodeModeHost(root, version, "https://fleet.example", undefined), { code: "CODE_MODE_UNAVAILABLE" });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(Buffer.alloc(bytes.length), {status:206,headers:{"content-range":`bytes 0-${bytes.length-1}/${bytes.length}`}}));
  await assert.rejects(stageCodeModeHost(root, version, "https://fleet.example", artifact), { code: "CODE_MODE_CHECKSUM_FAILED" });
  assert.equal(fetch.mock.callCount(), 1);
  const missing = await checkCodeMode(join(root, "absent", "codex"));
  assert.equal(missing.state, "failed"); assert.equal(missing.code, "CODE_MODE_UNAVAILABLE");
  assert.throws(() => parseManagedRuntimeTarget({ codeModeHosts: { "linux-x64": artifact } }));
});

test("Code Mode staging resumes an interrupted partial download and removes its partial file", async t => {
  const root = await mkdtemp(join(tmpdir(), "agentfleet-code-mode-retry-")); t.after(() => rm(root, { recursive: true, force: true }));
  const platform = `${process.platform}-${process.arch}`, version = "0.153.4";
  const bytes = "downloaded-but-not-an-executable\n".repeat(4_000);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const artifact = { file: `codex-code-mode-host-${platform}-${version}-${sha256.slice(0, 16)}${process.platform === "win32" ? ".exe" : ""}`, sha256, size: bytes.length, format: "raw" as const };
  let resumedRange: string | null = null;
  const split = 70_000;
  await writeFile(join(root, `${codeModeName()}.part`), bytes.slice(0, split));
  const fetch = t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, init?: RequestInit) => {
    resumedRange = new Headers(init?.headers).get("range");
    return new Response(bytes.slice(split), { status: 206, headers: { "content-range": `bytes ${split}-${bytes.length - 1}/${bytes.length}` } });
  });
  await assert.rejects(stageCodeModeHost(root, version, "https://fleet.example", artifact));
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(resumedRange, `bytes=${split}-${bytes.length-1}`);
  await assert.rejects(readFile(join(root, `${codeModeName()}.part`)), { code: "ENOENT" });
});

test("control-plane and local-agent run the same Code Mode execution probe", async () => {
  const local = await readFile(new URL("../../src/code-mode-probe.ts", import.meta.url), "utf8").catch(() => readFile(new URL("../../../src/code-mode-probe.ts", import.meta.url), "utf8"));
  const remote = await readFile(new URL("../../../control-plane/src/code-mode-probe.ts", import.meta.url), "utf8");
  assert.equal(local, remote);
});

for (const [transport, executable] of [
  ["gRPC", process.env.AGENTFLEET_NATIVE_CODE_MODE_GRPC],
  ["legacy stdio", process.env.AGENTFLEET_NATIVE_CODE_MODE_STDIO],
] as const) {
  test(`native Code Mode runs a no-tool cell over ${transport}`, { skip: !executable }, async () => {
    await probeCodeModeHost(executable!);
  });
}


test("Code Mode keeps a checksum-verified download across candidate failures without refetching",async t=>{
  const root=await mkdtemp(join(tmpdir(),"code-mode-persist-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const cacheDir=join(root,"cache");await mkdir(cacheDir);
  const version="0.167.2",platform=`${process.platform}-${process.arch}`;
  const bytes="download-fixture-not-executable";
  const sha256=createHash("sha256").update(bytes).digest("hex");
  const artifact={file:`codex-code-mode-host-${platform}-${version}-${sha256.slice(0,16)}${process.platform==="win32"?".exe":""}`,sha256,size:bytes.length,format:"raw" as const};
  const fetch=t.mock.method(globalThis,"fetch",async()=>new Response(bytes,{status:206,headers:{"content-range":`bytes 0-${bytes.length-1}/${bytes.length}`}}));
  for(const name of ["first","retry"]) {
    const stage=join(root,name);await mkdir(stage);const phases:string[]=[];
    // A valid download alone must not bypass the native execution probe.
    await assert.rejects(stageCodeModeHost(stage,version,"https://fleet.example",artifact,false,undefined,{cacheDir,onPhase:p=>phases.push(p)}));
    assert.equal(phases.at(-1),"validating_tools");assert.ok(phases.includes("downloading_tools:100"));
    assert.equal(await readFile(join(cacheDir,`${sha256}.part`),"utf8"),bytes);
    await rm(stage,{recursive:true});
  }
  assert.equal(fetch.mock.callCount(),1);
});
