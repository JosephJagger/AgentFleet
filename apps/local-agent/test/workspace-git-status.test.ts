import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkspaceGitStatus, WorkspaceGitStatusSampler } from "../src/workspace-git-status.js";

test("detects untracked, staged and unstaged changes and clears after commit in separate worktrees", async t => {
  const temp = await mkdtemp(join(tmpdir(), "pending-commit-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, "repo"), lane = join(temp, "lane");
  await mkdir(root);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
  git(root, "init"); git(root, "config", "user.email", "test@example.test"); git(root, "config", "user.name", "Test");
  await writeFile(join(root, "code.txt"), "base"); git(root, "add", "."); git(root, "commit", "-m", "base");
  git(root, "worktree", "add", "-b", "feature", lane);
  assert.equal((await readWorkspaceGitStatus(root))?.dirty, false);
  await writeFile(join(lane, "new.txt"), "untracked");
  assert.equal((await readWorkspaceGitStatus(lane))?.dirty, true);
  assert.equal((await readWorkspaceGitStatus(root))?.dirty, false);
  git(lane, "add", "."); assert.equal((await readWorkspaceGitStatus(lane))?.dirty, true);
  git(lane, "commit", "-m", "new"); assert.equal((await readWorkspaceGitStatus(lane))?.dirty, false);
  await writeFile(join(lane, "code.txt"), "changed"); assert.equal((await readWorkspaceGitStatus(lane))?.dirty, true);
  assert.equal(await readWorkspaceGitStatus(temp), null);
});

test("sampler deduplicates reads, expires evidence, and never reports a failed check as clean", async () => {
  const time = Date.now(); let calls = 0, fail = false;
  const sampler = new WorkspaceGitStatusSampler(async cwd => {
    calls++;
    if (fail) throw new Error("git unavailable");
    return { cwd, root: cwd, dirty: true, checkedAt: new Date(time).toISOString() };
  });
  await Promise.all([sampler.refresh(["/repo", "/repo"], time), sampler.refresh(["/repo"], time)]);
  assert.equal(calls, 1); assert.equal(sampler.snapshot(time).length, 1);
  await sampler.refresh(["/repo"], time + 1000); assert.equal(calls, 1);
  assert.equal(sampler.snapshot(time + 120_001).length, 0);
  fail = true; await sampler.refresh(["/repo"], time + 31_000);
  assert.deepEqual(sampler.snapshot(time + 31_000), []);
  await sampler.refresh([], time + 62_000); assert.deepEqual(sampler.snapshot(), []);
});


test("fingerprints detect same-path edits, nested untracked files, index-only changes, renames and deletions", async t => {
  const root = await mkdtemp(join(tmpdir(), "git-fingerprint-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
  git("init"); git("config", "user.email", "test@example.test"); git("config", "user.name", "Test");
  await writeFile(join(root, "code.txt"), "base"); git("add", "."); git("commit", "-m", "base");
  await writeFile(join(root, "code.txt"), "edit");
  const first = (await readWorkspaceGitStatus(root))!.fingerprint;
  assert.match(first!, /^[a-f0-9]{64}$/);
  assert.equal((await readWorkspaceGitStatus(root))!.fingerprint, first);
  await writeFile(join(root, "code.txt"), "next"); // identical length and status
  const next = (await readWorkspaceGitStatus(root))!.fingerprint;
  assert.notEqual(next, first);
  await mkdir(join(root, "uploads")); await writeFile(join(root, "uploads", "a.txt"), "one");
  const nested = (await readWorkspaceGitStatus(root))!.fingerprint;
  await writeFile(join(root, "uploads", "a.txt"), "two");
  assert.notEqual((await readWorkspaceGitStatus(root))!.fingerprint, nested);
  assert.equal((await readWorkspaceGitStatus(join(root, "uploads")))!.fingerprint, (await readWorkspaceGitStatus(root))!.fingerprint);
  git("add", ".");
  const staged = (await readWorkspaceGitStatus(root))!.fingerprint;
  git("update-index", "--cacheinfo", "100644", git("rev-parse", "HEAD:code.txt").toString().trim(), "code.txt");
  assert.notEqual((await readWorkspaceGitStatus(root))!.fingerprint, staged);
  git("mv", "code.txt", "renamed file.txt");
  assert.match((await readWorkspaceGitStatus(root))!.fingerprint!, /^[a-f0-9]{64}$/);
  await rm(join(root, "renamed file.txt"));
  assert.match((await readWorkspaceGitStatus(root))!.fingerprint!, /^[a-f0-9]{64}$/);
});

test("unchanged contents survive touches and rewrites; unsupported large hashes remain unavailable", async t=>{
 const root=await mkdtemp(join(tmpdir(),'stable-reminder-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
 git('init');await writeFile(join(root,'file'),'same');
 const first=await readWorkspaceGitStatus(root);assert.equal(first?.fingerprintVersion,2);assert.ok(first?.fingerprint);
 const {utimes}=await import('node:fs/promises');await utimes(join(root,'file'),new Date(0),new Date(0));
 assert.equal((await readWorkspaceGitStatus(root))?.fingerprint,first.fingerprint);
 await writeFile(join(root,'file'),'same');assert.equal((await readWorkspaceGitStatus(root))?.fingerprint,first.fingerprint);
 await writeFile(join(root,'file'),'diff');assert.notEqual((await readWorkspaceGitStatus(root))?.fingerprint,first.fingerprint);
 await writeFile(join(root,'large'),Buffer.alloc(9*1024*1024));assert.equal((await readWorkspaceGitStatus(root))?.fingerprint,undefined);
});
