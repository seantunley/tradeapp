import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';
import './failover.test.mjs';

// The release preflight takes only the three non-secret binding records for the
// candidate. Never dump an uploaded Worker or its bindings into a failure log.
function validateLimiters(records) {
  if (!Array.isArray(records)) throw new Error('Expected candidate rate limit bindings');
  for (const [name, ceiling] of [['API_RATE_LIMITER', 300], ['AUTH_RATE_LIMITER', 10], ['SENSITIVE_RATE_LIMITER', 5]]) {
    const found = records.filter(b => b?.name === name);
    if (found.length !== 1 || found[0].type !== 'ratelimit' ||
        found[0].simple?.period !== 60 || found[0].simple?.limit !== ceiling) {
      throw new Error('Check the candidate rate limiter: ' + name);
    }
  }
}

test('release preflight rejects missing, malformed, duplicate or changed bindings', () => {
  const records = [['API_RATE_LIMITER', 300], ['AUTH_RATE_LIMITER', 10], ['SENSITIVE_RATE_LIMITER', 5]]
    .map(([name, limit]) => ({ name, type: 'ratelimit', simple: { limit, period: 60 } }));
  validateLimiters(records);
  assert.throws(() => validateLimiters(records.slice(1)));
  assert.throws(() => validateLimiters([...records, records[0]]));
  assert.throws(() => validateLimiters([{ ...records[0], type: 'text' }, ...records.slice(1)]));
  assert.throws(() => validateLimiters([{ ...records[0], simple: { limit: 301, period: 60 } }, ...records.slice(1)]));
});

if (process.env.TRADEAPP_LIMITER_PREFLIGHT !== undefined) {
  test('release candidate matches the reviewed rate policy', () => {
    let candidate;
    try { candidate = JSON.parse(process.env.TRADEAPP_LIMITER_PREFLIGHT); }
    catch { throw new Error('Invalid rate limiter preflight input'); }
    validateLimiters(candidate);
  });
}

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
  return { calls, request, env };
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

test('development decisions record only a fixed label and never override the response', async t => {
  const { env, request, calls } = setup(t);
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const points = [];
  env.TRADEAPP_DEV_SIGNALS = { writeDataPoint: point => points.push(point) };
  const options = { method: 'POST', headers: { ...ip, 'X-Test': 'private' } };
  for (const [name, path, reason] of [
    ['API_RATE_LIMITER', '/api/stock', 'api'], ['AUTH_RATE_LIMITER', '/api/auth/login', 'auth'],
    ['SENSITIVE_RATE_LIMITER', '/api/auth/forgot-password', 'sensitive'],
  ]) {
    const saved = env[name];
    env[name] = { limit: async () => ({ success: false }) };
    const result = await request(path + '?test=private', options);
    assert.equal(result.status, 429);
    assert.equal(result.headers.get('Retry-After'), '60');
    assert.deepEqual(points.splice(0), [{ indexes: ['dev-v1'], blobs: [reason] }]);
    env[name] = saved;
  }
  env.API_RATE_LIMITER = { limit: async () => { throw Error('private'); } };
  assert.equal((await request('/api/stock', options)).status, 503);
  assert.equal((await request('/wp-admin/', { headers: ip })).status, 403);
  assert.equal(calls.fetch.length, 0);
  assert.equal((await request('/', { headers: ip })).status, 200);
  assert.deepEqual(points, ['unavailable', 'screened', 'passed'].map(d => ({ indexes: ['dev-v1'], blobs: [d] })));
  env.TRADEAPP_DEV_SIGNALS.writeDataPoint = () => { throw Error('offline'); };
  assert.equal((await request('/api/stock', options)).status, 503);
  env.API_RATE_LIMITER = { limit: async () => ({ success: false }) };
  assert.equal((await request('/api/stock', options)).status, 429);
  assert.equal((await request('/', { headers: ip })).status, 200);
});

test('missing proxy credentials and visitor address each record one distinct 503 before any origin call', async t => {
  const { env, request, calls } = setup(t);
  const points = [];
  env.TRADEAPP_DEV_SIGNALS = { writeDataPoint: point => points.push(point) };
  assert.equal((await request('/api/stock?test=private')).status, 503);
  delete env.TRADEAPP_ORIGIN_SECRET;
  delete env.VERCEL_PROTECTION_BYPASS;
  assert.equal((await request('/api/stock', { headers: ip })).status, 503);
  assert.equal((await request('/')).status, 503);
  assert.deepEqual(points, ['ip_missing', 'proxy_missing', 'proxy_missing']
    .map(label => ({ indexes: ['dev-v1'], blobs: [label] })));
  env.TRADEAPP_DEV_SIGNALS.writeDataPoint = () => { throw Error('offline'); };
  assert.equal((await request('/')).status, 503);
  assert.equal(calls.fetch.length, 0);
});

test('a partial limiter configuration blocks any API work before using another allowance', async t => {
  const { env, request, calls } = setup(t);
  const messages = [];
  t.mock.method(console, 'error', line => messages.push(JSON.parse(line)));
  let charged = 0;
  const configured = { limit: async () => { charged++; return { success: true }; } };
  for (const name of ['API_RATE_LIMITER', 'AUTH_RATE_LIMITER', 'SENSITIVE_RATE_LIMITER']) {
    for (const broken of [undefined, {}, { limit: true }]) {
      env[name] = broken;
      const res = await request('/api/stock', { headers: ip });
      assert.equal(res.status, 503);
      assert.equal(res.headers.get('Retry-After'), '60');
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
      assert.equal(messages.at(-1).event, 'rate_limiter_misconfigured');
    }
    env[name] = configured;
  }
  assert.equal(charged, 0);
  assert.equal(calls.fetch.length, 0);
});

test('only canonical health reads skip the limiters', async t => {
  const { env, request, calls } = setup(t);
  t.mock.method(console, 'error', () => {});
  delete env.API_RATE_LIMITER;
  for (const path of ['/api/operations/live', '/api/operations/ready']) {
    for (const method of ['GET', 'HEAD']) assert.equal((await request(path, { method, headers: ip })).status, 200);
    assert.equal((await request(path, { method: 'POST', headers: ip })).status, 503);
    assert.equal((await request(path + '/', { headers: ip })).status, 503);
  }
  assert.equal(calls.fetch.length, 4);
});

for (const [name, method, path] of [
  ['AUTH_RATE_LIMITER', 'POST', '/api/auth/login/'],
  ['SENSITIVE_RATE_LIMITER', 'POST', '/api/auth/reset-password'],
  ['API_RATE_LIMITER', 'DELETE', '/api/admin/users/example'],
  ['API_RATE_LIMITER', 'PATCH', '/api/submissions/example'],
  ['API_RATE_LIMITER', 'GET', '/api/stock'],
]) {
  test(method + ' ' + path + ' needs an explicit grant from its limiter', async t => {
    const { env, request, calls } = setup(t);
    const messages = [];
    t.mock.method(console, 'error', line => messages.push(JSON.parse(line)));
    t.mock.method(console, 'warn', line => messages.push(JSON.parse(line)));
    for (const [answer, event, status] of [
      [new Error('private-message'), 'rate_limiter_unavailable', 503],
      [null, 'rate_limiter_invalid_response', 503],
      [{ success: 'false' }, 'rate_limiter_invalid_response', 503],
      [{ success: 1 }, 'rate_limiter_invalid_response', 503],
      [{ success: false }, 'rate_limit_exceeded', 429],
    ]) {
      env[name] = { limit: async () => { if (answer instanceof Error) throw answer; return answer; } };
      const res = await request(path + '?private-query', { method, headers: ip });
      assert.equal(res.status, status);
      assert.equal(res.headers.get('Retry-After'), '60');
      assert.equal(messages.at(-1).event, event);
      assert.doesNotMatch(await res.text() + JSON.stringify(messages), /private-|192\.0\.2\.|\/api\//);
    }
    assert.equal(calls.fetch.length + calls.put.length + calls.match.length, 0);
  });
}

test('coarse keys use the edge address across shared office sessions and distinct IPv6 clients', async t => {
  const { env, request, calls } = setup(t);
  const keys = [];
  env.API_RATE_LIMITER = { limit: async ({ key }) => { keys.push(key); return { success: true }; } };
  const addresses = ['192.0.2.1', '192.0.2.1', '2001:db8::1', '2001:db8::2'];
  for (const [i, address] of addresses.entries()) {
    await request('/api/stock', { headers: {
      'CF-Connecting-IP': address, 'X-Forwarded-For': '192.0.2.50', 'X-Dealership-Id': String(i),
      'X-TradeApp-Client-IP': '192.0.2.40', Authorization: 'Bearer fake-' + i,
    } });
  }
  assert.deepEqual(keys, addresses);
  assert.deepEqual(calls.fetch.map(req => req.headers.get('X-TradeApp-Client-IP')), addresses);
});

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
for (const status of [200, 304]) {
  test('private photo revalidation keeps the API Origin variance on ' + status, async t => {
    const vary = 'Origin, Accept-Encoding';
    const { calls, request } = setup(t, { originHeaders: { ...photoHeaders, Vary: vary }, originStatus: status });
    const res = await request(photo, { headers: { ...ip, Origin: base, 'If-None-Match': photoHeaders.ETag } });
    assert.equal(res.status, status);
    assert.equal(res.headers.get('Vary'), vary);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-cache');
    assert.equal(res.headers.get('CDN-Cache-Control'), 'no-store');
    assert.equal(res.headers.get('Cloudflare-CDN-Cache-Control'), 'no-store');
    assert.equal(calls.fetch.length, 1);
    assert.equal(calls.match.length + calls.put.length, 0);
  });
}
for (const [name, path, headers, status] of [
  ['mixed sensitive variance', photo, { ...photoHeaders, Vary: 'Origin, Cookie' }, 304],
  ['wildcard variance', photo, { ...photoHeaders, Vary: '*' }, 200],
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

test('bound web service revalidates the shell without seeing session data', async t => {
  const { createOrigin } = await import('./web/origin.mjs');
  const { env, request, calls } = setup(t);
  const web = createOrigin({ headers: {}, cache: {}, video: {} });
  const ASSETS = { fetch: async req => {
    assert.equal(new URL(req.url).pathname, '/index.html');
    assert.equal(new URL(req.url).search, '');
    assert.deepEqual([...req.headers], [['if-none-match', '"shell"']]);
    return new Response(null, { status: 304, headers: { ETag: '"shell"' } });
  } };
  env.WEB_DEV = { fetch: req => web.fetch(req, { ASSETS }) };
  const res = await request('/cars/17?ignored=1', { headers: {
    Cookie: 'unused=1', Authorization: 'unused', 'If-None-Match': '"shell"' } });
  assert.equal(res.status, 304);
  assert.equal(res.body, null);
  assert.equal(res.headers.get('Cache-Control'), 'no-cache, must-revalidate');
  assert.equal(calls.match.length + calls.put.length + calls.fetch.length, 0);
});

test('bound web origin receives public asset metadata only and never handles the API', async t => {
  const { calls, request, env } = setup(t);
  let count = 0;
  let forwarded;
  env.WEB_DEV = { fetch: async req => {
    count++;
    forwarded = req;
    return new Response('static');
  } };
  delete env.VERCEL_PROTECTION_BYPASS;
  const res = await request('/media/intro.12345678.mp4?q=unused', { headers: {
    Cookie: 'unrelated=example', Authorization: 'test', 'X-Session-Reference': 'test', Range: 'bytes=1-2' } });
  assert.equal(await res.text(), 'static');
  assert.equal(new URL(forwarded.url).search, '');
  assert.equal(forwarded.headers.get('Range'), 'bytes=1-2');
  for (const key of ['Cookie','Authorization','X-Session-Reference','X-TradeApp-Origin-Secret']) {
    assert.equal(forwarded.headers.has(key), false);
  }
  assert.equal(calls.fetch.length, 0);
  await request('/api/operations/live', { headers: { 'CF-Connecting-IP': '192.0.2.1' } });
  assert.equal(count, 1);
  assert.equal(calls.fetch.length, 1);
  env.WEB_DEV.fetch = async () => { throw new Error('down'); };
  assert.equal((await request('/')).status, 502);
  assert.equal(calls.fetch.length, 1);
});

// Screening happens before the service call. A failed origin is still a passed screen.
test('WEB_DEV counts one decision per allowed request even when the origin fails', async t => {
  const { env, request, calls } = setup(t);
  const points = [];
  env.TRADEAPP_DEV_SIGNALS = { writeDataPoint: point => points.push(point) };
  env.WEB_DEV = { fetch: async () => new Response('static') };
  delete env.VERCEL_PROTECTION_BYPASS;
  assert.equal((await request('/why?source=fixture')).status, 200);
  const passed = { indexes: ['dev-v1'], blobs: ['passed'] };
  assert.deepEqual(points, [passed]);

  env.WEB_DEV.fetch = async () => { throw new Error('offline'); };
  assert.equal((await request('/')).status, 502);
  assert.deepEqual(points, [passed, passed]);
  assert.equal(calls.fetch.length, 0);
});

test('a failed development counter does not interrupt WEB_DEV or change API routing', async t => {
  const { env, request, calls } = setup(t);
  let attempts = 0;
  env.TRADEAPP_DEV_SIGNALS = { writeDataPoint() { attempts++; throw new Error('unavailable'); } };
  env.WEB_DEV = { fetch: async () => new Response('static') };
  assert.equal(await (await request('/')).text(), 'static');
  assert.equal(attempts, 1);
  assert.equal(calls.fetch.length, 0);
  assert.equal((await request('/api/operations/live', { headers: ip })).status, 200);
  assert.equal(attempts, 2);
  assert.equal(calls.fetch.length, 1);
});
