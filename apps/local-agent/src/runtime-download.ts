import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as pause } from "node:timers/promises";
import { AgentError } from "./errors.js";

/** Called under the version lock. Keep partial bytes across checks, but never
 * execute them until the entire publisher-provided SHA-256 has been verified. */
export async function downloadRuntime(options: {
  url: URL; path: string; size: number; sha256: string; signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  chunkBytes?: number; idleTimeoutMs?: number; totalTimeoutMs?: number;
}): Promise<void> {
  const chunkBytes = options.chunkBytes ?? 4 * 1024 * 1024;
  const deadline = AbortSignal.timeout(options.totalTimeoutMs ?? 30 * 60_000);
  const overall = AbortSignal.any([deadline, ...(options.signal ? [options.signal] : [])]);
  let offset = 0, failures = 0, reported = -1;
  const progress = () => {
    const percent = Math.floor(offset / options.size * 100);
    if (percent !== reported) { reported = percent; options.onProgress?.(percent); }
  };
  try {
    const stat = await lstat(options.path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new AgentError("RUNTIME_PATH_UNSAFE", "下载缓存路径无效");
    if (stat.size > options.size) await rm(options.path);
    else offset = stat.size;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  progress();
  while (offset < options.size) {
    overall.throwIfAborted();
    if (offset === 0) await rm(options.path, {force:true});
    const end = Math.min(options.size - 1, offset + chunkBytes - 1);
    const idle = new AbortController();
    let timer: NodeJS.Timeout;
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(new Error("Codex 下载连续 45 秒无数据，已保留下载进度")), options.idleTimeoutMs ?? 45_000); };
    touch();
    const signal = AbortSignal.any([overall, idle.signal]);
    let response: Response | undefined;
    try {
      response = await fetch(options.url, { redirect: "error", signal, headers: { range: `bytes=${offset}-${end}`, "accept-encoding": "identity" } });
      // Never fall back to another full-file transfer if an intermediary ignores Range.
      if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${offset}-${end}/${options.size}` || !response.body) {
        throw new AgentError("RUNTIME_RANGE_FAILED", `下载节点未返回正确的分段数据（HTTP ${response.status}），已停止下载并保留原版本`);
      }
      let received = 0;
      const maximum = end - offset + 1;
      const bounded = new Transform({transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length; touch();
        callback(received > maximum ? new AgentError("RUNTIME_RANGE_FAILED", "下载分段大小超限") : null, chunk);
      }});
      await pipeline(Readable.fromWeb(response.body as never), bounded,
        createWriteStream(options.path, { flags: offset ? "a" : "wx", mode: 0o600 }), { signal });
      offset = (await lstat(options.path)).size;
      progress();
      if (received !== maximum) throw new Error("下载分段不完整");
    } catch (error) {
      // A broken transfer may still have written useful bytes. Resume at that
      // exact offset on the next request, not at the start of the whole binary.
      try { offset = (await lstat(options.path)).size; } catch { /* No bytes written. */ }
      progress();
      overall.throwIfAborted();
      if (error instanceof AgentError || ++failures >= 3) throw new AgentError("RUNTIME_DOWNLOAD_FAILED", `Codex 下载未完成，已保留 ${offset} / ${options.size} 字节；原版本继续运行。${error instanceof Error ? error.message : ""}`);
      await pause(500 * failures, undefined, {signal:overall});
    } finally {
      clearTimeout(timer!);
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => undefined);
    }
  }
  overall.throwIfAborted();
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(options.path)) hash.update(chunk);
  if (offset !== options.size || hash.digest("hex") !== options.sha256) {
    await rm(options.path, {force:true});
    throw new AgentError("RUNTIME_CHECKSUM_FAILED", "Codex 安装包 SHA-256 不一致，已清除损坏缓存并保留原版本");
  }
}
