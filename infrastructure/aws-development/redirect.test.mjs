import assert from "node:assert/strict";
import { test } from "node:test";
import redirect from "./redirect.mjs";

const site = "https://dev.tradeapp.co.za";
const visit = (path, method = "GET") => redirect.fetch(new Request("https://old.example" + path, { method }));

for (const path of ["/", "/login", "/dashboard", "/onboarding", "/helpdesk", "/vehicles/5?tab=photos"]) {
  test("preserves " + path, async () => {
    const r = await visit(path);
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), site + path);
    assert.match(r.headers.get("cache-control"), /no-store/);
    assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  });
}
test("cannot change origin, even with a doubled slash or another host in the query", async () => {
  for (const path of ["//elsewhere.invalid", "/%2f%2felsewhere.invalid", "/login?next=https://elsewhere.invalid"]) {
    assert.equal(new URL((await visit(path)).headers.get("location")).origin, site);
  }
});
test("the PWA restarts at login and replaces its old service worker", async () => {
  assert.equal((await visit("/?source=pwa")).headers.get("location"), site + "/login");
  const r = await visit("/sw.js?v=2");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /javascript/);
  assert.match(await r.text(), /unregister/);
});
test("writes are never replayed", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await visit("/api/example", method);
    assert.equal(r.status, 409);
    assert.equal(r.headers.get("location"), null);
  }
});
