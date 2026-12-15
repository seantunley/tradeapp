import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import origin from "./origin.mjs";
import { config } from "./publish.mjs";
const video = "/media/tradeapp-intro.12345678.mp4";
function run(path, init) {
  return origin.fetch(new Request("https://test.invalid" + path, init), {
    ASSETS: { fetch: async request => {
      assert.equal(request.headers.has("Cookie"),false);
      assert.equal(request.headers.has("Authorization"),false);
      assert.equal(new URL(request.url).search, "");
      const isVideo = new URL(request.url).pathname === video;
      assert.ok(isVideo || new URL(request.url).pathname === "/index.html");
      return new Response(request.method === "HEAD" ? null : isVideo ? "0123456789" : "shell",
        {headers: {"X-Robots-Tag": "noindex", "Content-Type": isVideo ? "video/mp4" : "text/html"}});
    } }
  });
}
test("application navigation returns the shell and public pages keep the indexing exception", async ()=>{
  const r = await run("/cars/17?example=x", {headers: {Cookie:"example=x",Authorization:"unused"}});
  assert.equal(await r.text(),"shell");
  assert.match(r.headers.get("Cache-Control"), /no-cache/);
  assert.equal(r.headers.get("X-Robots-Tag"),"noindex");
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
  const rules = config(v,{[video]:{}});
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
