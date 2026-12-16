import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, appendFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readNativeSessionCwd, readNativeUsage, claudeHistoryFingerprint } from "../src/native-usage.js";
const counts = (n: number) => ({ input_tokens: n * 8, output_tokens: n * 2, cached_input_tokens: n * 3, reasoning_output_tokens: n, total_tokens: n * 10 });
const row = (n: number) => JSON.stringify({ timestamp: "2026-01-01T00:00:00Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: counts(n), last_token_usage: counts(1), model_context_window: 100000 } } }) + "\n";
test("reads completed native counters despite partial appends and large preceding image records", async t => {
 const home = await mkdtemp(join(tmpdir(), "native-usage-")); t.after(() => rm(home, { recursive: true, force: true }));
 await mkdir(join(home, "sessions")); const path = join(home, "sessions", "rollout.jsonl");
 await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id: "thread", cwd: "/authoritative/project" } }) + "\n" + JSON.stringify({ image: "x".repeat(5 * 1024 * 1024) }) + "\n" + row(10) + '{"partial":');
 assert.equal(await readNativeSessionCwd(home, path, "thread"), "/authoritative/project");
 assert.equal(await readNativeSessionCwd(home, path, "other-thread"), undefined);
 const first = await readNativeUsage(home, path, "thread"); assert.equal((first?.usage.total as Record<string, number>).totalTokens, 100);
 await appendFile(path, 'true}\n' + row(12));
 const next = await readNativeUsage(home, path, "thread"); assert.equal((next?.usage.total as Record<string, number>).totalTokens, 120);
 assert.equal(next?.occurredAt, "2026-01-01T00:00:00.000Z");
 assert.equal(await readNativeUsage(home, path, "other-thread"), undefined);
 const outside = join(home, "outside.jsonl"); await writeFile(outside, await import("node:fs/promises").then(fs => fs.readFile(path)));
 assert.equal(await readNativeUsage(home, outside, "thread"), undefined);
 if (process.platform !== "win32") { const link = join(home, "sessions", "link.jsonl"); await symlink(outside, link); assert.equal(await readNativeUsage(home, link, "thread"), undefined); }
});


test("Claude fingerprints accept metadata-first records and invalidate on append without reading image bodies",async t=>{
 const home=await mkdtemp(join(tmpdir(),"claude-fingerprint-"));const old=process.env.CLAUDE_CONFIG_DIR;process.env.CLAUDE_CONFIG_DIR=home;
 t.after(async()=>{if(old===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=old;await rm(home,{recursive:true,force:true});});
 const id="12345678-1234-1234-1234-123456789abc";await mkdir(join(home,"projects","-project"),{recursive:true});const path=join(home,"projects","-project",id+".jsonl");
 await writeFile(path,JSON.stringify({type:"file-history-snapshot"})+"\n"+JSON.stringify({image:"x".repeat(2*1024*1024)})+"\n");
 const first=await claudeHistoryFingerprint(path,"claude_"+id);assert.ok(first);assert.equal(await claudeHistoryFingerprint(path,"claude_"+id),first);
 await appendFile(path,'{"new":true}\n');assert.notEqual(await claudeHistoryFingerprint(path,"claude_"+id),first);
 await writeFile(path,JSON.stringify({sessionId:"other"})+"\n");assert.equal(await claudeHistoryFingerprint(path,"claude_"+id),undefined);
});
