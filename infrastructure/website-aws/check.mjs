/** Exercise the exact AWS deployment files without AWS credentials. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
const dist = "website/dist";
const files = readdirSync(dist, {recursive:true}).map(f=>f.replaceAll("\\","/"));
const app = "https://dev.tradeapp.co.za";
const read = file => readFileSync(join(dist,file),"utf8");
for (const page of files.filter(f=>/\.(html|xml|txt)$/.test(f))) {
  const body = read(page);
  assert.doesNotMatch(body,/href="\/(terms|cookies|access-to-information)\/|\.railway\.app|\.workers\.dev|\/register["<]|to be confirmed|class="draft"/,page);
  if (!page.endsWith(".html") || page==="ava/check.html") continue;
  assert.match(body,/name="robots" content="noindex, nofollow"/,page);
  for(const [name, path] of [["Sign in","login"],["Request access","onboarding"]]) {
    const buttons=[...body.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>(Sign in|Request access)/g)].filter(m=>m[2]===name);
    assert.ok(buttons.length,page);
    for (const match of buttons) assert.equal(match[1],app+"/"+path);
  }
  for(const [,asset] of body.matchAll(/["(](\/assets\/[\w.-]+)/g)) assert.ok(files.includes(asset.slice(1)),asset);
}
if (process.argv.includes("--ava-demo")) {
  assert.match(read("index.html"),/data-service="\/ava"/);
  assert.match(read("privacy/index.html"),/security cookie/);
} else assert.doesNotMatch(read("index.html"),/data-live-ava|data-service=/);
assert.match(read("index.html"),/Hear a sample/);
for(const name of ["terms","cookies","access-to-information"]) {
  assert(!files.includes(name+"/index.html"));
  assert(!read("sitemap.xml").includes(".za/"+name+"/"));
  assert(!read("llms.txt").includes(".za/"+name+"/"));
}
const {Resources} = JSON.parse(readFileSync(new URL("./staging.json",import.meta.url)));
const handler = runInNewContext(Resources.Router.Properties.FunctionCode+"; handler");
function run(uri,method="GET",host="tradeapp.co.za",querystring={}) {
  return handler({viewer:{ip:"192.0.2.33"},request:{uri,method,querystring,headers:{host:{value:host},"x-ava-source":{value:"spoof"}}}});
}
assert.equal(run("/").uri,"/index.html");
assert.equal(run("/features/").uri,"/features/index.html");
for (const path of ["/login","/login/"]) assert.equal(run(path).headers.location.value,app+"/login");
assert.doesNotMatch(Resources.Router.Properties.FunctionCode,/\.workers\.dev/);
for(const path of ["/register","/onboarding/"])assert.equal(run(path).headers.location.value,app+"/onboarding");
assert.equal(run("/api/session").statusCode,404);
for (const path of ["/terms", "/terms/", "/access-to-information/", "/cookies/index.html"]) {
  assert.equal(run(path).uri, "/__withheld__");
}
assert(!files.includes("__withheld__"));
assert(read("404.html").includes("Go to the home page"));
for (const status of [403,404]) {
  const error = Resources.Website.Properties.DistributionConfig.CustomErrorResponses.find(e=>e.ErrorCode===status);
  assert.equal(error.ResponseCode,404);
  assert.equal(error.ResponsePagePath,"/404.html");
}
const pwa = {source:{value:"pwa"}};
assert.equal(run("/","GET","www.tradeapp.co.za",pwa).headers.location.value,"https://tradeapp.co.za/?source=pwa");
assert.equal(run("/","GET","tradeapp.co.za",pwa).headers.location.value,app+"/login");
assert.equal(run("/","GET","www.tradeapp.co.za",{tag:{multiValue:[{value:"a%20b"},{value:"x%26y"}]}}).headers.location.value,
  "https://tradeapp.co.za/?tag=a%20b&tag=x%26y");
assert.equal(run("/login","POST").statusCode,302);
assert.equal(run("/","GET","www.tradeapp.co.za").headers.location.value,"https://tradeapp.co.za/");
assert.equal(run("/ava/available").headers["x-ava-source"].value,"192.0.2.33");
assert.equal(run("/ava/start").statusCode,405);
assert.equal(run("/ava/start","POST").statusCode,403);
const endpoint = Resources.Website.Properties.DistributionConfig.CacheBehaviors.find(b=>b.PathPattern==="/ava/*");
assert.equal(endpoint.TargetOriginId,"SupervisedVoice");
assert.equal(endpoint.CachePolicyId,"4135ea2d-6df8-44a3-9df3-4b5a84be39ad");
assert.equal(Resources.VoiceAccess.Properties.OriginAccessControlConfig.SigningBehavior,"always");
assert.equal(Resources.ShieldRules.Properties.Rules.find(r=>r.Name==="BrowserCheck").Action.Challenge!=null,true);
assert.ok(Object.values(Resources.Site.Properties.PublicAccessBlockConfiguration).every(Boolean));
console.log("AWS interim files, routes, blocked draft links, deployment headers and browser challenge configuration checked.");
