import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';

const base = 'https://tradeapp.example';
const asset = '/_expo/static/js/web/entry-6ebff8860c420d810f31fe4361bd2907.js';
const publicHeaders = {
  'Content-Type': 'application/javascript',
  'Cache-Control': 'public, max-age=31536000, immutable',
};

function setup(t, { originHeaders = publicHeaders, cached = false, cacheReadFails = false, cacheWriteFails = false, originStatus = 200 } = {}) {
  const previousFetch = globalThis.fetch;
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const calls = { fetch: [], match: [], put: [], background: [] };
  globalThis.fetch = async (req) => {
    calls.fetch.push(req);
    return new Response('origin response', { status: originStatus, headers: originHeaders });
  };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
    async match(key) {
      calls.match.push(key);
      if (cacheReadFails) throw new Error('cache unavailable');
      return cached ? new Response('cached response', { headers: publicHeaders }) : undefined;
    },
    async put(key, response) {
      calls.put.push({ key, response });
      if (cacheWriteFails) throw new Error('cache write unavailable');
    }
  } } });
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else delete globalThis.caches;
  });
  const allow = { limit: async () => ({ success: true }) };
  const env = {
    TRADEAPP_ORIGIN_SECRET: 'mock-api-secret',
    VERCEL_PROTECTION_BYPASS: 'mock-frontend-secret',
    API_RATE_LIMITER: allow, AUTH_RATE_LIMITER: allow, SENSITIVE_RATE_LIMITER: allow,
  };
  const ctx = { waitUntil(promise) { calls.background.push(promise); } };
  async function request(path, init) {
    const result = await worker.fetch(new Request(base + path, init), env, ctx);
    await Promise.all(calls.background);
    return result;
  }
  return { calls, request };
}

test('anonymous hashed asset is stored under isolated namespace', async t => {
  const { calls, request } = setup(t);
  const res = await request(asset);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-edge-cache'), 'MISS');
  assert.equal(calls.put.length, 1);
  assert.match(calls.put[0].key.url, /\/__tradeapp_internal_cache\/v2\/_expo\/static\//);
});

test('eligible cache hit avoids origin', async t => {
  const { calls, request } = setup(t, { cached: true });
  const res = await request(asset);
  assert.equal(res.headers.get('x-edge-cache'), 'HIT');
  assert.equal(await res.text(), 'cached response');
  assert.equal(calls.fetch.length, 0);
});

for (const [name, path, headers] of [
  ['authorization', asset, { Authorization: 'Bearer fake' }],
  ['cookie', asset, { Cookie: 'session=fake' }],
  ['query', asset + '?test=1', {}],
  ['range', asset, { Range: 'bytes=0-9' }],
  ['conditional', asset, { 'If-None-Match': '"fake"' }],
  ['unhashed asset', '/_expo/static/config.js', {}],
]) {
  test(name + ' bypasses shared cache', async t => {
    const { calls, request } = setup(t, { cached: true });
    const res = await request(path, { headers });
    assert.equal(res.status, 200);
    assert.equal(calls.match.length, 0);
    assert.equal(calls.put.length, 0);
    assert.equal(calls.fetch.length, 1);
  });
}

for (const [name, headers] of [
  ['private', { ...publicHeaders, 'Cache-Control': 'private, max-age=31536000, immutable' }],
  ['no-store', { ...publicHeaders, 'Cache-Control': 'public, no-store, max-age=31536000, immutable' }],
  ['set-cookie', { ...publicHeaders, 'Set-Cookie': 'session=fake' }],
  ['unsupported vary', { ...publicHeaders, Vary: 'Cookie' }],
  ['wrong content type', { ...publicHeaders, 'Content-Type': 'text/html' }],
]) {
  test(name + ' response is not cached', async t => {
    const { calls, request } = setup(t, { originHeaders: headers });
    const res = await request(asset);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(calls.put.length, 0);
  });
}

test('cache read failure falls back to origin', async t => {
  const { calls, request } = setup(t, { cacheReadFails: true });
  const res = await request(asset);
  assert.equal(res.status, 200);
  assert.equal(calls.fetch.length, 1);
});

test('cache write failure does not fail origin response', async t => {
  const { request } = setup(t, { cacheWriteFails: true });
  const res = await request(asset);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'origin response');
});

test('API response remains no-store and never enters shared cache', async t => {
  const { calls, request } = setup(t);
  const res = await request('/api/operations/live', { headers: { 'CF-Connecting-IP': '192.0.2.1' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(calls.match.length, 0);
  assert.equal(calls.put.length, 0);
  assert.equal(calls.fetch[0].headers.get('X-TradeApp-Origin-Secret'), 'mock-api-secret');
});
