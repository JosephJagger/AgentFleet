import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AntigravityQuotaReader,
  antigravityCredentialIdentity,
  antigravityUsageQuota,
  parseUsageStdout,
} from '../src/antigravity-quota.js';

const payload = () => ({
  status: 'SUCCESS',
  conversation_id: '',
  num_turns: 0,
  usage: { total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.9854, reset_time: '2030-01-01T00:00:00Z' },
            { id: 'gemini-5h', window: '5h', remaining_fraction: 0, reset_time: '2030-01-01T00:00:00Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '2030-01-01T00:00:00Z' },
            { id: '3p-5h', window: '5h', remaining_fraction: 0.3, reset_time: '2030-01-01T00:00:00Z' },
          ],
        },
      ],
    },
  },
});

const executable = { executable: '/fixture/agy', prefix: [], version: '1.5.10' };

test('native usage preserves both model groups and exact zero without exporting raw output', () => {
  const p = payload();
  const q = antigravityUsageQuota({ ...p, secret: 'never-store' })!;
  assert.equal(q.windows.length, 4);
  assert.equal(q.windows[0]!.remainingPercent, 98.54);
  assert.equal(q.windows[1]!.remainingPercent, 0);
  assert.equal(q.windows[2]!.bucket, 'antigravity-3p');
  assert.equal(JSON.stringify(q).includes('never-store'), false);
  assert.equal(antigravityUsageQuota({ ...p, num_turns: 1 }), undefined);
  assert.equal(antigravityUsageQuota({ ...p, conversation_id: 'new-session' }), undefined);
  assert.equal(antigravityUsageQuota({ ...p, usage: { total_tokens: 1 } }), undefined);
  p.command.data.groups[0]!.buckets[0]!.remaining_fraction = NaN;
  assert.equal(antigravityUsageQuota(p), undefined);
  const missing = payload();
  Reflect.deleteProperty(missing.command.data.groups[0]!.buckets[0]!, 'remaining_fraction');
  assert.equal(antigravityUsageQuota(missing), undefined);
});

test('usage parser tolerates leading non-JSON stdout lines and nullable reset_time', () => {
  const raw = payload();
  (raw.command.data.groups[0]!.buckets[0]! as { reset_time: string | null }).reset_time = '';
  (raw.command.data.groups[1]!.buckets[1]! as { reset_time: string | null }).reset_time = null;
  const parsed = parseUsageStdout(`Refreshing credentials...\n${JSON.stringify(raw)}\n`);
  const quota = antigravityUsageQuota(parsed)!;
  assert.equal(quota.windows.length, 4);
  assert.equal(quota.windows[0]!.resetsAt, null);
  assert.equal(quota.windows[3]!.resetsAt, null);
});

test('native epoch placeholders leave the other quota windows and valid reset times intact', () => {
  const raw = payload();
  const [weekly, fiveHour] = raw.command.data.groups[1]!.buckets;
  weekly!.reset_time = '1970-01-01T00:00:00Z';
  fiveHour!.reset_time = '1970-01-01T08:00:00+08:00';
  const quota = antigravityUsageQuota(raw);
  assert.ok(quota);
  const knownReset = Date.parse('2030-01-01T00:00:00Z') / 1000;
  assert.deepEqual(quota.windows.map(({ bucket, window, resetsAt, remainingPercent }) => [bucket, window, resetsAt, remainingPercent]), [
    ['antigravity-gemini', 'weekly', knownReset, 98.54],
    ['antigravity-gemini', '5h', knownReset, 0],
    ['antigravity-3p', 'weekly', null, 100],
    ['antigravity-3p', '5h', null, 30],
  ]);
  fiveHour!.reset_time = 'invalid';
  assert.equal(antigravityUsageQuota(raw), undefined);
});

test('quota checks coalesce, cache five minutes, back off exponentially on transient failures, and revoke account changes', async () => {
  let now = Date.now() - 86400000;
  let key: string | undefined = 'a';
  let calls = 0;
  let fail: boolean | { code: number; stderr: string } = false;
  let change = false;
  const reader = new AntigravityQuotaReader({
    identity: async () => key,
    now: () => now,
    run: async () => {
      calls++;
      if (change) key = 'c';
      if (typeof fail === 'object') throw Object.assign(new Error('api-key'), fail);
      if (fail) throw Error('offline');
      return payload();
    },
  });
  const owned = new Set<number>();
  const [a, b] = await Promise.all([reader.read(executable, owned), reader.read(executable, owned)]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  now += 299999;
  await reader.read(executable, owned);
  assert.equal(calls, 1);
  now += 1;
  fail = true;
  const stale1 = await reader.read(executable, owned);
  assert.equal(calls, 2);
  assert.equal(stale1?.refreshFailed, true);
  assert.equal(stale1?.observedAt, a?.observedAt);
  assert.equal(reader.isUnavailable, false);
  // First transient failure backs off for 2m, then doubles to 4m.
  now += 119999;
  await reader.read(executable, owned);
  assert.equal(calls, 2);
  now += 1;
  const stale2 = await reader.read(executable, owned);
  assert.equal(calls, 3);
  assert.equal(stale2?.refreshFailed, true);
  now += 239999;
  await reader.read(executable, owned);
  assert.equal(calls, 3);
  // Real account switch invalidates cached quota and reads fresh quota immediately.
  key = 'b';
  assert.equal(await reader.read(executable, owned), undefined);
  assert.equal(calls, 4);
  fail = false;
  reader.retry();
  change = true;
  assert.equal(await reader.read(executable, owned), undefined);
  change = false;
  assert.ok(await reader.read(executable, owned));
  // Exit code 2 (e.g. GEMINI_API_KEY without subscription quota) marks quota explicitly unavailable.
  reader.retry();
  fail = { code: 2, stderr: 'No quota for GEMINI_API_KEY' };
  assert.equal(await reader.read(executable, owned), undefined);
  assert.equal(reader.isUnavailable, true);
  fail = false;
  now += 300000;
  assert.ok(await reader.read(executable, owned));
  assert.equal(reader.isUnavailable, false);
  key = undefined;
  fail = { code: 2, stderr: 'not logged in' };
  assert.equal(await reader.read(executable, owned), undefined);
  assert.equal(reader.isUnavailable, true);
  const before = calls;
  await reader.read({ ...executable, version: '1.0.0' }, owned);
  assert.equal(calls, before);
});

test('native keyring quota works without a credential file and clears its snapshot on a failed refresh', async () => {
  let key: string | undefined;
  let now = Date.now() - 86400000;
  let calls = 0;
  let offline = false;
  const reader = new AntigravityQuotaReader({
    identity: async () => key,
    now: () => now,
    run: async () => {
      calls++;
      if (offline) throw Error('offline');
      return payload();
    },
  });
  const owned = new Set<number>();
  const quota = await reader.read(executable, owned);
  assert.equal(quota?.windows.length, 4);
  assert.equal(await reader.read(executable, owned), quota);
  assert.equal(calls, 1);
  now += 300_000;
  offline = true;
  assert.equal(await reader.read(executable, owned), undefined);
  assert.equal(reader.isUnavailable, true);
  await reader.read(executable, owned);
  assert.equal(calls, 2);
  offline = false;
  key = 'file-account';
  assert.ok(await reader.read(executable, owned));
  assert.equal(calls, 3);
  assert.equal(reader.isUnavailable, false);
});

test('antigravityCredentialIdentity remains stable across hourly access_token refreshes with same refresh_token', async t => {
  const home = await mkdtemp(join(tmpdir(), 'agy-ident-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const oauthDir = join(home, '.gemini', 'antigravity-cli');
  const oauthFile = join(oauthDir, 'antigravity-oauth-token');
  await mkdir(oauthDir, { recursive: true });
  await writeFile(oauthFile, JSON.stringify({ access_token: 'tok-1', refresh_token: 'ref-primary', expiry_date: 1000 }));
  const id1 = await antigravityCredentialIdentity(home, {});
  assert.match(id1 ?? '', /^[a-f0-9]{64}$/);

  let calls = 0;
  const reader = new AntigravityQuotaReader({
    identity: () => antigravityCredentialIdentity(home, {}),
    now: Date.now,
    run: async () => {
      calls++;
      // Simulate agy refreshing access_token and rewriting the OAuth file mid-/usage execution.
      await writeFile(
        oauthFile,
        JSON.stringify({ access_token: 'tok-2-refreshed-longer-token', refresh_token: 'ref-primary', expiry_date: 9999999 }),
      );
      return payload();
    },
  });
  const quota = await reader.read(executable, new Set());
  assert.equal(calls, 1);
  assert.ok(quota, 'OAuth access_token refresh with unchanged refresh_token must retain newly fetched quota');
  const id2 = await antigravityCredentialIdentity(home, {});
  assert.equal(id2, id1);

  await writeFile(oauthFile, JSON.stringify({ access_token: 'tok-3', refresh_token: 'ref-second-account', expiry_date: 9999999 }));
  const id3 = await antigravityCredentialIdentity(home, {});
  assert.notEqual(id3, id1);

  await rm(oauthFile);
  assert.equal(await antigravityCredentialIdentity(home, {}), undefined);

  const adcFile = join(home, 'adc.json');
  await writeFile(adcFile, JSON.stringify({ client_email: 'worker@example.iam.gserviceaccount.com' }));
  const adcId = await antigravityCredentialIdentity(home, { GOOGLE_APPLICATION_CREDENTIALS: adcFile });
  assert.match(adcId ?? '', /^[a-f0-9]{64}$/);
});

test('antigravityCredentialIdentity handles nested agy 1.5.12 OAuth schema and disabled quota buckets are omitted', async t => {
  const home = await mkdtemp(join(tmpdir(), 'agy-nested-auth-'));
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });
  const oauthDir = join(home, '.gemini', 'antigravity-cli');
  await mkdir(oauthDir, { recursive: true });
  const oauthFile = join(oauthDir, 'antigravity-oauth-token');

  // Exact agy 1.5.12 structure: { token: { access_token, token_type, refresh_token, expiry, expires_in }, auth_method, id_token_email }
  await writeFile(
    oauthFile,
    JSON.stringify({
      token: { access_token: 'tok-v1', token_type: 'Bearer', refresh_token: 'ref-1512', expiry: '2026-11-19T19:00:00Z', expires_in: 3599 },
      auth_method: 'oauth',
      id_token_email: 'user@example.com',
    }),
  );
  const id1 = await antigravityCredentialIdentity(home, {});
  assert.match(id1 ?? '', /^[a-f0-9]{64}$/, 'nested token.refresh_token must yield a valid credential identity');

  // Access token rotation with same refresh_token keeps identical identity.
  await writeFile(
    oauthFile,
    JSON.stringify({
      token: { access_token: 'tok-v2-rotated', token_type: 'Bearer', refresh_token: 'ref-1512', expiry: '2026-11-19T20:00:00Z', expires_in: 3599 },
      auth_method: 'oauth',
      id_token_email: 'user@example.com',
    }),
  );
  assert.equal(await antigravityCredentialIdentity(home, {}), id1);

  // Unknown non-empty JSON schema still falls back to content hash instead of returning undefined.
  await writeFile(oauthFile, JSON.stringify({ opaque_future_field: 'v1' }));
  assert.match((await antigravityCredentialIdentity(home, {})) ?? '', /^[a-f0-9]{64}$/);

  // Real agy 1.5.12 /usage response where 3p-weekly is 0% and 3p-5h is disabled: true (remaining_fraction: 1, no reset_time).
  const parsed = antigravityUsageQuota(
    {
      conversation_id: '',
      status: 'SUCCESS',
      num_turns: 0,
      usage: { total_tokens: 0 },
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.57, reset_time: '2026-11-24T23:28:30Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.58, reset_time: '2026-11-19T20:27:17Z' },
              ],
            },
            {
              buckets: [
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time: '2026-11-25T07:25:21Z' },
                { id: '3p-5h', window: '5h', disabled: true, remaining_fraction: 1 },
              ],
            },
          ],
        },
      },
    },
    '2026-11-19T18:33:00Z',
  );
  assert.ok(parsed);
  assert.deepEqual(
    parsed.windows.map(w => [w.bucket, w.window, Math.round(w.remainingPercent)]),
    [
      ['antigravity-gemini', 'weekly', 57],
      ['antigravity-gemini', '5h', 58],
      ['antigravity-3p', 'weekly', 0],
    ],
    'disabled 3p-5h bucket must be omitted so exhausted weekly quota is not shown alongside fake 100% 5h quota',
  );
});
