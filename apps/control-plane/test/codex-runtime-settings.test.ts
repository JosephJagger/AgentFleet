import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRuntimeSettings } from "../src/codex-settings.js";

test("live settings have a separate exact-turn binding and cannot inject mode, permissions or credentials", () => {
  const state = parseRuntimeSettings({ accepted: { model: "original", mode: "plan", nativeTurnId: "turn", acceptedAt: "timestamp" }, active: { model: "updated", effort: "high", nativeTurnId: "turn", changedAt: "timestamp", mode: "default", permissionProfile: "full", token: "secret" } });
  assert.deepEqual(state?.accepted, { model: "original", mode: "plan", nativeTurnId: "turn", acceptedAt: "timestamp" });
  assert.deepEqual(state?.active, { model: "updated", effort: "high", nativeTurnId: "turn", changedAt: "timestamp" });
  assert.equal(parseRuntimeSettings({ active: { model: "unbound" } })?.active, undefined);
});

test("accepted Guardian review stays separate from sandbox permissions", () => {
 const result = parseRuntimeSettings({ accepted: { model: "a", approvalsReviewer: "auto_review", acceptedAt: "now", nativeTurnId: "t" }, permissions: { profile: "project", source: "workspace", acceptedAt: "now", nativeTurnId: "t" } });
 assert.equal((result?.accepted as Record<string,unknown>).approvalsReviewer, "auto_review");
 assert.equal((result?.permissions as Record<string,unknown>).profile, "project");
});
