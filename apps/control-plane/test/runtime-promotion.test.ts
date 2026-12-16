import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { RuntimePromotion, RUNTIME_PLATFORMS, CODE_MODE_PLATFORMS, stableRelease } from "../src/runtime-promotion.js";
import { channelProfile, channelState, writeChannelJson, emptyChannel, type RuntimeTarget } from "../src/runtime-channel.js";
import { CODEX_COMPATIBILITY_PROFILE, validatedCodexSchemaHash } from "../src/api-schema.js";
const target = (version: string): RuntimeTarget => ({ schemaVersion: 1, revision: randomUUID(), version, schemaHash: CODEX_COMPATIBILITY_PROFILE.schemaHash, validatedAt: new Date().toISOString(), artifacts: {} });
test("compatibility profile uses the published target's schema and follows rollback", async t => {
  const directory = await mkdtemp(join(tmpdir(), "runtime-profile-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.deepEqual(channelProfile(directory), CODEX_COMPATIBILITY_PROFILE);
  for (const version of ["0.154.0", "0.153.4"]) {
    const published = { ...target(version), schemaHash: validatedCodexSchemaHash(version) };
    writeChannelJson(directory, "state.json", { ...emptyChannel(), target: published });
    const profile = channelProfile(directory);
    assert.equal(profile.managedCodexVersion, published.version);
    assert.equal(profile.schemaHash, published.schemaHash);
    assert.equal(profile.lastValidatedAt, published.validatedAt);
    assert.equal(profile.profileVersion, `auto-${published.revision}`);
  }
});
const release = (version = "0.153.4") => ({ tag_name: `rust-v${version}`, draft: false, prerelease: false, assets: [...Object.values(RUNTIME_PLATFORMS), ...Object.values(CODE_MODE_PLATFORMS), "bwrap-x86_64-unknown-linux-musl"].map(name => ({ name: `${name}.tar.gz`, size: 100, digest: `sha256:${"a".repeat(64)}` })) });
test("stable discovery rejects previews, missing platforms and unverified digests", () => {
  assert.equal(stableRelease(release()).version, "0.153.4");
  assert.throws(() => stableRelease({ ...release(), assets: release().assets.filter(a => !a.name.startsWith("codex-code-mode-host-")) }));
  assert.throws(() => stableRelease({ ...release(), assets: release().assets.filter(a => !a.name.startsWith("bwrap-")) }));
  for (const input of [{ ...release(), prerelease: true }, { ...release(), draft: true }, { ...release(), tag_name: "rust-v0.154.0-alpha.1" }, { ...release(), assets: release().assets.slice(1) }, { ...release(), assets: release().assets.map(a => ({ ...a, digest: "" })) }]) assert.throws(() => stableRelease(input));
});
test("promotion is serialized, persistent, scheduled and rolls back only to a verified target", async t => {
  const directory = await mkdtemp(join(tmpdir(), "runtime-promotion-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = target("0.153.2"); writeChannelJson(directory, "state.json", { ...emptyChannel(), target: initial });
  let preparations = 0;
  const worker = new RuntimePromotion(directory, directory, { discover: async () => release(), prepare: async version => { preparations++; return target(version); } });
  await Promise.all([worker.run(), worker.run()]);
  assert.equal(preparations, 1); assert.equal(channelState(directory).target?.version, "0.153.4"); assert.equal(channelState(directory).previous?.version, "0.153.2");
  const deadline = channelState(directory).nextCheckAt;
  await worker.run(); assert.equal(channelState(directory).nextCheckAt, deadline, "idle polls must not postpone the scheduled check forever");
  writeChannelJson(directory, "control.json", { paused: true, checkId: "initial", rollbackId: "rollback-1" });
  await worker.run(); const rolled = channelState(directory);
  assert.equal(rolled.target?.version, "0.153.2"); assert.equal(rolled.target?.rollback, true); assert.notEqual(rolled.target?.revision, initial.revision);
  await worker.run(); assert.equal(channelState(directory).target?.revision, rolled.target?.revision, "rollback is idempotent");
});
test("schema failures and a pause during validation never replace the published target", async t => {
  const directory = await mkdtemp(join(tmpdir(), "runtime-promotion-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = target("0.153.2"); writeChannelJson(directory, "state.json", { ...emptyChannel(), target: initial });
  await new RuntimePromotion(directory, directory, { discover: async () => release(), prepare: async () => { throw new Error("需要适配：schema 不匹配"); } }).run();
  assert.equal(channelState(directory).phase, "blocked"); assert.deepEqual(channelState(directory).target, initial);
  await new RuntimePromotion(directory, directory, { discover: async () => release(), prepare: async version => { writeChannelJson(directory, "control.json", { paused: true, checkId: "pause" }); return target(version); } }).run(true);
  assert.equal(channelState(directory).phase, "paused"); assert.deepEqual(channelState(directory).target, initial);
});

test("a published version with missing execution dependencies is repaired without a version bump", async t => {
  const directory = await mkdtemp(join(tmpdir(), "runtime-helper-repair-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = target("0.153.4"); writeChannelJson(directory, "state.json", { ...emptyChannel(), target: initial });
  let prepared = 0;
  const worker = new RuntimePromotion(directory, directory, { discover: async () => release(), prepare: async version => {
    prepared++; const result = target(version);
    result.codeModeHosts = Object.fromEntries(Object.keys(RUNTIME_PLATFORMS).map(platform => [platform, { file: "fixture", sha256: "a".repeat(64), size: 100, format: "raw" as const }]));
    return result;
  } });
  await worker.run(true);
  assert.equal(prepared, 1); assert.notEqual(channelState(directory).target?.revision, initial.revision);
  await worker.run(true); assert.equal(prepared, 1, "a complete same-version target is not rebuilt repeatedly");
});

test("unknown releases wait for adapter review before downloading and retain the working target", async t => {
  const directory = await mkdtemp(join(tmpdir(), "runtime-unreviewed-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = target("0.154.0");
  writeChannelJson(directory, "state.json", { ...emptyChannel(), target: initial });
  await new RuntimePromotion(directory, directory, { discover: async () => release("0.157.0") }).run(true);
  const state = channelState(directory);
  assert.equal(state.phase, "blocked");
  assert.match(state.message, /尚未进入已验证兼容清单/);
  assert.deepEqual(state.target, initial);
  assert.equal(validatedCodexSchemaHash("0.162.1"), "0bf5254bede109d4ae03ce2e81372e4c93a30b359c0749ec7dce7a9382a7f857");
  assert.equal(validatedCodexSchemaHash("0.177.3"), "unreviewed");
  assert.equal(validatedCodexSchemaHash("0.177.4-alpha.1"), "unreviewed");
  assert.equal(validatedCodexSchemaHash("0.162.2"), "unreviewed");
  assert.equal(validatedCodexSchemaHash("0.163.0"), "d204b96d8560d56600127423b89df9db471b3e22338e8809bb91d5a952998978");
  assert.equal(validatedCodexSchemaHash("0.167.0"), "f2576ca5d46be4cfb159906264fbc173efcfcc917ea8fdc38323770e7b657b5a");
  assert.equal(validatedCodexSchemaHash("0.169.0"), "3532041bb3d56639a8e3fd41254daff6e3f0be67893d585c7ceb0f57b1bfc57d");
  assert.equal(validatedCodexSchemaHash("0.169.1"), "3532041bb3d56639a8e3fd41254daff6e3f0be67893d585c7ceb0f57b1bfc57d");
  assert.equal(validatedCodexSchemaHash("0.171.0"), "d5d9aaf55c71f99f9822b33f62dfab506d76b3f3c8751e6e6a056bf9a9d396d9");
  assert.equal(validatedCodexSchemaHash("0.172.0"), "0acee8c04a62c5f78c81d89afae41384833043a1908dee07efb22e4de69df46c");
  assert.equal(validatedCodexSchemaHash("0.177.1"), "07815987d36dbce253fcbc4d09a1cc1e375c724be0ebd4a7eb42df714cd2d890");
  assert.equal(validatedCodexSchemaHash("0.177.4"), "07815987d36dbce253fcbc4d09a1cc1e375c724be0ebd4a7eb42df714cd2d890");
  assert.equal(validatedCodexSchemaHash("0.173.0"), "f6d1fc869a9913e761dafccca810e1c71096306ecb7bae339410d87630502f9b");
  assert.equal(validatedCodexSchemaHash("0.167.2"), "f2576ca5d46be4cfb159906264fbc173efcfcc917ea8fdc38323770e7b657b5a");
  assert.equal(validatedCodexSchemaHash("0.167.1"), "unreviewed");
  assert.equal(validatedCodexSchemaHash("0.166.0"), "e025e54fb11354eb82767ea040b40efa17b34dfc706c9433a6115b5f4771c465");
  assert.equal(validatedCodexSchemaHash("0.166.1"), "unreviewed");
  assert.equal(validatedCodexSchemaHash("0.164.0"), "705a08b903fecb9457a6c888040b16ff20be4bc74682ee3896c61cb27ce43060");
  assert.equal(validatedCodexSchemaHash("0.164.1"), "unreviewed");
  assert.equal(validatedCodexSchemaHash("0.165.0"), "38027ec8a6fffc2422b674cab13dc1a05c26e13a48349c46a274609d52090e35");
  assert.equal(validatedCodexSchemaHash("0.165.1"), "unreviewed");
  assert.equal(validatedCodexSchemaHash("0.157.0"), "unreviewed");
  assert.equal(validatedCodexSchemaHash("0.156.0"), "995fc3b8f8c469f6787e8fc5be4038c4f31359025edd8480b862e83355f3bf3b");
  assert.equal(validatedCodexSchemaHash("0.159.2"), "81a88c04ae4984b16d73080f4109d0477682bc76c8adbe483e371175ce54c054");
  assert.equal(validatedCodexSchemaHash("0.159.0"), "81a88c04ae4984b16d73080f4109d0477682bc76c8adbe483e371175ce54c054");
  assert.equal(validatedCodexSchemaHash("0.158.0"), "5742a9a7dd41a8b44dca3138f506e013620d4a93573c792b1e5881c053f169a7");
});

test("temporary discovery failures retry sooner without changing the validated target", async t => {
  const directory=await mkdtemp(join(tmpdir(),"runtime-retry-"));t.after(()=>rm(directory,{recursive:true,force:true}));
  const initial=target("0.153.2");writeChannelJson(directory,"state.json",{...emptyChannel(),target:initial});
  const worker=new RuntimePromotion(directory,directory,{discover:async()=>{throw new Error("官方版本检查失败 HTTP 503");}});
  await worker.run(true);const first=channelState(directory);
  assert.deepEqual(first.target,initial);assert.equal(first.transientFailures,1);
  assert(Date.parse(first.nextCheckAt!)-Date.now()<65_000);
  await worker.run(true);const second=channelState(directory);
  assert.equal(second.transientFailures,2);assert(Date.parse(second.nextCheckAt!)-Date.now()>110_000);
});

test("a newer upstream release cannot skip or substitute a reviewed intermediate target", async t => {
  const directory = await mkdtemp(join(tmpdir(), "runtime-reviewed-tag-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = target("0.169.0");
  writeChannelJson(directory, "state.json", { ...emptyChannel(), target: initial });
  let tagged = "0.177.5";
  const requests: (string | undefined)[] = [];
  const worker = new RuntimePromotion(directory, directory, {
    discover: async version => { requests.push(version); return release(version ? tagged : "0.177.5"); },
    prepare: async version => target(version),
  });
  await worker.run(true);
  assert.equal(channelState(directory).target?.revision, initial.revision);
  assert.match(channelState(directory).message, /标签/);
  tagged = "0.177.4";
  await worker.run(true);
  assert.deepEqual(requests, [undefined, tagged, undefined, tagged]);
  assert.equal(channelState(directory).latestVersion, "0.177.5");
  assert.equal(channelState(directory).target?.version, tagged);
  assert.equal(channelState(directory).previous?.version, initial.version);
});
