import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { classifyAcpAccess } from './acp-access-error.js';
import type { AcpExecutable } from './acp-providers.js';
import { parseAntigravityQuota, type AntigravityQuota } from './antigravity-quota-format.js';
import { isRecord } from './util.js';
export type { AntigravityQuota } from './antigravity-quota-format.js';

export function parseUsageStdout(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) throw new SyntaxError('Empty /usage output');
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!.trim();
      if (line.startsWith('{') && line.endsWith('}')) {
        try {
          return JSON.parse(line);
        } catch {
          // Keep scanning earlier lines for a complete JSON payload.
        }
      }
    }
    throw new SyntaxError('Malformed /usage JSON output');
  }
}

export function antigravityUsageQuota(value: unknown, observedAt = new Date().toISOString()): AntigravityQuota | undefined {
  if (
    !isRecord(value) ||
    value.status !== 'SUCCESS' ||
    value.conversation_id !== '' ||
    value.num_turns !== 0 ||
    !isRecord(value.usage) ||
    value.usage.total_tokens !== 0 ||
    !isRecord(value.command) ||
    value.command.name !== 'usage' ||
    !isRecord(value.command.data) ||
    !Array.isArray(value.command.data.groups) ||
    value.command.data.groups.length > 20
  )
    return;
  const windows: AntigravityQuota['windows'] = [];
  for (const group of value.command.data.groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets) || group.buckets.length > 20) continue;
    for (const b of group.buckets) {
      if (!isRecord(b) || typeof b.id !== 'string' || !['gemini-weekly', 'gemini-5h', '3p-weekly', '3p-5h'].includes(b.id)) continue;
      if (b.disabled === true) continue;
      if (
        b.window !== (b.id.endsWith('-weekly') ? 'weekly' : '5h') ||
        typeof b.remaining_fraction !== 'number' ||
        !Number.isFinite(b.remaining_fraction) ||
        b.remaining_fraction < 0 ||
        b.remaining_fraction > 1
      )
        return;
      let resetsAt: number | null;
      if (b.reset_time === null || b.reset_time === undefined || b.reset_time === '') {
        resetsAt = null;
      } else if (typeof b.reset_time === 'string') {
        const resetTime = Date.parse(b.reset_time);
        if (!Number.isFinite(resetTime)) return;
        // Native /usage can use the Unix epoch for an unspecified reset time.
        resetsAt = resetTime === 0 ? null : Math.floor(resetTime / 1000);
      } else {
        return;
      }
      windows.push({
        bucket: b.id.startsWith('gemini-') ? 'antigravity-gemini' : 'antigravity-3p',
        window: b.window as 'weekly' | '5h',
        windowMinutes: b.window === 'weekly' ? 10080 : 300,
        remainingPercent: b.remaining_fraction * 100,
        usedPercent: (1 - b.remaining_fraction) * 100,
        resetsAt,
      });
    }
  }
  return parseAntigravityQuota({ observedAt, windows });
}

const exec = promisify(execFile);

async function run(executable: AcpExecutable, owned: Set<number>): Promise<unknown> {
  // /usage is a native read-only slash command, not an ACP prompt or conversation.
  const task = exec(executable.executable, [...executable.prefix, '-p', '/usage', '--output-format', 'json'], {
    cwd: homedir(),
    timeout: 60_000,
    killSignal: 'SIGKILL',
    maxBuffer: 128 * 1024,
    windowsHide: true,
    encoding: 'utf8',
  });
  const pid = task.child.pid;
  if (pid) {
    owned.add(pid);
    task.child.once('close', () => owned.delete(pid));
  }
  const { stdout } = await task;
  return parseUsageStdout(stdout);
}

async function readBoundedFile(path: string): Promise<string | undefined> {
  const info = await lstat(path).catch(() => undefined);
  if (!info || info.isSymbolicLink() || !info.isFile() || info.size === 0 || info.size > 65536) return undefined;
  return readFile(path, 'utf8').catch(() => undefined);
}

function jwtSubject(idToken: string): string {
  const parts = idToken.split('.');
  if (parts.length !== 3) return idToken;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof payload.sub === 'string' && payload.sub.trim()) return payload.sub.trim();
    if (typeof payload.email === 'string' && payload.email.trim()) return payload.email.trim();
  } catch {
    // Opaque token: fall back to raw string.
  }
  return idToken;
}

/**
 * Stable per-account hash held in memory only for cache/revocation checks.
 * Uses immutable principal fields (`refresh_token` / `sub` / `account`) rather
 * than `stat` metadata so routine hourly OAuth access-token refreshes inside
 * `agy` do not discard valid quota snapshots.
 */
export async function antigravityCredentialIdentity(home = homedir(), env = process.env): Promise<string | undefined> {
  const oauthPath = join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  const rawOauth = await readBoundedFile(oauthPath);
  if (rawOauth !== undefined) {
    let stable: string | undefined;
    try {
      const parsed = JSON.parse(rawOauth) as unknown;
      if (isRecord(parsed)) {
        const token = isRecord(parsed.token) ? parsed.token : undefined;
        const pick = (...values: unknown[]): string | undefined => {
          for (const v of values) if (typeof v === 'string' && v.trim()) return v.trim();
          return undefined;
        };
        const refresh = pick(token?.refresh_token, parsed.refresh_token, token?.refreshToken, parsed.refreshToken);
        const email = pick(parsed.id_token_email, parsed.email, parsed.account, token?.email);
        const idToken = pick(token?.id_token, parsed.id_token, token?.idToken, parsed.idToken);
        const access = pick(token?.access_token, parsed.access_token, token?.accessToken, parsed.accessToken);
        if (refresh) {
          stable = `refresh:${refresh}`;
        } else if (email) {
          stable = `email:${email}`;
        } else if (idToken) {
          stable = `id:${jwtSubject(idToken)}`;
        } else if (access) {
          stable = `access:${access}`;
        }
      }
    } catch {
      // Non-JSON token format falls through to raw content hash.
    }
    if (!stable && rawOauth.trim()) stable = `raw:${rawOauth.trim()}`;
    if (stable) return createHash('sha256').update(`agy-oauth:${stable}`).digest('hex');
  }

  const adcEnv = env.AGY_ADC_AUTH;
  const gacPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim() || join(home, '.config', 'gcloud', 'application_default_credentials.json');
  const rawAdc = await readBoundedFile(gacPath);
  if (rawAdc !== undefined) {
    try {
      const parsed = JSON.parse(rawAdc) as unknown;
      if (isRecord(parsed)) {
        const key = parsed.refresh_token ?? parsed.client_email ?? parsed.quota_project_id;
        if (typeof key === 'string' && key.trim()) {
          return createHash('sha256').update(`agy-adc:${key.trim()}`).digest('hex');
        }
      }
    } catch {
      // Ignore malformed ADC files unless explicit env auth is enabled.
    }
  }
  if (adcEnv && !['0', 'false', 'no'].includes(adcEnv.toLowerCase())) {
    return createHash('sha256').update(`agy-adc:env:${adcEnv}`).digest('hex');
  }
  return undefined;
}

export class AntigravityQuotaReader {
  private next = 0;
  private failures = 0;
  private explicitlyUnavailable = false;
  private key: string | undefined;
  private value: AntigravityQuota | undefined;
  private pending: Promise<AntigravityQuota | undefined> | undefined;

  constructor(private readonly deps: { run: typeof run; identity: () => Promise<string | undefined>; now: () => number } = { run, identity: () => antigravityCredentialIdentity(), now: Date.now }) {}

  get isUnavailable(): boolean {
    return this.explicitlyUnavailable;
  }

  retry(): void {
    this.next = 0;
    this.failures = 0;
  }

  clear(unavailable = false): void {
    this.value = undefined;
    this.key = undefined;
    this.failures = 0;
    this.explicitlyUnavailable = unavailable;
  }

  read(executable: AcpExecutable, owned: Set<number>): Promise<AntigravityQuota | undefined> {
    const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(executable.version);
    if (!version || Number(version[1]) < 1 || (Number(version[1]) === 1 && (Number(version[2]) < 5 || (Number(version[2]) === 5 && Number(version[3]) < 10)))) {
      return Promise.resolve(undefined);
    }
    if (this.pending) return this.pending;
    this.pending = this.refresh(executable, owned).finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async refresh(executable: AcpExecutable, owned: Set<number>): Promise<AntigravityQuota | undefined> {
    const key = await this.deps.identity();
    // The native CLI can be logged in through a keyring with no readable OAuth file.
    // A local identity scopes stale snapshots; /usage determines quota availability.
    if (key !== this.key) {
      this.clear(true);
      this.next = 0;
    }
    this.key = key;
    if (this.deps.now() < this.next) return this.value;
    this.next = this.deps.now() + 300_000;
    try {
      const value = antigravityUsageQuota(await this.deps.run(executable, owned), new Date(this.deps.now()).toISOString());
      const after = await this.deps.identity();
      if (after !== key) {
        this.clear(true);
        this.next = 0;
        return undefined;
      }
      if (!value) throw new Error('Native quota unavailable');
      this.failures = 0;
      this.explicitlyUnavailable = false;
      this.value = value;
    } catch (error) {
      const code = isRecord(error) ? error.code : undefined;
      const stderr = isRecord(error) && typeof error.stderr === 'string' ? error.stderr : undefined;
      const noQuotaAuth = code === 2 || classifyAcpAccess(stderr) === 'credentials';
      if (noQuotaAuth || (await this.deps.identity()) !== key) {
        this.clear(true);
        this.key = key;
        this.next = noQuotaAuth ? this.deps.now() + 300_000 : 0;
        return undefined;
      }
      this.failures += 1;
      const backoff = Math.min(120_000 * 2 ** (this.failures - 1), 900_000);
      this.next = this.deps.now() + backoff;
      if (!key) {
        this.value = undefined;
        this.explicitlyUnavailable = true;
      } else if (this.value) {
        this.value = { ...this.value, refreshFailed: true };
      }
    }
    return this.value;
  }
}
