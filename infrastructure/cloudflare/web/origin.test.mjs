import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createOrigin } from "./origin.mjs";
import { config, workerModule, previousChunks, startUpload, releaseTag, chunkIndex } from "./publish.mjs";

test("the release tag changes with the web sign-in setting alone and repeats for the same inputs (#71)", () => {
  const trees = "a\nb\nc\n";
  const base = { PUBLIC_KEY: "k", PUBLIC_API: "https://api.example", ECONOMY: "" };
  const bearer = releaseTag(trees, { ...base, SESSION_COOKIE: "" });
  const cookie = releaseTag(trees, { ...base, SESSION_COOKIE: "true" });
  assert.notEqual(cookie, bearer); // toggling it with identical source trees publishes
  assert.equal(releaseTag(trees, { ...base, SESSION_COOKIE: "true" }), cookie); // the same setting again skips
  assert.equal(releaseTag(trees, { ...base }), bearer); // unset is the bearer build, as the app reads it
  assert.match(cookie, /^web-[a-f0-9]{32}$/);
});
const video = "/media/tradeapp-intro.12345678.mp4";
const contract = JSON.parse(await readFile(new URL("./policy.json",import.meta.url),"utf8"));
const {policy,assets} = config(contract,{[video]:{size:10}});
const origin = createOrigin(policy);
test("a release keeps earlier releases' lazy chunks for 14 days, never the previous shell or private paths (#1284)", async ()=>{
  const item = {hash:"a".repeat(32),size:100};
  const old = "/_expo/static/js/web/Market-" + "1".repeat(32) + ".js";
  const next = "/_expo/static/js/web/Home-" + "2".repeat(32) + ".js";
  const later = "/_expo/static/js/web/Cover-" + "3".repeat(32) + ".js";
  const day = 24 * 3600 * 1000, t0 = 1_800_000_000_000;
  // An index from before #1284 has no times: its chunks count from now.
  const source = await workerModule("/* source */",policy,{
    [old]:item, "/index.html":item, "/api/data":item, "/_expo/static/js/web/app.js":item,
    [next]:{hash:"bad",size:100}
  }).text();
  const prior = previousChunks("--part\r\n"+source+"\r\n--part--", t0);
  assert.deepEqual({...prior},{[old]:{...item,since:t0}});
  // Release 2: its own chunk plus the kept one; the upload manifest carries no times.
  const current = {[next]:{...item,hash:"b".repeat(32)}};
  const session = await startUpload(current,prior,async manifest=>({manifest,buckets:[]}));
  assert.deepEqual(session.manifest,{...current,[old]:item});
  const index2 = await workerModule("",policy,chunkIndex(current,session.kept,t0 + day)).text();
  // Release 3, a day later: both earlier generations are still served (one generation back was the bug).
  const third = {[later]:{...item,hash:"d".repeat(32)}};
  const prior3 = previousChunks(index2, t0 + 2 * day);
  assert.deepEqual(Object.keys(prior3).sort(),[old,next].sort());
  const s3 = await startUpload(third,prior3,async manifest=>({manifest,buckets:[]}));
  assert.deepEqual(Object.keys(s3.manifest).sort(),[old,next,later].sort());
  const index3 = await workerModule("",policy,chunkIndex(third,s3.kept,t0 + 2 * day)).text();
  // 14 days after a chunk was last built, it ages out; the newer ones stay.
  assert.deepEqual(Object.keys(previousChunks(index3, t0 + 14 * day + 1)).sort(),[next,later].sort());
  assert.deepEqual(previousChunks("no previous index"),{});
  const changed = {[old]:{...item,hash:"c".repeat(32)}};
  const same = await startUpload(changed,prior,async manifest=>manifest);
  assert.deepEqual({...same,kept:undefined},{...changed,kept:undefined});
});

test("evicted prior chunks are removed before upload while retained chunks remain",async ()=>{
  const a={hash:"a".repeat(32),size:100}, b={hash:"b".repeat(32),size:200};
  const calls=[];
  const current={current:{hash:"c".repeat(32),size:300}};
  const result=await startUpload(current,{old:a,keep:b},async manifest=>{
    calls.push(Object.keys(manifest));
    return {buckets:[[current.current.hash,...(manifest.old?[a.hash]:[])]]};
  });
  assert.deepEqual(calls,[["old","keep","current"],["keep","current"]]);
  assert.deepEqual(result.buckets,[[current.current.hash]]);
});
const js="/_expo/static/js/web/entry-1234.js";
const fileTypes = { [js]:"text/javascript", "/manifest.webmanifest":"application/manifest+json",
  "/sw.js":"text/javascript", "/zxing_reader.wasm":"application/wasm" };
function run(path, init) {
  return origin.fetch(new Request("https://test.invalid" + path, init), {
    ASSETS: { fetch: async request => {
      assert.equal(request.headers.has("Cookie"),false);
      assert.equal(request.headers.has("Authorization"),false);
      assert.equal(new URL(request.url).search, "");
      const isVideo = new URL(request.url).pathname === video;
      const key = new URL(request.url).pathname;
      if (fileTypes[key]) return new Response("file",{headers:{"Content-Type":fileTypes[key]}});
      if (!isVideo && key !== "/index.html") return new Response(null,{status:404});
      return new Response(request.method === "HEAD" ? null : isVideo ? "0123456789" : "shell",
        {headers: {"Content-Type": isVideo ? "video/mp4" : "text/html"}});
    } }
  });
}
test("application navigation returns the shell and public pages keep the indexing exception", async ()=>{
  const r = await run("/cars/17?example=x", {headers: {Cookie:"example=x",Authorization:"unused"}});
  assert.equal(await r.text(),"shell");
  assert.match(r.headers.get("Cache-Control"), /no-cache/);
  assert.match(r.headers.get("X-Robots-Tag"),/noindex/);
  for (const p of ["/why","/privacy","/support"]) assert.equal((await run(p)).headers.has("X-Robots-Tag"),false);
  assert.equal((await run("/",{method:"HEAD"})).body,null);
});
test("the help desk's address gets its own page, revalidated like the other one (#1554)", async ()=>{
  const seen = [];
  const open = path => origin.fetch(new Request("https://test.invalid" + path), { ASSETS: { fetch: async request => {
    seen.push(new URL(request.url).pathname);
    return new Response("page", { headers: { "Content-Type":"text/html" } });
  } } });
  for (const path of ["/helpdesk?source=pwa", "/helpdesk/", "/helpdesk.html", "/helpdesks", "/helpdesk/other"]) {
    const response = await open(path);
    assert.match(response.headers.get("Cache-Control"), /no-cache/);
    assert.match(response.headers.get("X-Robots-Tag"), /noindex/);
  }
  assert.deepEqual(seen, ["/helpdesk.html","/helpdesk.html","/helpdesk.html","/index.html","/index.html"]);
  assert.ok(assets.run_worker_first.includes("/helpdesk.html"));
  assert.match(assets._headers, /\/helpdesk\.webmanifest\n {2}Cache-Control: public, max-age=3600/);
});
test("revalidate only with public validators and keep the policy on a bodyless 304", async ()=>{
  for (const path of ["/why", "/cars/17", video]) {
    const validators = { "If-None-Match": '"v1"', "If-Modified-Since": "Tue, 15 Dec 2026 09:00:00 GMT" };
    const req = new Request("https://test.invalid"+path+"?ignored=1", {
      headers: { ...validators, Cookie:"ignore", Authorization:"unused", Range:"bytes=0-1" }
    });
    const result = await origin.fetch(req, {ASSETS:{fetch:async request=>{
      assert.equal(new URL(request.url).search, "");
      assert.equal(new URL(request.url).pathname, path === video ? video : "/index.html");
      assert.deepEqual([...request.headers], [...new Headers(validators)]);
      return new Response(null, { status:304, headers:{ ETag:'"v1"' } });
    }}});
    assert.equal(result.status,304);
    assert.equal(result.body,null);
    assert.equal(result.headers.get("ETag"),'"v1"');
    assert.equal(result.headers.get("X-Frame-Options"),"DENY");
    assert.equal(result.headers.has("X-Robots-Tag"),path !== "/why");
    assert.equal(result.headers.get("Cache-Control"),path === video ? policy.immutable : "no-cache, must-revalidate");
  }
  const unexpected = await origin.fetch(new Request("https://test.invalid/"), {
    ASSETS:{fetch:()=>new Response(null,{status:304})}
  });
  assert.equal(unexpected.status,502);
});
test("no shell for missing assets or API requests",async ()=>{
  for (const p of ["/api", "/api/ping", "/missing.js", "/assets/none","/_expo/missing"]) assert.equal((await run(p)).status,404);
  assert.equal((await run("/",{method:"POST"})).status,405);
});
test("Safari can seek in the versioned intro video", async ()=>{
  for (const [range,expected,part] of [["0-1","01","0-1"],["-3","789","7-9"],["8-","89","8-9"],["8-99","89","8-9"]]) {
    const r = await run(video,{headers:{Range:"bytes="+range}});
    assert.equal(r.status,206);
    assert.equal(r.headers.get("Content-Range"),"bytes "+part+"/10");
    assert.equal(r.headers.get("Content-Length"),String(expected.length));
    assert.equal(await r.text(),expected);
  }
  assert.equal((await run(video,{headers:{Range:"bytes=20-"}})).status,416);
  assert.equal((await run(video,{method:"HEAD"})).headers.get("Accept-Ranges"),"bytes");
});
test("asset delivery preserves the web header contract", async ()=>{
  const rules = assets;
  for (const [key,value] of Object.entries(contract.routes[0].headers)) {
    if (key === "Content-Security-Policy") {
      assert.ok(rules._headers.replace(" https://tradeapp-test.infrastructure-040.workers.dev","").includes(value));
    } else assert.ok(rules._headers.includes(key+": "+value));
  }
  for (const route of contract.routes.slice(1,6)) {
    for (const [key,value] of Object.entries(route.headers)) {
      if (key !== "Content-Type") assert.ok(rules._headers.includes(key+": "+value));
    }
  }
  assert.ok(rules._headers.includes(video));
  assert.ok(!rules._headers.includes("/media/*"));
});

test("only exact fingerprinted asset paths get long-lived caching, within the rule budget", async ()=>{
  const fonts = Object.fromEntries(Array.from({length:110}, (_,i) =>
    ["/assets/Font." + i.toString(16).padStart(32,"0") + ".ttf", {size:i+1}]));
  const {policy:built,assets:rules} = config(contract, {
    ...fonts, [video]:{size:10}, "/assets/logo.png":{size:1000}, "/assets/logo.deadbeef.png":{size:1000}
  });
  assert.equal(rules._headers.split("\n\n").length,100);
  assert.equal(built.cache[video],policy.immutable);
  assert.equal(built.cache["/assets/logo.png"],undefined);
  assert.equal(built.cache["/assets/logo.deadbeef.png"],undefined);
  assert.equal(built.cache[Object.keys(fonts)[0]],undefined);
  const path = Object.keys(fonts).at(-1);
  assert.equal(built.cache[path],policy.immutable);
  const res = await createOrigin(built).fetch(new Request("https://test.invalid"+path),{
    ASSETS:{fetch:()=>new Response("font")}
  });
  assert.equal(res.headers.get("Cache-Control"),policy.immutable);
});
test("script-generated responses set the policy even without any asset headers",async ()=>{
  for (const path of ["/","/index.html","/cars/17","/missing.js","/api/data",video]) {
    const r=await run(path);
    for (const [key,value] of Object.entries(policy.headers)) assert.equal(r.headers.get(key),value);
    assert.match(r.headers.get("Content-Security-Policy"),/default-src 'self'/);
    assert.equal(r.headers.get("X-Frame-Options"),"DENY");
  }
  const code=await readFile(new URL("./origin.mjs",import.meta.url));
  const generated=await workerModule(code,policy).text();
  const {default:deployed}=await import("data:text/javascript;base64,"+Buffer.from(generated).toString("base64"));
  const r=await deployed.fetch(new Request("https://test.invalid/detail"),{ASSETS:{fetch:()=>new Response("shell")}});
  assert.equal(r.headers.get("Content-Security-Policy"),policy.headers["Content-Security-Policy"]);
});
test("direct Worker invocation through a binding still serves files",async ()=>{
  for (const [key,type] of Object.entries(fileTypes)) {
    const res=await run(key);
    assert.equal(res.status,200);
    assert.equal(await res.text(),"file");
    assert.equal(res.headers.get("Content-Type"),type);
    if (key!=="/zxing_reader.wasm") assert.equal(res.headers.get("Cache-Control"),key===js?policy.immutable:policy.cache[key]);
  }
});
test("a short cross-chunk range stops reading before the end", async ()=>{
  let reads=0, cancelled=false;
  const stream=new ReadableStream({
    pull(c) { reads++; c.enqueue(new TextEncoder().encode("12")); if(reads===5)c.close(); },
    cancel(){ cancelled=true; }
  },{highWaterMark:0});
  const res=await origin.fetch(new Request("https://test.invalid"+video,{headers:{Range:"bytes=1-2"}}),{
    ASSETS:{fetch:()=>new Response(stream)}
  });
  assert.equal(await res.text(),"21");
  assert.equal(reads,2);
  assert.ok(cancelled);
});

test("development inspection allows only first-party microphone and location permission and preserves other restrictions (#1352, #1563)", async () => {
  const value = policy.headers["Permissions-Policy"];
  assert.equal(value, "camera=(self), microphone=(self), geolocation=(self), payment=(), usb=(), interest-cohort=()");
  assert.equal(policy.headers["X-Frame-Options"], "DENY");
  assert.ok(assets._headers.includes("Permissions-Policy: " + value));
  const response = await origin.fetch(new Request("https://test.invalid/submit"), {
    ASSETS: { fetch: async () => new Response("shell", { headers: { "Content-Type": "text/html" } }) },
  });
  assert.equal(response.headers.get("Permissions-Policy"), value);
});

test("the browser is told to use https for this host only, on pages, files and errors (#1459)", async () => {
  // Never includeSubDomains or preload: this host can't speak for the domain's other hosts.
  assert.equal(policy.headers["Strict-Transport-Security"], "max-age=31536000");
  assert.ok(assets._headers.includes("Strict-Transport-Security: max-age=31536000\n"));
  for (const [path, found, status] of [["/login", 200, 200], ["/sw.js", 200, 200], ["/missing.js", 404, 404], ["/api/x", 200, 404]]) {
    const response = await origin.fetch(new Request("https://test.invalid" + path), {
      ASSETS: { fetch: async () => new Response("x", { status: found }) },
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Strict-Transport-Security"), "max-age=31536000");
  }
});

test("only current route scripts are hinted on a successful shell navigation", async () => {
  const route = name => "/_expo/static/js/web/" + name + "-" + "a".repeat(32) + ".js";
  const manifest = { [route("login")]: {size: 2000}, [route("cover")]: {size: 3000},
    [route("profile")]: {size: 200000}, [route("backups")]: {size: 2000},
    [route("backups").replace("aaaa", "bbbb")]: {size: 3000} };
  const hint = async (path, verification=true, status=200) => {
    const service = createOrigin(config(contract, manifest, verification).policy);
    const response = await service.fetch(new Request("https://test.invalid"+path), {
      ASSETS: {fetch: async () => new Response(null, {status})}
    });
    return response.headers.get("Link");
  };
  const script = name => `<${route(name)}>; rel=preload; as=script`;
  assert.equal(await hint("/login?next=/cover"), script("login") +
    ", <https://challenges.cloudflare.com/turnstile/v0/api.js>; rel=preload; as=script");
  assert.equal(await hint("/login", false), script("login"));
  assert.equal(await hint("/cover"), script("cover"));
  for (const path of ["/", "/backups", "/profile", "/cover/id", "/api/login", route("login")]) {
    assert.equal(await hint(path), null);
  }
  assert.equal(await hint("/login", true, 404), null);
});
