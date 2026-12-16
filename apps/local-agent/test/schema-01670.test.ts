import assert from "node:assert/strict";
import test from "node:test";
import { expectedCodexSchemaHash } from "../src/constants.js";
import { parseManagedRuntimeTarget } from "../src/managed-runtime-update.js";

test("0.167.0 managed updates require the reviewed schema and retain rollback", () => {
  const hash = "f2576ca5d46be4cfb159906264fbc173efcfcc917ea8fdc38323770e7b657b5a";
  const previousHash = "e025e54fb11354eb82767ea040b40efa17b34dfc706c9433a6115b5f4771c465";
  const target = { schemaVersion: 1, revision: "12345678-1234-1234-1234-123456789abc", version: "0.167.0", schemaHash: hash, artifacts: {} };
  assert.equal(expectedCodexSchemaHash(target.version), hash);
  assert.equal(parseManagedRuntimeTarget(target)!.version, target.version);
  assert.throws(() => parseManagedRuntimeTarget({ ...target, schemaHash: previousHash }));
  for (const version of ["0.167.1", "0.167.0-alpha.1", "0.168.0"]) {
    assert.throws(() => parseManagedRuntimeTarget({ ...target, version }));
  }
  const rollback = parseManagedRuntimeTarget({ ...target, version: "0.166.0", schemaHash: previousHash, rollback: true });
  assert.equal(rollback!.version, "0.166.0");
  assert.equal(rollback!.rollback, true);
});
