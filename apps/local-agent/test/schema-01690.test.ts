import assert from "node:assert/strict";
import test from "node:test";
import { expectedCodexSchemaHash } from "../src/constants.js";
import { parseManagedRuntimeTarget } from "../src/managed-runtime-update.js";

test("0.169.x reviewed managed updates require the reviewed schema and retain rollback", () => {
  const hash = "3532041bb3d56639a8e3fd41254daff6e3f0be67893d585c7ceb0f57b1bfc57d";
  const previousHash = "f2576ca5d46be4cfb159906264fbc173efcfcc917ea8fdc38323770e7b657b5a";
  const target = { schemaVersion: 1, revision: "12345678-1234-1234-1234-123456789abc", version: "0.169.1", schemaHash: hash, artifacts: {} };
  assert.equal(expectedCodexSchemaHash(target.version), hash);
  assert.equal(parseManagedRuntimeTarget(target)!.version, target.version);
  assert.throws(() => parseManagedRuntimeTarget({ ...target, schemaHash: "0".repeat(64) }));
  for (const version of ["0.169.2", "0.169.1-alpha.1", "0.168.0"]) {
    assert.throws(() => parseManagedRuntimeTarget({ ...target, version }));
  }
  assert.equal(parseManagedRuntimeTarget({ ...target, version: "0.169.0", rollback: true })!.version, "0.169.0");
  const rollback = parseManagedRuntimeTarget({ ...target, version: "0.167.2", schemaHash: previousHash, rollback: true });
  assert.equal(rollback!.version, "0.167.2");
  assert.equal(rollback!.rollback, true);
});
