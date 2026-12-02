// node --test .github/scripts/pip-audit-gate.test.mjs  (a failed or incomplete audit must never pass; #102)
import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluate } from "./pip-audit-gate.mjs";

const TODAY = "2026-12-02";
const clean = JSON.stringify({ dependencies: [{ name: "fastapi", version: "1", vulns: [] }], fixes: [] });
const vuln = (id = "GHSA-aaaa", aliases = ["PYSEC-1"]) => JSON.stringify({
  dependencies: [{ name: "Some_Pkg", version: "1", vulns: [{ id, aliases, fix_versions: ["2"] }] }], fixes: [] });
const ex = (over = {}) => ({ id: "GHSA-aaaa", package: "some-pkg", severity: "high", reason: "r", scope: "s",
  owner: "o", expires: "2027-01-01", ...over });
const ok = { status: 0 };
const found = { status: 1 };

test("a clean run passes", () => assert.equal(evaluate(clean, ok, [], TODAY).ok, true));

test("an advisory without an exception fails", () => {
  const v = evaluate(vuln(), found, [], TODAY);
  assert.equal(v.ok, false);
  assert.match(v.problems[0], /Some_Pkg GHSA-aaaa/);
});

test("an accepted exception covers its advisory by id or alias, and package name in any spelling", () => {
  assert.equal(evaluate(vuln(), found, [ex()], TODAY).ok, true);
  assert.equal(evaluate(vuln(), found, [ex({ id: "PYSEC-1", package: "SOME.PKG" })], TODAY).ok, true);
  assert.equal(evaluate(vuln(), found, [ex({ package: "other" })], TODAY).ok, false);
});

test("expired, malformed and badly dated exceptions fail; unused ones are reported", () => {
  assert.match(evaluate(vuln(), found, [ex({ expires: "2026-12-01" })], TODAY).problems.join(), /expired/);
  assert.match(evaluate(clean, ok, [ex({ owner: "" })], TODAY).problems.join(), /missing owner/);
  assert.match(evaluate(clean, ok, [ex({ expires: "2027-02-30" })], TODAY).problems.join(), /not a YYYY-MM-DD/);
  const unused = evaluate(clean, ok, [ex()], TODAY);
  assert.equal(unused.ok, true);
  assert.match(unused.notes[0], /no longer needed/);
});

test("a failed or incomplete run never passes", () => {
  assert.equal(evaluate("", { status: 2 }, [], TODAY).ok, false); // no report
  assert.equal(evaluate("Traceback (most recent call last)", { status: 1 }, [], TODAY).ok, false);
  assert.equal(evaluate(clean, { status: 2 }, [], TODAY).ok, false); // exit code doesn't match the report
  assert.equal(evaluate(vuln(), ok, [ex()], TODAY).ok, false); // findings, yet exited 0
  assert.equal(evaluate(clean, { status: null, signal: "SIGTERM" }, [], TODAY).ok, false);
  assert.equal(evaluate(clean, { error: { code: "ENOENT" } }, [], TODAY).ok, false);
  assert.equal(evaluate(JSON.stringify({ dependencies: [] }), ok, [], TODAY).ok, false);
  assert.equal(evaluate(JSON.stringify({ fixes: [] }), ok, [], TODAY).ok, false);
  const skipped = JSON.stringify({ dependencies: [{ name: "x", skip_reason: "not on PyPI" }] });
  assert.equal(evaluate(skipped, ok, [], TODAY).ok, false);
});
