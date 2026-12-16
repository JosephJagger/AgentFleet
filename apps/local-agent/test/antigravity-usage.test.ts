import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AcpConnection } from '../src/acp-connection.js';
import { AcpRuntime } from '../src/acp-runtime.js';
import { flatUsage } from '../src/acp-updates.js';
import { antigravityLastGenMetadata, readAntigravityUsage } from '../src/antigravity-usage.js';
import type { AppEvent } from '../src/app-server.js';
import type { ManagedThread, ProjectRecord } from '../src/types.js';

function varint(value: number | bigint): Buffer {
  let n = BigInt(value);
  const bytes: number[] = [];
  do {
    let b = Number(n & 127n);
    n >>= 7n;
    if (n > 0n) b |= 128;
    bytes.push(b);
  } while (n > 0n);
  return Buffer.from(bytes);
}

function fieldVarint(fieldNumber: number, value: number): Buffer {
  return Buffer.concat([varint((fieldNumber << 3) | 0), varint(value)]);
}

function fieldBytes(fieldNumber: number, payload: Buffer): Buffer {
  return Buffer.concat([varint((fieldNumber << 3) | 2), varint(payload.length), payload]);
}

function encodeGenMetadata(opts: {
  input?: number;
  output?: number;
  cacheWrite?: number;
  cacheRead?: number;
  thinking?: number;
  maxContext?: number;
}): Buffer {
  const statsParts: Buffer[] = [];
  if (opts.input !== undefined) statsParts.push(fieldVarint(2, opts.input));
  if (opts.output !== undefined) statsParts.push(fieldVarint(3, opts.output));
  if (opts.cacheWrite !== undefined) statsParts.push(fieldVarint(4, opts.cacheWrite));
  if (opts.cacheRead !== undefined) statsParts.push(fieldVarint(5, opts.cacheRead));
  if (opts.thinking !== undefined) statsParts.push(fieldVarint(9, opts.thinking));
  const metaParts: Buffer[] = [fieldBytes(4, Buffer.concat(statsParts))];
  if (opts.maxContext !== undefined) {
    metaParts.push(fieldBytes(9, fieldBytes(10, fieldVarint(4, opts.maxContext))));
  }
  return fieldBytes(1, Buffer.concat(metaParts));
}

test('flatUsage handles separate ACP cachedReadTokens, cachedWriteTokens, and thoughtTokens while rejecting corrupt counts', () => {
  // Antigravity/Anthropic-style ACP usage where inputTokens excludes cachedReadTokens and totalTokens confirms separation.
  const separated = flatUsage({
    inputTokens: 4663,
    outputTokens: 1310,
    cachedReadTokens: 115780,
    thoughtTokens: 335,
    totalTokens: 121753,
  });
  assert.deepEqual(separated, {
    inputTokens: 120443,
    outputTokens: 1310,
    cachedInputTokens: 115780,
    reasoningOutputTokens: 335,
    totalTokens: 121753,
  });

  // Separated with cachedWriteTokens and no explicit totalTokens.
  const withoutTotal = flatUsage({
    inputTokens: 500,
    outputTokens: 200,
    cachedReadTokens: 9000,
    cachedWriteTokens: 100,
    thoughtTokens: 50,
  });
  assert.deepEqual(withoutTotal, {
    inputTokens: 9600,
    outputTokens: 200,
    cachedInputTokens: 9000,
    reasoningOutputTokens: 50,
    totalTokens: 9800,
  });

  // Corrupt count where cachedReadTokens exceeds inputTokens AND disagrees with totalTokens must still be rejected.
  assert.equal(
    flatUsage({
      inputTokens: 200,
      outputTokens: 40,
      cachedReadTokens: 99999,
      reasoningTokens: 20,
      totalTokens: 240,
    }),
    undefined,
  );
});

test('readAntigravityUsage parses ModelUsageStats cumulatively and incrementally across turns', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agy-usage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'conversations'), { recursive: true });
  const convId = '11111111-2222-3333-4444-555555555555';
  const dbPath = join(root, 'conversations', `${convId}.db`);

  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER NOT NULL DEFAULT 0)');
  const insert = db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)');

  // Turn 1: two LLM calls inside one turn (e.g., tool call + final reply).
  const row0 = encodeGenMetadata({ input: 5000, output: 600, cacheRead: 100000, thinking: 200, maxContext: 512000 });
  const row1 = encodeGenMetadata({ input: 2000, output: 400, cacheRead: 105000, thinking: 100, maxContext: 512000 });
  insert.run(0, row0, row0.length);
  insert.run(1, row1, row1.length);

  const turn1 = readAntigravityUsage(convId, undefined, undefined, root);
  assert.ok(turn1);
  assert.deepEqual(turn1.usage.last, {
    inputTokens: 212000,
    outputTokens: 1000,
    cachedInputTokens: 205000,
    reasoningOutputTokens: 300,
    totalTokens: 213000,
  });
  assert.deepEqual(turn1.usage.total, turn1.usage.last);
  assert.equal(turn1.usage.modelContextWindow, 512000);
  assert.equal(antigravityLastGenMetadata(convId, root), 1);

  // No new rows produces undefined (never reuses previous turn).
  assert.equal(readAntigravityUsage(convId, 1, turn1.cache, root), undefined);

  // Turn 2: incremental read using cached state, including cacheWrite.
  const row2 = encodeGenMetadata({ input: 1000, output: 500, cacheWrite: 300, cacheRead: 107000, thinking: 150, maxContext: 512000 });
  insert.run(2, row2, row2.length);
  db.close();

  const turn2Cached = readAntigravityUsage(convId, 1, turn1.cache, root);
  const turn2Cold = readAntigravityUsage(convId, 1, undefined, root);
  assert.ok(turn2Cached);
  assert.deepEqual(turn2Cached.usage.last, {
    inputTokens: 108300,
    outputTokens: 500,
    cachedInputTokens: 107000,
    reasoningOutputTokens: 150,
    totalTokens: 108800,
  });
  assert.deepEqual(turn2Cached.usage.total, {
    inputTokens: 320300,
    outputTokens: 1500,
    cachedInputTokens: 312000,
    reasoningOutputTokens: 450,
    totalTokens: 321800,
  });
  // Cold read (e.g. after 90s idle writer teardown) matches incremental read identically.
  assert.deepEqual(turn2Cold?.usage, turn2Cached.usage);
});

test('readAntigravityUsage rejects invalid IDs, symlinks, missing DBs, and invalid thinking counts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agy-usage-invalid-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'conversations'), { recursive: true });

  assert.equal(readAntigravityUsage('../escape', undefined, undefined, root), undefined);
  assert.equal(readAntigravityUsage('11111111-2222-3333-4444-555555555555', undefined, undefined, root), undefined);

  const realId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const linkId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  const realDb = join(root, 'conversations', `${realId}.db`);
  const db = new DatabaseSync(realDb);
  db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER NOT NULL DEFAULT 0)');
  // Invalid row: thinking > output.
  const bad = encodeGenMetadata({ input: 100, output: 50, cacheRead: 1000, thinking: 999 });
  db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(0, bad, bad.length);
  db.close();

  assert.equal(readAntigravityUsage(realId, undefined, undefined, root), undefined);

  await symlink(realDb, join(root, 'conversations', `${linkId}.db`));
  assert.equal(readAntigravityUsage(linkId, undefined, undefined, root), undefined);
});

test('AcpRuntime reports real Antigravity cachedInputTokens from persisted gen_metadata on turn completion', async t => {
  const events: AppEvent[] = [];
  const project: ProjectRecord = {
    id: 'proj-usage',
    alias: 'usage',
    provider: 'antigravity',
    root: process.cwd(),
    device: 'd',
    inode: 'i',
    identityVersion: 1,
    addedAt: new Date().toISOString(),
  };
  let thread: ManagedThread | undefined;
  let notifyFn!: (method: string, params: Record<string, unknown>) => Promise<void>;
  const convId = '22222222-3333-4444-5555-666666666666';

  const runtime = new AcpRuntime(
    'antigravity',
    {
      findManagedThread: id => (thread?.nativeThreadId === id ? thread : undefined),
      findProject: () => project,
      onEvent: async e => {
        events.push(e);
      },
      onVolatile: () => {},
      onApproval: async () => {},
      onApprovalResolved: async () => {},
      onExit: async () => {},
    },
    'agy-usage-test',
    {
      antigravitySessions: async () => [],
      readAntigravityModels: async () => [],
      antigravityLastStep: () => undefined,
      antigravityLastGenMetadata: () => 4,
      readAntigravityUsage: (id, afterIdx) => {
        assert.equal(id, convId);
        assert.equal(afterIdx, 4);
        const last = {
          inputTokens: 120000,
          outputTokens: 1200,
          cachedInputTokens: 114000,
          reasoningOutputTokens: 300,
          totalTokens: 121200,
        };
        const total = {
          inputTokens: 500000,
          outputTokens: 5000,
          cachedInputTokens: 470000,
          reasoningOutputTokens: 1000,
          totalTokens: 505000,
        };
        return {
          usage: { total, last, modelContextWindow: 512000 },
          cache: { lastIdx: 6, total, modelContextWindow: 512000 },
        };
      },
      quotaReader: () => ({ read: async () => undefined, retry: () => {}, clear: () => {}, isUnavailable: false }) as never,
      detect: async () => ({ command: 'agy', executable: '/usr/bin/agy', prefix: [], args: ['acp'], version: '1.5.20' }),
      unoccupied: async () => {},
      connection: opts => {
        notifyFn = async (method, params) => {
          await opts.notification(method, params);
        };
        return {
          pid: 99999,
          closing: false,
          start: () => {},
          close: () => {},
          closeAndWait: async () => {},
          notify: () => {},
          call: async (method: string) => {
            if (method === 'initialize') {
              return {
                protocolVersion: 1,
                agentInfo: { name: 'Antigravity ACP Server', version: '1.5.20' },
                agentCapabilities: {
                  loadSession: true,
                  promptCapabilities: { image: true },
                  sessionCapabilities: { list: {}, resume: {}, close: {} },
                },
              };
            }
            if (method === 'session/new') return { sessionId: convId, configOptions: [] };
            if (method === 'session/prompt') {
              await notifyFn('session/update', { sessionId: convId, update: { sessionUpdate: 'usage_update', used: 180000, size: 1000000 } });
              return { stopReason: 'end_turn' };
            }
            return {};
          },
        } as unknown as AcpConnection;
      },
    },
  );
  t.after(() => runtime.stop());
  await runtime.start();
  const created = await runtime.createThread(project);
  thread = {
    nativeThreadId: created.nativeThreadId,
    projectId: project.id,
    appServerEpoch: 'agy-usage-test',
    policyVersion: 'native-acp-v1',
    policyVerified: true,
    contentEpoch: 1,
    createdAt: new Date().toISOString(),
    historyMode: 'legacy',
  } as ManagedThread;

  const turn = await runtime.startTurn(thread, project, 'Check cache hits');
  const deadline = Date.now() + 5000;
  while (!events.some(e => e.type === 'turn.completed' && e.nativeTurnId === turn.nativeTurnId) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  const usageEvent = events.find(e => e.type === 'thread.usage');
  assert.deepEqual(usageEvent?.payload.usage, {
    total: {
      inputTokens: 500000,
      outputTokens: 5000,
      cachedInputTokens: 470000,
      reasoningOutputTokens: 1000,
      totalTokens: 505000,
    },
    last: {
      inputTokens: 120000,
      outputTokens: 1200,
      cachedInputTokens: 114000,
      reasoningOutputTokens: 300,
      totalTokens: 121200,
    },
    modelContextWindow: 1000000,
  });
});
