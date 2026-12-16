import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { antigravityDataRoot } from './antigravity-sessions.js';
import { AgentError } from './errors.js';
import { isRecord } from './util.js';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const text = (value: unknown, limit: number) => typeof value === 'string' ? value.slice(0, limit) : '';
const invalid = () => new AgentError('SUBAGENTS_INVALID', 'Swarm board unavailable');

async function readFilePart(path: string, limit: number, tail = false) {
  try {
    if (await realpath(path) !== path) throw invalid();
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || (!tail && stat.size > limit)) throw invalid();
      const start = Math.max(0, stat.size - limit);
      const buffer = Buffer.alloc(stat.size - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      const data = buffer.subarray(0, bytesRead);
      const newline = start ? data.indexOf(10) : -1;
      return { body: start && newline < 0 ? '' : data.subarray(newline + 1).toString('utf8'), partial: start > 0 };
    } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function readAntigravitySwarm(id: string, root = antigravityDataRoot()) {
  if (!uuid.test(id)) throw invalid();
  const dir = join(await realpath(root), 'brain', id, '.system_generated', 'swarm');
  const roster = await readFilePart(join(dir, 'members.json'), 256 * 1024);
  if (!roster) {
    if (await readFilePart(join(dir, 'swarm.json'), 64 * 1024)) throw new AgentError('SUBAGENTS_REMOTE_BOARD', 'Remote board');
    return { provider: 'antigravity', board: null };
  }
  const data: unknown = JSON.parse(roster.body);
  if (!isRecord(data) || !isRecord(data.members)) throw invalid();
  const entries = Object.entries(data.members);
  if (entries.length > 256) throw invalid();
  const members = entries.map(([name, value]) => {
    if (!isRecord(value) || name.length > 160) throw invalid();
    return { name, role: text(value.role, 80), model: text(value.model, 160), stopped: value.killed === true };
  });
  const file = await readFilePart(join(dir, 'board.jsonl'), 512 * 1024, true);
  const posts = [];
  const lines = file?.body.split('\n') ?? [];
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    let row: unknown;
    try { row = JSON.parse(line); } catch {
      if (index === lines.length - 1) break; // The writer is still appending this post.
      throw invalid();
    }
    if (!isRecord(row) || !Number.isSafeInteger(row.seq) || typeof row.text !== 'string' || !row.text) continue;
    if (row.channel && row.channel !== 'main') continue;
    posts.push({ seq: Number(row.seq), author: text(row.agent, 160), time: text(row.time, 64),
      text: row.text.length > 2000 ? row.text.slice(0, 1999) + '…' : row.text });
  }
  return { provider: 'antigravity', board: { title: text(data.title, 300), members, posts: posts.slice(-80), partial: !!file?.partial || posts.length > 80 } };
}
