import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { CodexAppServer, type AppServerCallbacks } from "../src/app-server.js";
import { AgentError } from "../src/errors.js";
import { rpcEnvelope } from "../src/rpc-envelope.js";

test("RPC envelope finds only top-level identity, including after nested payloads and escaped strings", () => {
  for (const id of [1, 0, "request-1"]) {
    const value = { result: { id: 99, method: "fake", text: 'text \\" , "id": 98', nested: [1, { id: "fake" }] }, id };
    assert.deepEqual(rpcEnvelope(JSON.stringify(value)), { id });
  }
  assert.deepEqual(rpcEnvelope('{"params":{"id":2},"method":"item/completed"}'), { method: "item/completed" });
  for (const line of ['{"id":1,"id":2}', '{"id":1,"method":null}', '{"id":1} trailing', '{"result":[}', '{"id":1,', '{"result":"unterminated}']) assert.equal(rpcEnvelope(line), undefined, line);
});

function fixture() {
  const events: unknown[] = [];
  const callbacks = { onEvent: async (event: unknown) => { events.push(event); }, findManagedThread: () => undefined, onVolatile: () => undefined } as unknown as AppServerCallbacks;
  const server = new CodexAppServer(callbacks);
  const internal = server as unknown as {
    initialized: boolean; child: object;
    receiveLine(line: string): void;
    handleLine(line: string): Promise<void>;
    pending: Map<number, { method: string; resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>;
    request(method: string, params: Record<string, unknown>): Promise<unknown>;
    oversizedHistoryRetryAt: Map<string, number>;
  };
  internal.initialized = true; internal.child = {};
  return { server, internal, callbacks, events };
}

test("oversized reply rejects only its RPC; transport stays alive and subsequent replies succeed", async () => {
  const f = fixture();
  const result: unknown[] = [];
  const pending = (id: number) => f.internal.pending.set(id, { method: "thread/read", resolve: value => { result.push([id, value]); }, reject: error => { result.push([id, (error as AgentError).code]); }, timer: setTimeout(() => assert.fail("pending response not settled"), 10_000) });
  pending(1); pending(2);
  try {
    const line = '{"result":{"id":2,"text":"' + 'x'.repeat(64 * 1024 * 1024) + '"},"id":1}';
    f.internal.receiveLine(line);
    await setImmediate();
    assert.deepEqual(result, [[1, "APP_SERVER_RESPONSE_TOO_LARGE"]]);
    assert.equal(f.internal.pending.has(2), true);
    assert.equal(f.internal.initialized, true);
    f.internal.receiveLine('{"id":2,"result":{"ok":true}}');
    await setImmediate();
    assert.deepEqual(result, [[1, "APP_SERVER_RESPONSE_TOO_LARGE"], [2, { ok: true }]]);
    assert.equal(f.internal.pending.size, 0);
  } finally { for (const request of f.internal.pending.values()) clearTimeout(request.timer); }
});

test("transport contains callback failures even when error reporting itself fails", async () => {
  const f = fixture();
  f.callbacks.onEvent = () => { throw new Error("callback unavailable"); };
  f.internal.receiveLine('invalid-json');
  await setImmediate();
  f.callbacks.onEvent = async () => { throw new Error("callback unavailable"); };
  f.internal.receiveLine('invalid-json');
  await setImmediate();
  assert.equal(f.internal.initialized, true);
});

test("oversized legacy history backs off independently; metadata and other sessions remain available", async () => {
  const f = fixture(); let downloads = 0;
  f.internal.request = async (_method, params) => {
    if (params.includeTurns && params.threadId === "large") { downloads++; throw new AgentError("APP_SERVER_RESPONSE_TOO_LARGE", "too large"); }
    return { thread: { id: params.threadId, cwd: "/tmp", historyMode: "legacy", turns: [] } };
  };
  await assert.rejects(f.server.readThread("large", true), /too large/);
  await assert.rejects(f.server.readThread("large", true), /完整历史过大/);
  assert.equal(downloads, 1, "background discovery does not fetch the same oversized history every cycle");
  assert.equal((await f.server.readThread("small", true)).nativeThreadId, "small");
  f.internal.oversizedHistoryRetryAt.set("large", Date.now() - 1);
  await assert.rejects(f.server.readThread("large", true), /too large/);
  assert.equal(downloads, 2);
});

test("image-heavy native history retries the same cursor with smaller pages, retaining order and other sessions' limits", async () => {
  const f = fixture(); const requests: Array<Record<string, unknown>> = [];
  f.internal.request = async (method, params) => {
    assert.equal(method, "thread/items/list"); requests.push(params);
    if (params.threadId === "large" && Number(params.limit) > 4) throw new AgentError("APP_SERVER_RESPONSE_TOO_LARGE", "too large");
    return { data: [{ turnId: "turn", item: { type: "agentMessage", id: "item", text: "retained text" } }], nextCursor: "next" };
  };
  const page = await f.server.readHistoryPage("large", "original");
  assert.equal(page.items[0]?.nativeItemId, "item");
  assert.deepEqual(requests.map(p => [p.cursor, p.limit]), [["original", 100], ["original", 20], ["original", 4]]);
  await f.server.readHistoryPage("large", "next-page");
  assert.equal(requests.at(-1)?.limit, 4);
  await f.server.readHistoryPage("small", null);
  assert.equal(requests.at(-1)?.limit, 100);
  f.internal.request = async () => { throw new AgentError("APP_SERVER_RESPONSE_TOO_LARGE", "too large"); };
  await assert.rejects(f.server.readHistoryPage("large", "too-large-single-item"), /too large/);
});
