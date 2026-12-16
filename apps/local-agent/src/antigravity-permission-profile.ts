import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isRecord } from './util.js';

const exec = promisify(execFile);
export async function linuxSandboxAvailable(): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  try {
    await exec('unshare', ['--user', '--map-root-user', '--mount', '--net', '--pid', '--fork', 'true'], { timeout: 3000 });
    return true;
  } catch { return false; }
}

async function nativeSettings(root: string) {
  try { return await readFile(join(root, 'settings.json'), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '{}';
    throw error;
  }
}

// ACP reads toolPermission from its CLI directory. The global --settings flag
// is parsed by the interactive CLI but does not override the ACP tool policy.
export async function createAntigravityPermissionProfile(
  policy: 'request-review' | 'proceed-in-sandbox',
  root = join(homedir(), '.gemini', 'antigravity-cli'),
) {
  const source = await nativeSettings(root);
  let settings: unknown;
  try { settings = JSON.parse(source.replace(/^\uFEFF/, '')); }
  catch { throw new Error('Invalid Antigravity CLI settings'); }
  if (!isRecord(settings)) throw new Error('Invalid Antigravity CLI settings');
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  const original = digest(source);
  await mkdir(root, {recursive:true,mode:0o700});
  const dir = await mkdtemp(join(root, '.agentfleets-acp-'));
  const close = () => rm(dir, {recursive:true, force:true});
  try {
    for (const name of ['cache', 'log']) {
      await mkdir(join(root, name), {recursive:true,mode:0o700});
      await symlink(join(root, name), join(dir, name));
    }
    await writeFile(join(dir, 'settings.json'), JSON.stringify({...settings, toolPermission:policy,
      enableTerminalSandbox:policy === 'proceed-in-sandbox'}), {mode:0o600});
    return {name:basename(dir), close, current:async () => digest(await nativeSettings(root)) === original};
  } catch (error) {
    await close();
    throw error;
  }
}
