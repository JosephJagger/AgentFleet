import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActivationDeadline, MAX_ACTIVATION_SECONDS, StartupTrace, startupStage } from "../src/startup.js";

test("late catalog and late connection each allow one bounded window for health", () => {
  const cold = new ActivationDeadline();
  assert.equal(cold.expired(149, "discovery"), false);
  assert.equal(cold.expired(150, "discovery"), true);
  const late = new ActivationDeadline();
  assert.equal(late.expired(148, "connected"), false);
  assert.equal(late.expired(150, "connected"), false);
  assert.equal(late.expired(162, "healthy"), false);
  assert.equal(late.expired(178, "connected"), true);
  const slow = new ActivationDeadline();
  assert.equal(slow.expired(149, "connecting"), false);
  assert.equal(slow.expired(208, "connected"), false);
  assert.equal(slow.expired(223, "connected"), false);
  assert.equal(slow.expired(238, "connected"), true);
  assert.equal(slow.expired(MAX_ACTIVATION_SECONDS, "healthy"), true);
});

test("startup trace is private, scoped to a worker and bounded across reconnects", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agent-startup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const trace = new StartupTrace(dir, "private-token");
  void trace.record("profile");
  void trace.record("connecting");
  await trace.record("connected");
  await trace.record("healthy");
  await trace.record("connected");
  assert.equal(await startupStage(dir, "private-token"), "healthy");
  assert.equal(await startupStage(dir, "previous-worker"), undefined);
  const path = join(dir, "startup-status.json");
  const text = await readFile(path, "utf8");
  assert.ok(!text.includes("private-token"));
  assert.equal(JSON.parse(text).entries.length, 4);
  await new StartupTrace(dir, "new-worker").record("profile");
  assert.equal(await startupStage(dir, "private-token"), undefined);
  assert.equal(await readFile(join(dir, "startup-previous.json"), "utf8"), text);
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
});
