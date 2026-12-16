import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAntigravitySwarm } from '../src/antigravity-swarm.js';

test('Swarm reads only the bound coordinator and its recent main channel posts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-swarm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID(), dir = join(root, 'brain', id, '.system_generated', 'swarm');
  await mkdir(dir, { recursive: true });
  assert.equal((await readAntigravitySwarm(id, root)).board, null);
  await writeFile(join(dir, 'swarm.json'), '{}');
  await assert.rejects(readAntigravitySwarm(id, root), { code: 'SUBAGENTS_REMOTE_BOARD' });
  await writeFile(join(dir, 'members.json'), JSON.stringify({title:'Review', members:{lead:{role:'coordinator',model:'Carbon',conversation_id:id}}}));
  const posts = Array.from({length:82}, (_,seq) => JSON.stringify({seq,agent:'lead',time:'09:42',text:'Post '+seq}));
  posts.push(JSON.stringify({seq:82,text:'private',channel:'private'}), '{"seq"');
  await writeFile(join(dir, 'board.jsonl'), posts.join('\n'));
  const { board } = await readAntigravitySwarm(id, root);
  assert.deepEqual(board?.members, [{ name:'lead', role:'coordinator', model:'Carbon', stopped:false }]);
  assert.equal(board?.partial, true);
  assert.equal(board?.posts[0]?.seq, 2);
  assert.deepEqual(board?.posts.at(-1), { seq:81, author:'lead', time:'09:42', text:'Post 81' });
  assert.equal((await readAntigravitySwarm(randomUUID(), root)).board, null);
  await assert.rejects(readAntigravitySwarm('../'+id, root), { code: 'SUBAGENTS_INVALID' });
});
