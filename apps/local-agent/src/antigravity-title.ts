import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { antigravityDataRoot } from "./antigravity-sessions.js";
import { syncDirectory } from "./durable-file.js";
import { AgentError } from "./errors.js";

// The annotation layout is shared by stable 1.5.x patch releases starting at 1.5.22.
// Keep other release lines gated until their native title storage has been verified.
export function supportsAntigravityRename(version: string): boolean {
  const match = /^1\.5\.(\d+)$/.exec(version);
  return !!match && Number(match[1]) >= 22;
}

const changed = () => new AgentError("THREAD_NAME_CONFLICT", "宿主机标题或注释已变化，请刷新后重试");

// agy stores user titles alongside pin, archive and tag annotations. Preserve the
// other fields byte-for-byte and reject unfamiliar syntax before writing.
function titleField(text: string) {
  const field = /\s*([a-zA-Z_]\w*)\s*:\s*("(?:\\.|[^"\\])*"|true|false|-?\d+)\s*/gy;
  let at = 0;
  let result: { value: string; start: number; end: number } | undefined;
  while (at < text.length && text.slice(at).trim()) {
    const match = field.exec(text);
    if (!match || match.index !== at) throw changed();
    at = field.lastIndex;
    if (match[1] !== "title") continue;
    let previous: unknown;
    try { previous = JSON.parse(match[2]!); } catch { throw changed(); }
    if (result || typeof previous !== "string") throw changed();
    const start = match.index + match[0].indexOf(match[2]!);
    result = { value: previous, start, end: start + match[2]!.length };
  }
  return result;
}

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

async function readAnnotation(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0)).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 64 * 1024 || (await lstat(path)).isSymbolicLink()) throw changed();
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}

export async function readAntigravityTitle(id: string, root = antigravityDataRoot()) {
  if (!uuid.test(id)) return undefined;
  const directory = join(root, "annotations");
  try {
    if (!(await lstat(directory)).isDirectory()) return undefined;
    return titleField(await readAnnotation(join(directory, id + ".pbtxt")) ?? "")?.value;
  } catch { return undefined; }
}

export async function writeAntigravityTitle(id: string, name: string, expectedNative: string, root = antigravityDataRoot()) {
  if (!uuid.test(id)) throw changed();
  const directory = join(root, "annotations");
  await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
  if (!(await lstat(directory)).isDirectory()) throw changed();
  const path = join(directory, id + ".pbtxt");
  const original = await readAnnotation(path);
  const text = original ?? "";
  const field = titleField(text);
  if (field?.value && field.value !== expectedNative) throw changed();
  const next = field ? text.slice(0, field.start) + JSON.stringify(name) + text.slice(field.end)
    : text + "\ntitle:" + JSON.stringify(name) + "\n";
  const temporary = join(directory, "." + randomUUID() + ".tmp");
  const handle = await open(temporary, "wx", 0o600);
  try {
    try { await handle.writeFile(next); await handle.sync(); } finally { await handle.close(); }
    if (original === undefined) await link(temporary, path);
    else {
      if (await readAnnotation(path) !== original) throw changed();
      await rename(temporary, path);
    }
    await syncDirectory(directory);
  } finally { await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; }); }
}
