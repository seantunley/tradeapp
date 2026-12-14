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
    return new Response([204, 304].includes(originStatus) ? null : 'origin response', { status: originStatus, headers: originHeaders });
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

test('frontend receives neither session cookies nor identity headers, and cache eligibility stays private', async t => {
  const { calls, request } = setup(t, { cached: true });
  const headers = {
    'Authorization': 'Bearer fixture', 'X-Session-Transport': 'cookie', 'X-Session-Reference': 'selected',
    'X-Session-Family': 'family', 'X-Dealership-Id': 'dealer',
    'Cookie': 'theme=dark,muted; __Host-tradeapp_session_first=one; lang=en; __Host-tradeapp_session_second=two',
  };
  await request(asset, { headers });
  await request('/', { headers: { Cookie: '__Host-tradeapp_session=legacy' } });
  assert.equal(calls.match.length, 0);
  assert.equal(calls.put.length, 0);
  const upstream = calls.fetch[0].headers;
  for (const name of Object.keys(headers).filter(k => k !== 'Cookie')) assert.equal(upstream.has(name), false);
  assert.equal(upstream.get('Cookie'), 'theme=dark,muted; lang=en');
  assert.equal(calls.fetch[1].headers.has('Cookie'), false);
});

test('API keeps the selected credential and separate rotation cookies on a startup request', async t => {
  const originHeaders = new Headers();
  originHeaders.append('Set-Cookie', '__Host-tradeapp_session_next=new; Secure; HttpOnly; Path=/');
  originHeaders.append('Set-Cookie', '__Host-tradeapp_session_old=; Max-Age=0; Secure; HttpOnly; Path=/');
  const { calls, request } = setup(t, { originHeaders });
  const headers = {
    'CF-Connecting-IP': '192.0.2.1', 'X-Session-Transport': 'cookie', 'X-Session-Reference': 'selected',
    'X-Session-Family': 'family', 'X-Dealership-Id': 'dealer', Cookie: '__Host-tradeapp_session_selected=fixture',
  };
  const res = await request('/api/auth/me?startup=1', { headers });
  assert.equal(res.status, 200);
  assert.equal(new URL(calls.fetch[0].url).search, '?startup=1');
  for (const [key, value] of Object.entries(headers)) assert.equal(calls.fetch[0].headers.get(key), value);
  assert.deepEqual(res.headers.getSetCookie(), originHeaders.getSetCookie());
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(calls.put.length, 0);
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

const digest = '6ebff8860c420d810f31fe4361bd2907';
const photo = '/api/submissions/car-1/photos/' + digest;
const photoHeaders = { 'Cache-Control': 'private, no-cache', ETag: '"' + digest + '"', 'Content-Type': 'image/jpeg' };
const ip = { 'CF-Connecting-IP': '192.0.2.1' };

for (const [path, status] of [[photo, 200], [photo, 304], ['/api/submissions/car-1/people/user-1/photos/' + digest, 200]]) {
  test('private photo policy preserved for ' + status + ' ' + path, async t => {
    const { calls, request } = setup(t, { originHeaders: photoHeaders, originStatus: status, cached: true });
    const res = await request(path + '?access_token=fake', { headers: { ...ip, 'If-None-Match': photoHeaders.ETag } });
    assert.equal(res.status, status);
    assert.equal(res.headers.get('cache-control'), 'private, no-cache');
    assert.equal(res.headers.get('cdn-cache-control'), 'no-store');
    assert.equal(res.headers.get('cloudflare-cdn-cache-control'), 'no-store');
    assert.equal(calls.fetch.length, 1);
    assert.equal(calls.fetch[0].headers.get('If-None-Match'), photoHeaders.ETag);
    assert.equal(calls.match.length + calls.put.length, 0);
  });
}
for (const [name, path, headers, status] of [
  ['license disc no-store', photo, { ...photoHeaders, 'Cache-Control': 'private, no-store, max-age=0' }, 200],
  ['wrong ETag', photo, { ...photoHeaders, ETag: '"wrong"' }, 200],
  ['weak ETag on revalidation', photo, { ...photoHeaders, ETag: 'W/' + photoHeaders.ETag }, 304],
  ['wrong ETag on revalidation', photo, { ...photoHeaders, ETag: '"wrong"' }, 304],
  ['response varies by cookie', photo, { ...photoHeaders, Vary: 'Cookie' }, 304],
  ['wrong MIME', photo, { ...photoHeaders, 'Content-Type': 'application/pdf' }, 200],
  ['public', photo, { ...photoHeaders, 'Cache-Control': 'public, max-age=100' }, 200],
  ['cookie', photo, { ...photoHeaders, 'Set-Cookie': 'session=fake' }, 200],
  ['forbidden', photo, photoHeaders, 403],
  ['non-photo', '/api/submissions/car-1', photoHeaders, 200],
]) {
  test(name + ' remains no-store', async t => {
    const { calls, request } = setup(t, { originHeaders: headers, originStatus: status });
    const res = await request(path, { headers: ip });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(calls.match.length + calls.put.length, 0);
  });
}

// #872: Lago's signed invoice webhook reaches the API server byte for byte (the HMAC covers the exact body), with its
// signature headers, and neither the request nor the answer is ever cached.
test('billing webhook POST passes through unchanged and uncached', async t => {
  const { calls, request } = setup(t, { originHeaders: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=600' } });
  const body = '{"webhook_type":"invoice.created","invoice":{"lago_id":"inv-1","total_amount_cents":11500}}';
  const res = await request('/api/billing/lago/webhook', {
    method: 'POST', body,
    headers: { ...ip, 'Content-Type': 'application/json', 'X-Lago-Signature': 'c2lnbmF0dXJl',
      'X-Lago-Signature-Algorithm': 'hmac', 'X-Lago-Unique-Key': 'delivery-1' },
  });
  assert.equal(res.status, 200);
  assert.equal(calls.fetch.length, 1);
  const sent = calls.fetch[0];
  assert.equal(sent.method, 'POST');
  assert.equal(new URL(sent.url).pathname, '/api/billing/lago/webhook');
  assert.equal(await sent.text(), body);
  assert.equal(sent.headers.get('X-Lago-Signature'), 'c2lnbmF0dXJl');
  assert.equal(sent.headers.get('X-Lago-Signature-Algorithm'), 'hmac');
  assert.equal(sent.headers.get('X-Lago-Unique-Key'), 'delivery-1');
  assert.equal(sent.headers.get('X-TradeApp-Origin-Secret'), 'mock-api-secret');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('cdn-cache-control'), 'no-store');
  assert.equal(calls.match.length + calls.put.length, 0);
});

const adDigest = 'a'.repeat(40);
const adPath = '/api/ads/images/' + adDigest;
const adHeaders = { ...photoHeaders, ETag: '"' + adDigest + '"', 'Content-Type': 'image/webp' };
for (const [name, path, status, originHeaders, expected] of [
  ['fetch', adPath, 200, adHeaders, 'private, no-cache'],
  ['revalidate', adPath, 304, adHeaders, 'private, no-cache'],
  ['revoked', adPath, 401, adHeaders, 'no-store'],
  ['ended', adPath, 404, adHeaders, 'no-store'],
  ['mismatched hash', adPath, 304, photoHeaders, 'no-store'],
  ['list', '/api/ads/active', 200, adHeaders, 'no-store'],
  ['short hash', '/api/ads/images/' + digest, 200, photoHeaders, 'no-store'],
  ['cookie', adPath, 200, { ...adHeaders, 'Set-Cookie': 'session=fake' }, 'no-store'],
  ['JSON response', adPath, 200, { ...adHeaders, 'Content-Type': 'application/json' }, 'no-store'],
]) {
  test('ad image ' + name + ' checks origin every time', async t => {
    const { calls, request } = setup(t, { originHeaders, originStatus: status, cached: true });
    const res = await request(path + '?access_token=fake', { headers: { ...ip, 'If-None-Match': adHeaders.ETag } });
    assert.equal(res.status, status);
    assert.equal(res.headers.get('cache-control'), expected);
    assert.equal(res.headers.get('cdn-cache-control'), 'no-store');
    assert.equal(res.headers.get('cloudflare-cdn-cache-control'), 'no-store');
    assert.equal(calls.fetch.length, 1);
    assert.equal(calls.fetch[0].headers.get('If-None-Match'), adHeaders.ETag);
    assert.equal(calls.match.length + calls.put.length, 0);
  });
}
