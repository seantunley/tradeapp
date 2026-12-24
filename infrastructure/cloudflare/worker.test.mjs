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
const publicHeaders = {
  'Content-Type': 'application/javascript',
  'Cache-Control': 'public, max-age=31536000, immutable',
};

// The gateway keeps nothing in Cloudflare's shared cache (#1265): a cache is mocked only to prove it is never used.
function setup(t, { originHeaders = publicHeaders, cached = false, originStatus = 200 } = {}) {
  const previousFetch = globalThis.fetch;
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const calls = { fetch: [], match: [], put: [] };
  globalThis.fetch = async (req) => {
    calls.fetch.push(req);
    return new Response([204, 304].includes(originStatus) ? null : 'origin response', { status: originStatus, headers: originHeaders });
  };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
    async match(key) {
      calls.match.push(key);
      return cached ? new Response('cached response', { headers: publicHeaders }) : undefined;
    },
    async put(key, response) {
      calls.put.push({ key, response });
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
    API_RATE_LIMITER: allow, AUTH_RATE_LIMITER: allow, SENSITIVE_RATE_LIMITER: allow,
    WEB_DEV: { fetch: async () => new Response('static') },
  };
  const request = (path, init) => worker.fetch(new Request(base + path, init), env);
  return { calls, request, env };
}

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

test('gateway timings separate admission and upstream headers without identifiers or a second request', async t => {
  const { request, calls } = setup(t, { originHeaders: { 'Server-Timing': 'app;dur=71' } });
  const response = await request('/api/submissions/private-reference?filter=private', {
    headers: { 'CF-Connecting-IP': '192.0.2.1' }
  });
  assert.match(response.headers.get('Server-Timing'), /^app;dur=71, ta_admit;dur=\d+, ta_upstream;dur=\d+$/);
  assert.equal(calls.fetch.length, 1);
  assert.equal(await response.text(), 'origin response');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('sign-in, public, unknown and unsuccessful reads never expose timing from either hop', async t => {
  const headers = { 'CF-Connecting-IP': '192.0.2.1', Authorization: 'Bearer arbitrary' };
  const originHeaders = { 'Server-Timing': 'app;dur=72' };
  const { request } = setup(t, { originHeaders });
  for (const [path, method] of [['/api/auth/login', 'POST'], ['/api/auth/me', 'GET'],
    ['/api/share/example', 'GET'], ['/api/public/cars', 'GET'], ['/api/future-route', 'GET'],
    ['/api/cover/submissions', 'POST']]) {
    assert.equal((await request(path, { headers, method })).headers.get('Server-Timing'), null);
  }
});

test('an unsuccessful dealer read exposes no server timing', async t => {
  const { request } = setup(t, { originHeaders: { 'Server-Timing': 'app;dur=72' }, originStatus: 401 });
  const denied = await request('/api/cover/mine', { headers: { 'CF-Connecting-IP': '192.0.2.1' } });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('Server-Timing'), null);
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

test('retired Vercel bypass headers and query keys never reach the API (#1265)', async t => {
  const { calls, request } = setup(t);
  const res = await request('/api/auth/me?x-vercel-protection-bypass=old&x-vercel-set-bypass-cookie=true&keep=1', {
    headers: { 'CF-Connecting-IP': '192.0.2.1', 'x-vercel-protection-bypass': 'old', 'x-vercel-set-bypass-cookie': 'true' } });
  assert.equal(res.status, 200);
  assert.equal(new URL(calls.fetch[0].url).search, '?keep=1');
  assert.equal(calls.fetch[0].headers.has('x-vercel-protection-bypass'), false);
  assert.equal(calls.fetch[0].headers.has('x-vercel-set-bypass-cookie'), false);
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
  delete env.WEB_DEV; // no web origin bound: the web app is refused, never sent anywhere else (#1265)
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

test('coarse keys use the edge address, IPv6 by its network, and the API still gets the full address', async t => {
  const { env, request, calls } = setup(t);
  const keys = [];
  env.API_RATE_LIMITER = { limit: async ({ key }) => { keys.push(key); return { success: true }; } };
  const addresses = ['192.0.2.1', '192.0.2.1', '2001:db8:1:2::1', '2001:DB8:1:2:ffff:1:2:3', '2001:db8:1:3::1', '2001:db8::1',
    '::ffff:192.0.2.1'];
  for (const [i, address] of addresses.entries()) {
    await request('/api/stock', { headers: {
      'CF-Connecting-IP': address, 'X-Forwarded-For': '192.0.2.50', 'X-Dealership-Id': String(i),
      'X-TradeApp-Client-IP': '192.0.2.40', Authorization: 'Bearer fake-' + i,
    } });
  }
  assert.deepEqual(keys, ['192.0.2.1', '192.0.2.1', '2001:db8:1:2::', '2001:db8:1:2::', '2001:db8:1:3::', '2001:db8:0:0::',
    '192.0.2.1']);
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

test('plain http is never served: pages go to https, API calls are refused before the origin (#1503)', async t => {
  const { calls, env } = setup(t);
  const ask = (url, init = {}) => worker.fetch(new Request(url, {
    ...init, headers: { 'CF-Connecting-IP': '203.0.113.7', ...(init.headers || {}) } }), env);
  const page = await ask('http://tradeapp.example/give?tab=waiting');
  assert.equal(page.status, 308);
  assert.equal(page.headers.get('Location'), 'https://tradeapp.example/give?tab=waiting');
  assert.equal(page.headers.get('Cache-Control'), 'no-store');
  for (const [path, method] of [['/api/auth/me', 'GET'], ['/API/auth/login', 'POST'], ['/api', 'GET'], ['/', 'POST']]) {
    const r = await ask('http://tradeapp.example' + path, { method, headers: { Authorization: 'Bearer x' } });
    assert.equal(r.status, 403, method + ' ' + path);
    assert.equal(r.headers.get('Location'), null);
  }
  assert.equal(calls.fetch.length, 0);
});

test('TLS older than 1.2 is refused, newer and unknown versions are served (#1503)', async t => {
  const { calls, env } = setup(t);
  const over = tlsVersion => {
    const request = new Request(base + '/api/auth/me', { headers: { 'CF-Connecting-IP': '203.0.113.7' } });
    if (tlsVersion) Object.defineProperty(request, 'cf', { value: { tlsVersion } });
    return worker.fetch(request, env);
  };
  for (const old of ['TLSv1', 'TLSv1.1']) assert.equal((await over(old)).status, 403, old);
  assert.equal(calls.fetch.length, 0);
  for (const ok of ['TLSv1.2', 'TLSv1.3', undefined]) assert.equal((await over(ok)).status, 200, String(ok));
});
