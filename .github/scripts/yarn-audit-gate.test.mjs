// node --test .github/scripts   (the audit gate's verdicts, #94)
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate } from "./yarn-audit-gate.mjs";

const TODAY = "2026-12-01";
const advisory = (id, severity, module_name = "pkg") =>
  JSON.stringify({ type: "auditAdvisory", data: { advisory: { github_advisory_id: id, severity, module_name, title: "t",
    patched_versions: ">=2" } } });
const summary = (high = 0, critical = 0) =>
  JSON.stringify({ type: "auditSummary", data: { vulnerabilities: { info: 0, low: 0, moderate: 0, high, critical } } });
const exception = (id, expires = "2027-02-28") => ({ id, package: "pkg", expires });

test("clean run passes", () => {
  assert.equal(evaluate(summary(), [], TODAY).ok, true);
});

test("an unaccepted high advisory fails; an accepted one passes", () => {
  const out = [advisory("GHSA-1", "high"), summary(1)].join("\n");
  assert.equal(evaluate(out, [], TODAY).ok, false);
  assert.equal(evaluate(out, [exception("GHSA-1")], TODAY).ok, true);
});

test("no output (network or registry failure) fails instead of passing", () => {
  assert.equal(evaluate("", [], TODAY).ok, false);
  assert.match(evaluate("", [], TODAY).problems[0], /did not complete/);
});

test("a timeout or crash midway (no summary) fails", () => {
  assert.equal(evaluate(advisory("GHSA-1", "low"), [], TODAY).ok, false);
});

test("malformed or truncated output fails", () => {
  assert.equal(evaluate(`${summary()}\n{"type":"auditAdvis`, [], TODAY).ok, false);
  assert.equal(evaluate(JSON.stringify({ type: "error", data: "ECONNRESET" }), [], TODAY).ok, false);
});

test("a summary with severe findings but no advisories listed fails", () => {
  assert.equal(evaluate(summary(0, 2), [], TODAY).ok, false);
});

test("an expired exception fails even when its advisory is gone", () => {
  assert.equal(evaluate(summary(), [exception("GHSA-9", "2026-11-30")], TODAY).ok, false);
  const fine = evaluate(summary(), [exception("GHSA-9")], TODAY);
  assert.equal(fine.ok, true);
  assert.match(fine.notes[0], /no longer needed/);
});
