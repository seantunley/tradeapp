import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createOrigin } from "./origin.mjs";
import { config, workerModule } from "./publish.mjs";
const video = "/media/tradeapp-intro.12345678.mp4";
const vercel = JSON.parse(await readFile(new URL("../../../mobile/vercel.json",import.meta.url),"utf8"));
const {policy,assets} = config(vercel,{[video]:{size:10}});
const origin = createOrigin(policy);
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
  const v = JSON.parse(await readFile(new URL("../../../mobile/vercel.json",import.meta.url),"utf8"));
  const rules = assets;
  for (const [key,value] of Object.entries(v.routes[0].headers)) {
    if (key === "Content-Security-Policy") {
      assert.ok(rules._headers.replace(" https://tradeapp-test.infrastructure-040.workers.dev","").includes(value));
    } else assert.ok(rules._headers.includes(key+": "+value));
  }
  for (const route of v.routes.slice(1,6)) {
    for (const [key,value] of Object.entries(route.headers)) {
      if (key !== "Content-Type") assert.ok(rules._headers.includes(key+": "+value));
    }
  }
  assert.ok(rules._headers.includes(video));
  assert.ok(!rules._headers.includes("/media/*"));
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
