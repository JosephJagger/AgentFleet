import test from "node:test";
import assert from "node:assert/strict";
import { executeCodexOperation } from "../src/codex-operation-executor.js";
import { parseCodexOperation, readOnlyCodexOperation, parseHostCodexOperation } from "../src/codex-operations.js";

const catalog = { defaultProviderId: "openai", canChangeDefault: true, data: [
  { id: "openai", name: "OpenAI", canEdit: false, settings: { type: "openai" } },
  { id: "custom", name: "Custom", canEdit: true, settings: { type: "customGateway", auth: { mode: "externallyConfigured", secret: "NEVER_RELAY" } } },
] };
async function harness(initial: typeof catalog = catalog) {
  let current = structuredClone(initial);
  const writes: { method: string; params: unknown }[] = [];
  let writeResponse: unknown = { status: "ok" };
  const rpc = async (method: string, params: unknown) => {
    if (method === "modelProvider/list") return current;
    writes.push({ method, params }); return writeResponse;
  };
  const run = (operation: string, args = {}) => executeCodexOperation({ operation, arguments: args }, "", "mutation", rpc, async () => {});
  const preview = await run("providers.read");
  return { run, writes, preview, version: preview.rows[0]!.detail, change: () => { current.defaultProviderId = "custom"; }, response: (value: unknown) => { writeResponse = value; } };
}
test("provider catalog is host-scoped, bounded and never relays auth payloads", async () => {
  const h = await harness();
  assert.equal(JSON.stringify(h.preview).includes("NEVER_RELAY"), false);
  assert.equal(readOnlyCodexOperation("providers.read"), true);
  assert.equal(readOnlyCodexOperation("providers.default"), false);
  assert.equal(parseHostCodexOperation({ operation: "providers.read" }).operation, "providers.read");
});
test("default provider selection rechecks the catalog and native policy", async () => {
  const h = await harness();
  assert.equal((await h.run("providers.default", { providerId: "custom", version: h.version, confirmed: true })).status, "savedRequiresReconnect");
  assert.deepEqual(h.writes, [{ method: "modelProvider/default/set", params: { providerId: "custom" } }]);
  h.change();
  await assert.rejects(h.run("providers.default", { providerId: "openai", version: h.version, confirmed: true }), { code: "CODEX_CONFIG_CHANGED" });
  assert.equal(h.writes.length, 1);
  const blocked = await harness({ ...catalog, canChangeDefault: false });
  await assert.rejects(blocked.run("providers.default", { providerId: "custom", version: blocked.version, confirmed: true }), { code: "CODEX_PROVIDER_UNAVAILABLE" });
  assert.equal(blocked.writes.length, 0);
});
test("gateway edits preserve omitted authentication and forbid built-in provider edits", async () => {
  const h = await harness();
  const args = { providerId: "custom", name: "Updated", baseUrl: "https://gateway.example/v1", version: h.version, confirmed: true };
  h.response({ provider: { id: "custom", name: args.name, baseUrl: args.baseUrl, credentials: "NEVER_RELAY" } });
  assert.equal((await h.run("providers.save", args)).status, "savedRequiresReconnect");
  assert.deepEqual(h.writes[0], { method: "modelProvider/config/write", params: { settings: { type: "customGateway", providerId: "custom", name: args.name, baseUrl: args.baseUrl } } });
  await assert.rejects(h.run("providers.save", { ...args, providerId: "openai" }), { code: "CODEX_PROVIDER_UNAVAILABLE" });
  await assert.rejects(h.run("providers.save", { ...args, providerId: "missing" }), { code: "CODEX_PROVIDER_UNAVAILABLE" });
  assert.equal(h.writes.length, 1);
});
test("provider writes do not claim success when native policy overrides or omits evidence", async () => {
  const h = await harness(); h.response({ status: "okOverridden", overriddenMetadata: { reason: "managed" } });
  assert.equal((await h.run("providers.default", { providerId: "custom", version: h.version, confirmed: true })).status, "savedUnverified");
  h.response({});
  assert.equal((await h.run("providers.save", { name: "New", baseUrl: "https://gateway.example/v1", version: h.version, confirmed: true })).status, "savedUnverified");
});
test("provider forms reject secret values, unsafe URLs, unknown fields and missing confirmation", () => {
  const args = { name: "New", baseUrl: "https://gateway.example/v1", envKey: "EXAMPLE_API_KEY", version: "a".repeat(64), confirmed: true };
  assert.equal(parseCodexOperation({ operation: "providers.save", arguments: args }).arguments.envKey, "EXAMPLE_API_KEY");
  for (const patch of [{ confirmed: false }, { version: "old" }, { apiKey: "secret" }, { envKey: "sk-test-secret" }, { baseUrl: "http://example.com" }, { baseUrl: "https://user:pass@example.com" }, { baseUrl: "https://example.com?token=secret" }, { providerId: "../config" }])
    assert.throws(() => parseCodexOperation({ operation: "providers.save", arguments: { ...args, ...patch } }));
});
