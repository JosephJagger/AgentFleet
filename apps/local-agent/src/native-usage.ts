import { homedir } from "node:os";
import { open, realpath } from "node:fs/promises";
import { relative, isAbsolute, join, resolve } from "node:path";
import { tokenUsage } from "./usage.js";
import { isRecord } from "./util.js";

async function openVerifiedRollout(home: string | undefined, path: string | undefined) {
  if (!home || !path) return;
  const root = await realpath(home), target = await realpath(path);
  const allowed = [join(root, "sessions"), join(root, "archived_sessions")].some(dir => {
    const child = relative(dir, target);
    return child !== "" && child !== ".." && !child.startsWith(".." + (process.platform === "win32" ? "\\" : "/")) && !isAbsolute(child);
  });
  const comparable = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  if (!allowed || comparable(target) !== comparable(resolve(path))) return;
  const file = await open(target, "r");
  const stat = await file.stat();
  if (!stat.isFile() || stat.nlink !== 1) { await file.close(); return; }
  return { file, stat };
}

/** Fingerprint only a verified native record. Never trust timestamps without file identity. */
export async function nativeHistoryFingerprint(home: string | undefined, path: string | undefined, threadId: string): Promise<string | undefined> {
  try {
    const verified = await openVerifiedRollout(home, path);
    if (!verified) return;
    try {
      const head = Buffer.alloc(Math.min(verified.stat.size, 64 * 1024));
      const { bytesRead } = await verified.file.read(head, 0, head.length, 0);
      const header = JSON.parse(head.subarray(0, bytesRead).toString("utf8").split("\n")[0]!);
      if (header?.type !== "session_meta" || header?.payload?.id !== threadId) return;
      const after = await verified.file.stat();
      const key = (s: typeof after) => [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(":");
      if (key(after) !== key(verified.stat)) return;
      return `v1:${key(after)}`;
    } finally { await verified.file.close(); }
  } catch { return; }
}

/** The immutable rollout header is the authoritative cwd when thread/list briefly reports another thread's cwd. */
export async function readNativeSessionCwd(home: string | undefined, path: string | undefined, threadId: string): Promise<string | undefined> {
  try {
    const verified = await openVerifiedRollout(home, path);
    if (!verified) return;
    try {
      const head = Buffer.alloc(Math.min(verified.stat.size, 64 * 1024));
      const read = await verified.file.read(head, 0, head.length, 0);
      const firstLine = head.subarray(0, read.bytesRead).toString("utf8").split("\n")[0];
      const meta: unknown = JSON.parse(firstLine!);
      if (!isRecord(meta) || meta.type !== "session_meta" || !isRecord(meta.payload) || meta.payload.id !== threadId || typeof meta.payload.cwd !== "string") return;
      return meta.payload.cwd;
    } finally { await verified.file.close(); }
  } catch { return; }
}

// Read only native counters; never resume the thread or acquire its writer lock.
// Bound reads even when a rollout contains large inline images or a partial append.
async function readNativeUsageUncached(home: string | undefined, path: string | undefined, threadId: string): Promise<{ usage: Record<string, unknown>; occurredAt: string } | undefined> {
  if (!home || !path) return;
  try {
    const verified = await openVerifiedRollout(home, path);
    if (!verified) return;
    const { file, stat } = verified;
    try {
      const head = Buffer.alloc(Math.min(stat.size, 64 * 1024));
      const headRead = await file.read(head, 0, head.length, 0);
      const firstLine = head.subarray(0, headRead.bytesRead).toString("utf8").split("\n")[0];
      const meta: unknown = JSON.parse(firstLine!);
      if (!isRecord(meta) || meta.type !== "session_meta" || !isRecord(meta.payload) || meta.payload.id !== threadId) return;
      const start = Math.max(0, stat.size - 4 * 1024 * 1024);
      const tail = Buffer.alloc(stat.size - start);
      const tailRead = await file.read(tail, 0, tail.length, start);
      const lines = tail.subarray(0, tailRead.bytesRead).toString("utf8").split("\n");
      lines.pop(); // Incomplete trailing record is retried on the next sync.
      if (start > 0) lines.shift();
      for (const line of lines.reverse()) {
        let row: unknown; try { row = JSON.parse(line); } catch { continue; }
        if (!isRecord(row) || row.type !== "event_msg" || !isRecord(row.payload) || row.payload.type !== "token_count" || !isRecord(row.payload.info)) continue;
        const info = row.payload.info;
        const convert = (value: unknown) => {
          if (!isRecord(value)) return;
          return { inputTokens: value.input_tokens, outputTokens: value.output_tokens, cachedInputTokens: value.cached_input_tokens,
            reasoningOutputTokens: value.reasoning_output_tokens, totalTokens: value.total_tokens };
        };
        const usage = tokenUsage({ total: convert(info.total_token_usage), last: convert(info.last_token_usage), modelContextWindow: info.model_context_window });
        const timestamp = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
        if (usage && Number.isFinite(timestamp) && timestamp <= Date.now() + 60_000) return { usage, occurredAt: new Date(timestamp).toISOString() };
      }
    } finally { await file.close(); }
  } catch { /* Missing, rotated, or inaccessible history must not disable sync. */ }
}

// Caching is bound to the verified record, not a timer. No token-count tail (and
// its embedded image lines) is re-read while the source remains unchanged.
const usageCache = new Map<string, {fingerprint:string;value:Awaited<ReturnType<typeof readNativeUsageUncached>>}>();
export async function readNativeUsage(home: string | undefined, path: string | undefined, threadId: string) {
  const fingerprint = await nativeHistoryFingerprint(home,path,threadId);
  const key = JSON.stringify([home,path,threadId]);
  const prior = usageCache.get(key);
  if (fingerprint && prior?.fingerprint === fingerprint) return prior.value;
  const value = await readNativeUsageUncached(home,path,threadId);
  if (fingerprint && await nativeHistoryFingerprint(home,path,threadId) === fingerprint) {
    if (usageCache.size >= 1000) usageCache.delete(usageCache.keys().next().value!);
    usageCache.set(key,{fingerprint,value});
  }
  return value;
}

export async function claudeHistoryFingerprint(path: string | undefined, threadId: string): Promise<string | undefined> {
  if (!path || !/^claude_[a-f0-9-]{36}$/i.test(threadId)) return;
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const root = await realpath(process.env.CLAUDE_CONFIG_DIR || join(homedir(),".claude"));
    const target = await realpath(path), child = relative(join(root,"projects"),target);
    if (target !== resolve(path) || child.startsWith("..") || isAbsolute(child) || !target.endsWith(threadId.slice(7)+".jsonl")) return;
    file = await open(target,"r"); const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1) return;
    const buffer = Buffer.alloc(Math.min(stat.size,64*1024));
    const {bytesRead} = await file.read(buffer,0,buffer.length,0);
    // The SDK identity plus the canonical session filename bind this source.
    // Claude may begin with a file-history snapshot without a sessionId.
    const first = JSON.parse(buffer.subarray(0,bytesRead).toString("utf8").split("\n")[0]!);
    if (first?.sessionId !== undefined && first.sessionId !== threadId.slice(7)) return;
    const after = await file.stat();
    const key = (s: typeof stat) => [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(":");
    return key(stat) === key(after) ? `claude-v1:${key(after)}` : undefined;
  } catch { return; } finally { await file?.close(); }
}
