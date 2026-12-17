import { expect, test } from "@jest/globals";
import { effect, outcome, remember, timeline, type Report, type History } from "../src/features/operations/diagnosticEvidence";
import { billingEvidence } from "../src/features/operations/billingWall/evidence";
import { type Reading } from "../src/features/operations/billingWall/model";
import { operationEvidence } from "../src/features/operations/wall/evidence";
import { type Wall } from "../src/features/operations/wall/readings";
import { securityEvidence } from "../src/features/operations/securityWall/evidence";
import { type Dataset } from "../src/features/operations/securityWall/model";
import { responsePlan, backupPerformance, probeFor } from "../src/features/backups/response";
import { type Summary } from "../src/features/backups/model";

const now = 1800000000;
const iso = new Date(now * 1000).toISOString();
const report: Report = { at: now, checks: [{ label: "Database", value: "Writable", state: "ok", advice: "" }] };

test("cached results do not count twice and unknown never confirms recovery", () => {
  let h: History = remember({ recent: [], passed: null }, report);
  expect(remember(h, report)).toBe(h);
  expect(outcome({ at: now, checks: [] }).tone).toBe("unknown");
  const row = { ...report.checks[0], state: "unknown" as const };
  expect(effect(row)).toContain("Coverage gap");
  for (let i = 1; i <= 10; i++) h = remember(h, { at: now + i, checks: [row] });
  expect(h.recent).toHaveLength(4);
  expect(timeline([], h).at(-1)).toEqual(["Listed checks passed", now * 1000]);
});

const summary = { now, sources: { vault: { fresh: true, code: "ok", data: { recovery: {
  point: now - 25*3600, restored: now - 24*3600 } } } },
  history: [], settings: { limits: { age: [24, 26], task: [15, 20], restore: [600, 1080] } } } as unknown as Summary;

test("age margin follows configured limits and stale data cannot claim a margin", () => {
  expect(backupPerformance(summary, false)).toMatchObject({ ageing: true, clock: "1h 0m to critical age" });
  expect(backupPerformance(summary, true).clock).toContain("unconfirmed");
  expect(backupPerformance({ ...summary, now: now + 3600 }, false).clock).toContain("Critical");
});

test("monitoring, pending proof and recovery failures give different instructions", () => {
  const plan = (source: string, problem = "") => responsePlan(summary, { source, problem, id: null, severity: "warning", action: "Check" });
  expect(plan("storage").category).toBe("Monitoring gap");
  expect(plan("requests").verify).toContain("30 minutes");
  expect(plan("web", "Latest build awaits a restore test")).toMatchObject({ category: "Check due" });
  expect(plan("web", "Latest build awaits a restore test").next).toContain("verify and latest");
  expect(plan("web", "Frontend archive failed").category).toBe("Recovery risk");
  expect(plan("preflight").impact).toContain("media");
  expect(plan("restore", "Duration outside target").category).toBe("Performance");
  expect(probeFor("preflight")).toBe("vault");
  expect(probeFor("deploy")).toBeUndefined();
});

test("worker delays use safe classifications and do not leak exception text", () => {
  const w = { frame: { at: iso, jobs: [{ id: "log_scan", enabled: true, health: "failed",
    health_error: "RunOverdue", last_error: "private", last_success: iso }] }, live: true } as unknown as Wall;
  const evidence = operationEvidence(w);
  expect(evidence.signal).toContain("Run overdue");
  expect(JSON.stringify(evidence)).not.toContain("private");
  expect(evidence.events[1][1]).toBe(now * 1000);
});

test("an audit failure takes priority over delayed notices and scan gaps", () => {
  const d = { end: now, current: { integrity: "failed", scan: { notices_owed: 2 } } } as unknown as Dataset;
  expect(securityEvidence(d).impact).toBe("Evidence risk");
  d.current!.integrity = "ok";
  expect(securityEvidence(d).impact).toBe("Notification risk");
  d.current!.scan!.notices_owed = 0;
  expect(securityEvidence(d).impact).toBe("Monitoring gap");
});

test("local sync success cannot clear a refused charge", () => {
  const d = { cycle: "2026-12", jobs: { sync: { health: "healthy", last: iso }, checks: { health: "healthy" } },
    backlog: { rejected: 1, exhausted: 1 }, debt: { held: 0 }, hooks: {} } as unknown as Reading;
  const e = billingEvidence(d, now * 1000);
  expect(e.impact).toBe("Invoice risk");
  expect(e.verify).toContain("accepted once");
  expect(billingEvidence(null, null).impact).toBe("Inactive");
  d.debt.held = d.debt.sites = 1;
  d.debt.held_due = 15000;
  expect(billingEvidence(d, now * 1000).impact).toBe("Access on hold");
});
