/** Exercise the exact AWS deployment files without AWS credentials. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
const dist = "website/dist";
const files = readdirSync(dist, {recursive:true}).map(f=>f.replaceAll("\\","/"));
const app = "https://tradeapp-test.infrastructure-040.workers.dev";
const read = file => readFileSync(join(dist,file),"utf8");
for (const page of files.filter(f=>/\.(html|xml|txt)$/.test(f))) {
  const body = read(page);
  assert.doesNotMatch(body,/href="\/(terms|cookies|access-to-information)\/|\.railway\.app|\/register["<]|to be confirmed|class="draft"/,page);
  if (!page.endsWith(".html") || page==="ava/check.html") continue;
  assert.match(body,/name="robots" content="noindex, nofollow"/,page);
  for(const [name, path] of [["Sign in","login"],["Request access","onboarding"]]) {
    const buttons=[...body.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>(Sign in|Request access)/g)].filter(m=>m[2]===name);
    assert.ok(buttons.length,page);
    for (const match of buttons) assert.equal(match[1],app+"/"+path);
  }
  for(const [,asset] of body.matchAll(/["(](\/assets\/[\w.-]+)/g)) assert.ok(files.includes(asset.slice(1)),asset);
}
assert.doesNotMatch(read("index.html"),/data-live-ava|data-service=|railway\.app/);
assert.match(read("index.html"),/Hear a sample/);
for(const name of ["terms","cookies","access-to-information"]) {
  assert(!files.includes(name+"/index.html"));
  assert(!read("sitemap.xml").includes(".za/"+name+"/"));
  assert(!read("llms.txt").includes(".za/"+name+"/"));
}
const {Resources} = JSON.parse(readFileSync(new URL("./staging.json",import.meta.url)));
const handler = runInNewContext(Resources.Router.Properties.FunctionCode+"; handler");
function run(uri,method="GET",host="tradeapp.co.za") {
  return handler({request:{uri,method,querystring:{},headers:{host:{value:host}}}});
}
assert.equal(run("/").uri,"/index.html");
assert.equal(run("/features/").uri,"/features/index.html");
assert.equal(run("/login").headers.location.value,app+"/login");
for(const path of ["/register","/onboarding/"])assert.equal(run(path).headers.location.value,app+"/onboarding");
for(const path of ["/terms/","/access-to-information/","/cookies/","/api/session"]) assert.equal(run(path).statusCode,404);
assert.equal(run("/login","POST").statusCode,302);
assert.equal(run("/","GET","www.tradeapp.co.za").headers.location.value,"https://tradeapp.co.za/");
assert.equal(run("/ava/available").statusCode,503);
assert.equal(Resources.ShieldRules.Properties.Rules.find(r=>r.Name==="BrowserCheck").Action.Challenge!=null,true);
assert.ok(Object.values(Resources.Site.Properties.PublicAccessBlockConfiguration).every(Boolean));
console.log("AWS interim files, routes, blocked draft links, deployment headers and browser challenge configuration checked.");
