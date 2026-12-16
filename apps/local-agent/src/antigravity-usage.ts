import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TokenCounts } from './acp-updates.js';
import { antigravityDataRoot } from './antigravity-sessions.js';

const conversationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_ROW_BYTES = 16 * 1024 * 1024;
const MAX_CONTEXT_WINDOW = 10_000_000;

export interface AntigravityUsageCache {
  lastIdx: number;
  total: TokenCounts;
  modelContextWindow?: number;
}

export interface AntigravityTurnUsageResult {
  usage: {
    total: TokenCounts;
    last: TokenCounts;
    modelContextWindow?: number;
  };
  cache: AntigravityUsageCache;
}

// Antigravity stores per-generation ChatMessageMetadata/ModelUsageStats protobufs in gen_metadata.
// Read only known scalar/message fields; malformed or unrecognized blobs fail closed.
function readField(data: Uint8Array | undefined, target: number): Buffer | bigint | undefined {
  if (!data) return undefined;
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  let at = 0;
  const varint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n && at < bytes.length; shift += 7n) {
      const byte = bytes[at++]!;
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
    throw new RangeError('Invalid native record');
  };
  while (at < bytes.length) {
    const tag = Number(varint());
    const key = tag >>> 3;
    const wire = tag & 7;
    if (!key) break;
    if (wire === 0) {
      const value = varint();
      if (key === target) return value;
      continue;
    }
    if (wire !== 1 && wire !== 2 && wire !== 5) break;
    const length = wire === 1 ? 8 : wire === 5 ? 4 : Number(varint());
    if (!Number.isSafeInteger(length) || length < 0 || length > bytes.length - at) break;
    if (key === target && wire === 2) return bytes.subarray(at, at + length);
    at += length;
  }
  return undefined;
}

function readMessage(data: Uint8Array | undefined, fieldNumber: number): Buffer | undefined {
  const value = readField(data, fieldNumber);
  return Buffer.isBuffer(value) ? value : undefined;
}

function readSafeNonNegativeInt(data: Uint8Array | undefined, fieldNumber: number): number | undefined {
  const value = readField(data, fieldNumber);
  if (value === undefined) return 0;
  if (typeof value !== 'bigint' || value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(value);
}

function parseGenMetadataRow(data: Uint8Array): { counts: TokenCounts; contextWindow?: number } | undefined {
  try {
    const metadata = readMessage(data, 1);
    const stats = readMessage(metadata, 4);
    if (!stats) return undefined;
    // ModelUsageStats: 2=input_tokens (uncached), 3=output_tokens, 4=cache_write_tokens, 5=cache_read_tokens, 9=thinking_output_tokens.
    const uncachedInput = readSafeNonNegativeInt(stats, 2);
    const outputTokens = readSafeNonNegativeInt(stats, 3);
    const cacheWrite = readSafeNonNegativeInt(stats, 4);
    const cachedInputTokens = readSafeNonNegativeInt(stats, 5);
    const reasoningOutputTokens = readSafeNonNegativeInt(stats, 9);
    if (
      uncachedInput === undefined ||
      outputTokens === undefined ||
      cacheWrite === undefined ||
      cachedInputTokens === undefined ||
      reasoningOutputTokens === undefined
    ) {
      return undefined;
    }
    if (reasoningOutputTokens > outputTokens) return undefined;
    const inputTokens = uncachedInput + cacheWrite + cachedInputTokens;
    const totalTokens = inputTokens + outputTokens;
    if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(totalTokens) || totalTokens <= 0) {
      return undefined;
    }
    const windowStats = readMessage(readMessage(metadata, 9), 10);
    const rawWindow = readSafeNonNegativeInt(windowStats, 4);
    const contextWindow = rawWindow && rawWindow > 0 && rawWindow <= MAX_CONTEXT_WINDOW ? rawWindow : undefined;
    return {
      counts: { inputTokens, outputTokens, cachedInputTokens, reasoningOutputTokens, totalTokens },
      ...(contextWindow !== undefined ? { contextWindow } : {}),
    };
  } catch {
    return undefined;
  }
}

function zeroCounts(): TokenCounts {
  return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
}

function addCounts(target: TokenCounts, delta: TokenCounts): boolean {
  const next: TokenCounts = {
    inputTokens: target.inputTokens + delta.inputTokens,
    outputTokens: target.outputTokens + delta.outputTokens,
    cachedInputTokens: target.cachedInputTokens + delta.cachedInputTokens,
    reasoningOutputTokens: target.reasoningOutputTokens + delta.reasoningOutputTokens,
    totalTokens: target.totalTokens + delta.totalTokens,
  };
  if (!Object.values(next).every(value => Number.isSafeInteger(value) && value >= 0)) return false;
  Object.assign(target, next);
  return true;
}

function readNative<T>(file: string, read: (db: DatabaseSync) => T): T | undefined {
  let db: DatabaseSync | undefined;
  try {
    const info = lstatSync(file);
    if (info.isSymbolicLink() || !info.isFile()) return undefined;
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250');
    return read(db);
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** Snapshot the last gen_metadata row index immediately before dispatching a prompt turn. */
export function antigravityLastGenMetadata(nativeId: string, root = antigravityDataRoot()): number | undefined {
  if (!conversationId.test(nativeId)) return undefined;
  return readNative(join(root, 'conversations', `${nativeId}.db`), db => {
    const row = db.prepare('SELECT max(idx) AS idx FROM gen_metadata').get();
    return typeof row?.idx === 'number' && Number.isSafeInteger(row.idx) && row.idx >= 0 ? row.idx : undefined;
  });
}

/**
 * Read persisted cumulative and per-turn ModelUsageStats from Antigravity's read-only SQLite store.
 * Persisted totals survive Antigravity's 90s idle writer teardown and include prompt cache reads.
 */
export function readAntigravityUsage(
  nativeId: string,
  afterIdx?: number,
  cache?: AntigravityUsageCache,
  root = antigravityDataRoot(),
): AntigravityTurnUsageResult | undefined {
  if (!conversationId.test(nativeId)) return undefined;
  const baseline = afterIdx !== undefined && Number.isSafeInteger(afterIdx) && afterIdx >= 0 ? afterIdx : -1;
  return readNative(join(root, 'conversations', `${nativeId}.db`), db => {
    const incremental = Boolean(cache && cache.lastIdx <= baseline);
    const rows = (
      incremental
        ? db
            .prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? AND length(data) <= ? ORDER BY idx ASC')
            .all(cache!.lastIdx, MAX_ROW_BYTES)
        : db
            .prepare('SELECT idx, data FROM gen_metadata WHERE length(data) <= ? ORDER BY idx ASC')
            .all(MAX_ROW_BYTES)
    ) as Array<{ idx?: unknown; data?: unknown }>;

    const total = incremental ? { ...cache!.total } : zeroCounts();
    const last = zeroCounts();
    let lastIdx = incremental ? cache!.lastIdx : -1;
    let modelContextWindow = incremental ? cache!.modelContextWindow : undefined;

    for (const row of rows) {
      if (typeof row.idx !== 'number' || !Number.isSafeInteger(row.idx) || row.idx < 0) continue;
      if (!(row.data instanceof Uint8Array)) continue;
      const parsed = parseGenMetadataRow(row.data);
      if (!parsed) continue;
      if (!addCounts(total, parsed.counts)) return undefined;
      if (row.idx > baseline) {
        if (!addCounts(last, parsed.counts)) return undefined;
      }
      if (row.idx > lastIdx) lastIdx = row.idx;
      if (parsed.contextWindow !== undefined) modelContextWindow = parsed.contextWindow;
    }

    if (last.totalTokens <= 0 || lastIdx < 0) return undefined;
    if ((Object.keys(last) as Array<keyof TokenCounts>).some(key => last[key] > total[key])) return undefined;
    return {
      usage: {
        total,
        last,
        ...(modelContextWindow !== undefined ? { modelContextWindow } : {}),
      },
      cache: {
        lastIdx,
        total,
        ...(modelContextWindow !== undefined ? { modelContextWindow } : {}),
      },
    };
  });
}
