// node --test .github/scripts   (the audit gate's verdicts, #94, #95)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { evaluate, isIsoDate } from "./yarn-audit-gate.mjs";

const TODAY = "2026-12-01";
// Real `yarn audit --groups "dependencies devDependencies" --level high --json` output from mobile/ (2026-12-01):
// one high zod row, then the summary (13 moderate, 1 high); yarn exited 12 (8 high + 4 moderate).
const REAL = readFileSync(new URL("./fixtures/yarn-audit-real.jsonl", import.meta.url), "utf8");
const WHY = { reason: "r", scope: "s", owner: "o" };
const ZOD = { id: "GHSA-mrhx-c7xc-m3w5", package: "zod", severity: "high", expires: "2027-02-28", ...WHY };
const ok = (status) => ({ status, signal: null, error: undefined });

const advisory = (id, severity, module_name = "pkg", path = "app>" + module_name) =>
  JSON.stringify({ type: "auditAdvisory", data: { resolution: { path }, advisory: { github_advisory_id: id, severity,
    module_name, title: "t", patched_versions: ">=2" } } });
const summary = (high = 0, critical = 0, over = {}) =>
  JSON.stringify({ type: "auditSummary", data: { vulnerabilities: { info: 0, low: 0, moderate: 0, high, critical, ...over } } });
const exception = (id, over = {}) => ({ id, package: "pkg", severity: "high", expires: "2027-02-28", ...WHY, ...over });
const bits = (high, critical) => (high ? 8 : 0) | (critical ? 16 : 0);
const run = (lines, exceptions = [], exit) => evaluate(lines.join("\n"), exit ?? ok(0), exceptions, TODAY);

test("the real yarn output passes with its accepted exception and fails without it", () => {
  const verdict = evaluate(REAL, ok(12), [ZOD], TODAY);
  assert.deepEqual(verdict.problems, []);
  assert.equal(verdict.counts.accepted, 1);
  assert.equal(evaluate(REAL, ok(12), [], TODAY).ok, false);
});

test("an exit code the summary doesn't explain (a yarn error) fails, even with a complete summary", () => {
  assert.match(evaluate(REAL, ok(1), [ZOD], TODAY).problems.join(), /exited 1, but its summary means 12/);
  assert.equal(evaluate(REAL, ok(0), [ZOD], TODAY).ok, false);
});

test("a signal, timeout or spawn failure fails even when a summary was printed", () => {
  assert.equal(evaluate(REAL, { status: null, signal: "SIGTERM" }, [ZOD], TODAY).ok, false);
  assert.equal(evaluate(REAL, { status: null, signal: null, error: Object.assign(new Error("x"), { code: "ETIMEDOUT" }) }, [ZOD], TODAY).ok, false);
  assert.equal(evaluate("", { status: null, signal: null, error: Object.assign(new Error("x"), { code: "ENOENT" }) }, [], TODAY).ok, false);
});

test("clean run passes; an unaccepted high fails", () => {
  assert.equal(run([summary()]).ok, true);
  assert.equal(run([advisory("GHSA-1", "high"), summary(1)], [], ok(8)).ok, false);
  assert.equal(run([advisory("GHSA-1", "high"), summary(1)], [exception("GHSA-1")], ok(8)).ok, true);
});

test("partial severe output with one accepted advisory fails: counts must match the rows listed", () => {
  const v = run([advisory("GHSA-1", "high"), summary(2)], [exception("GHSA-1")], ok(8));
  assert.match(v.problems.join(), /counts 2 high but 1 were listed/);
});

test("the same advisory on two paths is two rows, matching yarn's count; the same path twice fails", () => {
  const two = [advisory("GHSA-1", "high", "pkg", "a>pkg"), advisory("GHSA-1", "high", "pkg", "b>pkg"), summary(2)];
  assert.equal(run(two, [exception("GHSA-1")], ok(8)).ok, true);
  const dup = [advisory("GHSA-1", "high"), advisory("GHSA-1", "high"), summary(2)];
  assert.match(run(dup, [exception("GHSA-1")], ok(8)).problems.join(), /listed twice/);
});

test("several advisories and paths built from the real yarn row reconcile exactly", () => {
  const real = JSON.parse(REAL.split("\n").find((l) => l.includes("auditAdvisory")));
  const row = (id, severity, pkg, path) => JSON.stringify({ ...real, data: { ...real.data, resolution: { ...real.data.resolution, path },
    advisory: { ...real.data.advisory, github_advisory_id: id, severity, module_name: pkg } } });
  const out = [row("GHSA-a", "high", "zod", "expo>@expo/cli>zod"), row("GHSA-a", "high", "zod", "eslint-plugin-react-hooks>zod"),
    row("GHSA-b", "critical", "tar", "expo>tar"), summary(2, 1, { moderate: 3 })];
  const ex = [exception("GHSA-a", { package: "zod" }), exception("GHSA-b", { package: "tar", severity: "critical" })];
  assert.deepEqual(run(out, ex, ok(8 | 16 | 4)).problems, []);
  assert.equal(run(out, ex.slice(0, 1), ok(8 | 16 | 4)).ok, false);         // the critical one isn't accepted
});

test("prototype keys, unsafe integers and incomplete exceptions are refused", () => {
  assert.equal(run([advisory("GHSA-1", "constructor"), summary()]).ok, false);
  assert.equal(run([summary(2 ** 53)], [], ok(8)).ok, false);
  for (const f of ["reason", "scope", "owner", "package"])
    assert.match(run([summary()], [exception("GHSA-9", { [f]: "  " })]).problems.join(), new RegExp("missing " + f));
  assert.equal(isIsoDate("2027-13-01"), false);                              // invalid month: false, never a throw
});

test("malformed counts fail: empty, missing, negative, fractional, text or extra keys", () => {
  const bad = [
    JSON.stringify({ type: "auditSummary", data: { vulnerabilities: {} } }),
    JSON.stringify({ type: "auditSummary", data: {} }),
    summary(-1), summary(0.5), summary("1"), summary(0, 0, { extreme: 0 }),
  ];
  for (const s of bad) assert.equal(run([s]).ok, false, s);
});

test("an early or duplicate summary fails", () => {
  assert.match(run([summary(), advisory("GHSA-1", "low")]).problems.join(), /not the last line/);
  assert.match(run([summary(), summary()]).problems.join(), /exactly one audit summary, got 2/);
});

test("no output, a crash midway, or unreadable lines fail", () => {
  assert.match(run([""]).problems.join(), /got 0/);
  assert.equal(run([advisory("GHSA-1", "low")]).ok, false);
  assert.equal(run([summary(), '{"type":"auditAdvis']).ok, false);
  assert.equal(run([JSON.stringify({ type: "error", data: "ECONNRESET" }), summary()]).ok, false);
  assert.equal(run([JSON.stringify({ type: "somethingNew" }), summary()]).ok, false);
});

test("an exception covers only its own package and severity", () => {
  const critical = [advisory("GHSA-1", "critical"), summary(0, 1)];
  assert.equal(run(critical, [exception("GHSA-1")], ok(bits(0, 1))).ok, false);                      // high exception, critical finding
  const other = [advisory("GHSA-1", "high", "other-pkg"), summary(1)];
  assert.equal(run(other, [exception("GHSA-1")], ok(8)).ok, false);                                   // another package
});

test("expiry must be a real YYYY-MM-DD date, and an expired one fails even when its advisory is gone", () => {
  for (const expires of ["2027-2-28", "2027-02-30", "28/02/2027", "2027-02-28T00:00:00Z", undefined, 20270228])
    assert.equal(run([summary()], [exception("GHSA-9", { expires })]).ok, false, String(expires));
  assert.equal(run([summary()], [exception("GHSA-9", { expires: "2026-11-30" })]).ok, false);
  const fine = run([summary()], [exception("GHSA-9")]);
  assert.equal(fine.ok, true);
  assert.match(fine.notes[0], /no longer needed/);
  assert.equal(isIsoDate("2028-02-29"), true);
});
