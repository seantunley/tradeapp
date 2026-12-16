const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const template = readFileSync(path.join(__dirname, "site.yaml"), "utf8");
const gate = template.split("  RecoveryApiGate:\n")[1].split("  Distribution:\n")[0];
const code = gate.split("FunctionCode: !Sub |\n")[1].replaceAll("${RecoveryTesterIps}", "192.0.2.10,2001:db8::1");
const handle = runInNewContext(code + "\nhandler", Object.create(null));
function event(ip, uri, method) {
  return {
    viewer: { ip },
    request: {
      uri, method, headers: {
        host: { value: "d123.cloudfront.net" },
        authorization: { value: "synthetic bearer" },
        "x-tradeapp-origin-secret": { value: "supplied by viewer" },
        "x-tradeapp-client-ip": { value: "192.0.2.99" },
      },
      cookies: { session: { value: "synthetic cookie" } },
      querystring: { token: { value: "synthetic token" } },
    },
  };
}

test("only a configured tester can reach a development API action", () => {
  assert.equal(handle(event("192.0.2.11", "/api/auth/login", "POST")).statusCode, 403);
  assert.equal(handle(event("192.0.2.11", "/api/app-config", "POST")).statusCode, 403);
  const accepted = handle(event("2001:db8::1", "/api/auth/login", "POST"));
  assert.equal(accepted.headers.authorization.value, "synthetic bearer");
  assert.equal(accepted.headers["x-tradeapp-origin-secret"], undefined);
  assert.equal(accepted.headers["x-tradeapp-client-ip"].value, "2001:db8::1");
  assert.equal(accepted.cookies.session.value, "synthetic cookie");
});

test("the public readiness read discards viewer credentials", () => {
  const preflight = handle(event("192.0.2.11", "/api/app-config", "GET"));
  assert.equal(preflight.headers.authorization, undefined);
  assert.equal(preflight.headers["x-tradeapp-origin-secret"], undefined);
  assert.deepEqual(Object.keys(preflight.cookies), []);
  assert.deepEqual(Object.keys(preflight.querystring), []);
});
