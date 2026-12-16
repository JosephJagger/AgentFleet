import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const worker = readFileSync(new URL('./public/sw.js', import.meta.url), 'utf8');
const bootstrap = readFileSync(new URL('./public/startup.js', import.meta.url), 'utf8');
const response = (text, ok = true) => ({ text, ok, type: 'basic', clone() { return this; } });
function harness(fetch, slowCache = false, stalledRead = false) {
  const handlers = {}, entries = new Map(), timers = [];
  const key = request => typeof request === 'string' ? request : new URL(request.url).pathname;
  const cache = { match: async request => stalledRead ? new Promise(() => {}) : entries.get(key(request)), put: async (request, value) => { entries.set(key(request), value); if (slowCache) await new Promise(() => {}); } };
  vm.runInNewContext(worker, {
    self: { location: { origin: 'https://panel.test' }, addEventListener: (type, fn) => { handlers[type] = fn; } },
    URL, fetch, caches: { open: async () => cache },
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
  });
  return { entries, timers, request(path, mode = 'cors', method = 'GET') {
    let result;
    handlers.fetch({ request: { url: `https://panel.test${path}`, method, mode }, respondWith: promise => { result = promise; }, waitUntil: promise => { void promise.catch(() => {}); } });
    return result;
  } };
}

test('cached fingerprinted assets make zero network requests', async () => {
  let requests = 0;
  const h = harness(async () => { requests++; throw Error('offline'); });
  h.entries.set('/assets/index-abcdefgh.js', response('bundle'));
  assert.equal((await h.request('/assets/index-abcdefgh.js')).text, 'bundle');
  assert.equal(requests, 0);
});

test('first asset visit downloads once and later visits reuse it', async () => {
  let requests = 0;
  const h = harness(async () => { requests++; return response('bundle'); });
  await h.request('/assets/index-abcdefgh.js');
  await h.request('/assets/index-abcdefgh.js');
  assert.equal(requests, 1);
});

test('refresh and deep-link navigation never use old cached entry HTML', () => {
  const h = harness(() => { throw Error('navigation must stay with the browser'); });
  h.entries.set('/', response('old entry with removed bundles'));
  for (const path of ['/', '/sessions/example', '/workbench/host', '/settings']) {
    assert.equal(h.request(path, 'navigate'), undefined);
  }
});

test('startup scripts and styles are revalidated by the browser', () => {
  const h = harness(() => { throw Error('bootstrap must stay with the browser'); });
  for (const path of ['/startup.css', '/startup.js', '/theme-init.js']) {
    h.entries.set(path, response('old bootstrap'));
    assert.equal(h.request(path), undefined);
  }
});

test('stalled cache reads fall back to exactly one network request', async () => {
  let requests = 0;
  const h = harness(async () => { requests++; return response('new bundle'); }, false, true);
  const pending = h.request('/assets/index-abcdefgh.js');
  await new Promise(resolve => setImmediate(resolve));
  h.timers[0]();
  assert.equal((await pending).text, 'new bundle');
  assert.equal(requests, 1);
});

test('session history, images and mutation requests bypass the worker', () => {
  const h = harness(() => { throw Error('must not fetch'); });
  for (const path of ['/api/dashboard', '/api/sessions/x/events?limit=100', '/api/sessions/x/files?generatedEvent=y', '/uploads/image.png']) {
    assert.equal(h.request(path), undefined);
  }
  assert.equal(h.request('/', 'cors', 'POST'), undefined);
});

test('startup fallback localizes and offers user-controlled recovery', async () => {
  const status = { isConnected: true, textContent: '' };
  const retry = { hidden: true, textContent: '', addEventListener: (type, fn) => { retry.click = fn; } };
  let delayed, reloads = 0; const deleted = []; let unregistered = 0;
  vm.runInNewContext(bootstrap, {
    document: { getElementById: id => id === 'startup-status' ? status : retry },
    localStorage: { getItem: () => 'zh-TW' },
    window: { caches: true },
    caches: { keys: async () => ['agentfleet-shell-v6', 'unrelated-app'], delete: async key => { deleted.push(key); } },
    navigator: { languages: ['en'], serviceWorker: { getRegistrations: async () => [
      { scope: 'https://panel.test/', unregister: async () => { unregistered++; } },
      { scope: 'https://panel.test/other/', unregister: () => { throw Error('must preserve other apps'); } },
    ] } },
    location: { origin: 'https://panel.test', reload: () => { reloads++; } },
    setTimeout: fn => { delayed = fn; }, clearTimeout() {},
  });
  assert.equal(status.textContent, '正在開啟工作區…');
  delayed();
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, '重新載入');
  assert.equal(reloads, 0);
  await retry.click();
  assert.equal(reloads, 1);
  assert.deepEqual(deleted, ["agentfleet-shell-v6"]);
  assert.equal(unregistered, 1);
});

test('first download streams to the page without waiting for cache storage', { timeout: 1000 }, async () => {
  const h = harness(async () => response('streaming bundle'), true);
  assert.equal((await h.request('/assets/index-abcdefgh.js')).text, 'streaming bundle');
});

test('worker update is attempted even before the app can mount', () => {
  let registered;
  vm.runInNewContext(bootstrap, {
    navigator: { serviceWorker: { register: (url, options) => { registered = [url, options.updateViaCache]; return Promise.resolve(); } } },
    location: { protocol: 'https:' }, document: { getElementById: () => null },
  });
  assert.deepEqual(registered, ['/sw.js', 'none']);
});
