import React from "react";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { development, readWorker, workerDetail } from "@/src/features/operations/securityWall/worker";
import type { WorkerSample } from "@/src/features/operations/securityWall/model";
import { auditSummary, estimatedDays } from "@/src/features/operations/securityWall/audit";
import { eventFacts, response, sequence } from "@/src/features/operations/securityWall/response";
import { incidentFacts, investigation } from "@/src/features/operations/securityWall/investigation";
import { act, render } from "@testing-library/react-native";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  type Dataset,
  type Reading,
  ackId,
  accounts,
  publicView,
  edgeTotal,
  edgeNote,
  mfaLabel,
  eventTitle,
  findingFilter,
  events,
  linked,
  priority,
  recordsAt,
  replaySummary,
  relatedEvents,
  replayKey,
  replayTarget,
  stillOpen,
} from "@/src/features/operations/securityWall/model";

import { securityEvidence } from "@/src/features/operations/securityWall/evidence";

type Props = React.ComponentProps<
  typeof import("@/src/features/operations/securityWall/SecuritySurface").default
>;
let mockSurface: Props;
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ router: { push: (route: unknown) => mockPush(route) } }));
const mockFetch = jest.fn<(path: string, opts?: { method?: string; body?: string; signal?: AbortSignal }) => Promise<unknown>>();
jest.mock("@/src/api", () => ({
  apiFetch: (path: string, opts?: { method?: string }) => mockFetch(path, opts),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin" } }) }));
jest.mock("@/src/features/operations/securityWall/SecuritySurface", () => ({
  __esModule: true,
  default: (p: Props) => {
    mockSurface = p;
    return null;
  },
}));
const { SecurityHost } = require("@/src/features/operations/securityWall/SecurityHost");
const id = "1234567890abcdef12345678";
const finding: Reading = {
  case: "A9",
  at: 140,
  kind: "signin_spray",
  feed: "findings",
  severity: "high",
  finding_id: id,
};
const audit = (kind: string, at: number): Reading => ({
  kind,
  at,
  feed: "audit",
  account: "D1",
  source: "B4",
});
const data: Dataset = {
  replay: false,
  start: 0,
  end: 950,
  sources: { audit: "available", threats: "available", findings: "available" },
  edge: { status: "not_configured" },
  records: [finding],
};
const original = process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;

test("Worker mode never supplies zone evidence and keeps the two 15-minute windows separate", () => {
  const worker: WorkerSample = {
    start: 900, end: 1800,
    traffic: { status: "available", requests: 40, errors: 0,
      minutes: [[0, 20, 2], [900, 12, 0], [1740, 28, 0]] },
    decisions: { status: "available", points: [[900, "passed", 12], [1740, "passed", 28]] },
  };
  const d = { ...data, worker, end: 1820 };
  expect(development(d)).toBe(worker);
  expect(development({ ...d, replay: true })).toBeUndefined();
  for (const status of ["connected", "unavailable", "invalid_configuration"])
    expect(development({ ...d, edge: { status } })).toBeUndefined();
  expect(edgeTotal(d, "firewall")).toBeNull();
  const view = readWorker(worker, d.end);
  expect(view.surge).toBe(true);
  expect(view.peak).toEqual([1740, 28, 0]);
  expect(view.previousErrors).toBe(2);
  expect(view.traffic[1]).toBeNull();
  expect(view.limited[0]).toBe(0);
  expect(view.limited[1]).toBeNull();
  expect(investigation("Cloudflare", d).worker).toBe(true);
  expect(readWorker(worker, 1950).status).toBe("Delayed");
  expect(readWorker(worker, 1950).surge).toBe(false);
  worker.traffic.minutes![0][1] = 3;
  expect(readWorker(worker, d.end).surge).toBe(false);
});

test("counter gaps, sampled estimates, limiter failures and execution errors are distinct", () => {
  const worker: WorkerSample = {
    start: 0, end: 900, traffic: { status: "available", requests: 100, errors: 0 },
    decisions: { status: "unavailable" },
  };
  expect(readWorker(worker, 900).throttled).toBeNull();
  expect(readWorker(worker, 900).status).toBe("Traffic only");
  worker.decisions = { status: "available", points: [[60, "passed", 10]] };
  const partial = readWorker(worker, 900);
  expect(partial.partial).toBe(true);
  expect(partial.outcome(partial.throttled)).toBe("0 seen");
  worker.decisions = { status: "available", sampled: true, points: [
    [60, "api", 3], [120, "auth", 4], [120, "sensitive", 1], [120, "unavailable", 1], [180, "screened", 2],
  ] };
  const measured = readWorker(worker, 900);
  expect(measured.failed).toBe(1);
  expect(measured.errors).toBe(0);
  expect(measured.throttled).toBe(8);
  expect(measured.limited[2]).toBe(5);
  expect(measured.outcome(measured.throttled)).toBe("≈8");
  expect(workerDetail(worker, data, "Rate limited").checks?.[0][0]).toContain("429");
  expect(workerDetail(worker, data).checks?.[0][0]).toContain("503");
});

test("proxy setup failures reconcile requests without implying rate limits or execution errors", () => {
  const worker: WorkerSample = {
    start: 0, end: 900, traffic: { status: "available", requests: 5, errors: 0 },
    decisions: { status: "available", points: [[120, "proxy_missing", 2], [180, "ip_missing", 3]] },
  };
  expect(readWorker(worker, 900)).toMatchObject({
    status: "Proxy setup", reported: 5, partial: false, attention: true, failed: 5,
    limiterFailed: 0, errors: 0, throttled: 0, proxyMissing: 2, ipMissing: 3,
  });
  expect(workerDetail(worker, data).checks?.map(([title]) => title)).toEqual([
    "Proxy credential missing · 503 · 2", "Visitor address missing · 503 · 3",
  ]);
});

test("security controls isolate action evidence, MFA scope, scan gaps, delivery and missing edge inputs", () => {
  const ds: Dataset = { ...data, current: {
    mode: "enforce", mfa_exception: true, mfa_scope: 2, notice_failures: 1, scan_at: null,
    verified_at: null, integrity: "unknown", missing_edge: ["zone", "host", "token"],
    scan: { complete: false, rules: 1, failed: ["failed_signins"], checks: ["failed_signins"],
      behind: [], capped: [], next_at: null, running: false, error: false, new: 1,
      windows_pending: 1, notices_owed: 1, notices_pending_delivery: 2, notices_failed: 1,
      notices_nobody_to_send_to: false, notices_more_owed: false },
  }, records: [finding, audit("factor", 145), { feed: "threats", at: 150, action: "held", kind: "breadth" }] };
  expect(investigation("App protection", ds).facts).toContainEqual(["Account holds", "1"]);
  expect(investigation("MFA exception", ds).facts).toContainEqual(["Scope", "2 listed addresses"]);
  expect(investigation("Last scan", ds).facts).toContainEqual(["Failed sign-ins", "Failed"]);
  expect(investigation("Notice failures", ds).facts).toContainEqual(["Pending delivery", "2"]);
  expect(edgeNote(ds)).toBe("Setup needed");
  expect(edgeNote({ ...ds, edge: { status: "unavailable" } })).toBe("Unavailable");
  expect(mfaLabel(ds.current)).toBe("2 listed");
  expect(mfaLabel({ ...ds.current!, mfa_scope: 0 })).toBe("All accounts");
  expect(mfaLabel({ ...ds.current!, mfa_scope: null })).toBe("Scope unknown");
  expect(mfaLabel({ ...ds.current!, mfa_exception: false })).toBe("Off");
  expect(investigation("Cloudflare", ds).facts).toContainEqual(["Proxied hostname", "Missing"]);
  expect(investigation("App sources", ds).facts).toContainEqual(["TradeApp audit", "available · 1"]);
  const facts = incidentFacts({ ...finding, kind: "admin_outside_hours", affected: 3, areas: ["Security"] });
  expect(facts).toContainEqual(["Areas sampled", "Security"]);
  expect(facts).toContainEqual(["Methods", "Not recorded"]);
  expect(incidentFacts({ ...finding, kind: "admin_outside_hours", daily: true, affected: 2 }))
    .toContainEqual(["After-hours requests that day", "2"]);
  const renewal = { ...finding, kind: "admin_outside_hours", affected: 3, renewals: 3 };
  expect(eventTitle(renewal)).toBe("After-hours session renewal");
  expect(eventTitle({ ...renewal, affected: 4 })).toBe("After-hours admin activity");
});

test("serious open findings stay visible after their 15 minutes, and a missing count never reads as none", () => {
  const current = { mode: "enforce", mfa_exception: false, notice_failures: 0, scan_at: null, verified_at: null, integrity: "ok" };
  const quiet: Dataset = { ...data, records: [], current: { ...current, still_open: { critical: 0, high: 0, oldest: null } } };
  expect(stillOpen(quiet)).toBeNull();
  expect(stillOpen({ ...quiet, current: { ...current, still_open: null } })).toBeNull();
  const open: Dataset = { ...quiet, current: { ...current, still_open: { critical: 2, high: 1, oldest: "2026-12-12T22:15:00+00:00" } } };
  expect(stillOpen(open)).toEqual({ critical: true, title: "2 critical and 1 high findings open", since: "The oldest is from 13 Dec 00:15 SAST." });
  expect(stillOpen({ ...open, replay: true })).toBeNull();
  expect(securityEvidence(open)).toMatchObject({ target: "findings", tone: "bad", signal: "2 critical and 1 high findings open" });
  expect(securityEvidence(open, finding).target).toBeUndefined();  // a new event still comes first
  const high = { ...open, current: { ...current, still_open: { critical: 0, high: 1, oldest: null } } };
  expect(stillOpen(high)).toEqual({ critical: false, title: "1 high finding open", since: "" });
});

test("audit health keeps failed, stale, local and partial evidence distinct from a confirmed match", () => {
  const at = new Date(data.end * 1000).toISOString();
  const current: NonNullable<Dataset["current"]> = {
    mode: "enforce", mfa_exception: false, scan_at: null, notice_failures: 0, integrity: "ok", verified_at: at,
    audit: { configured: true, running: false, job_failed: false, signed: true, guarded: true, checked: 8,
      confirmed_at: at, next_at: null, uploads: [], comparisons: [{ at, count: 2, seal: 8, outcome: "matched" }] },
  };
  const live = { ...data, current };
  const a = current.audit!;
  expect(auditSummary(data).tone).toBe("amber");
  expect(auditSummary(live).label).toBe("Matched");
  expect(auditSummary(live, true).tone).toBe("amber");
  expect(auditSummary({ ...live, end: live.end + 36 * 3600 + 1 }).label).toBe("Overdue");
  a.job_failed = true;
  expect(auditSummary(live).label).toBe("Job failed");
  a.job_failed = false;
  a.comparisons[0].outcome = "write_uncertain";
  expect(auditSummary(live).tone).toBe("amber");
  a.comparisons[0].outcome = "mismatch";
  expect(auditSummary(live, true).tone).toBe("red");
  a.comparisons = [];
  expect(auditSummary(live).label).toBe("Pending");
  a.configured = false;
  expect(auditSummary(live).label).toBe("Local only");
  current.integrity = "incomplete";
  expect(auditSummary(live)).toMatchObject({ label: "Incomplete", tone: "amber" });
  current.integrity = "failed";
  expect(auditSummary(live).tone).toBe("red");
  expect(estimatedDays(data.end + 12 * 86400, at)).toBe(78);
  expect(estimatedDays(data.end + 95 * 86400, at)).toBe(0);
  expect(estimatedDays(data.end - 1, at)).toBeNull();
  expect(estimatedDays(data.end, null)).toBeNull();
});
beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  mockFetch
    .mockReset()
    .mockImplementation(async (path) => (path.includes("?replay") ? { ...data, replay: true } : data));
});
afterEach(() => {
  jest.useRealTimers();
  if (original === undefined) delete process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
  else process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = original;
});

test("sequences only promote a success after three recent failures on this account with complete history", () => {
  const failures = [10, 20, 30].map((at) => audit("failure", at));
  const merged = (records: Reading[], ds: Dataset = data) => events({ ...ds, records });
  const list = merged([...failures, audit("login", 40), audit("login", 50)]);
  expect(list.map((r) => r.kind)).toEqual(["failure", "failure", "failure", "after", "login"]);
  expect(priority(list)?.kind).toBe("after");
  expect(accounts(list)[0]).toMatchObject({ sources: 1, failed: 3 });
  expect(merged([...failures, audit("login", 930)])[3].kind).toBe("login");
  expect(merged([...failures, { ...audit("login", 40), account: "D2" }])[3].kind).toBe("login");
  expect(
    merged([...failures, audit("login", 40)], { ...data, sources: { ...data.sources, audit: "limited" } })[3]
      .kind,
  ).toBe("login");
});
test("unknown feeds stay unknown, only completed edge minutes and past outcomes enter replay", () => {
  expect(edgeTotal(data, "firewall")).toBeNull();
  const frozen: Dataset = {
    ...data,
    replay: true,
    records: [finding, { feed: "findings", kind: "ack", at: 210, case: "A9" }, audit("revoked", 300)],
    edge: {
      status: "connected",
      firewall: {
        status: "sampled",
        points: [
          [120, "edge_block", 7],
          [900, "ddos", 1],
        ],
      },
      crawlers: { status: "empty", points: [] },
    },
  };
  const rows = events(frozen);
  expect(edgeTotal(frozen, "crawlers")).toBeNull();
  expect(edgeTotal(frozen, "firewall", ["challenge"])).toBe(0);
  expect(rows.map((r) => r.kind)).toEqual(["signin_spray", "edge_block", "ack", "revoked"]);
  expect(recordsAt(rows, 139)).toBe(-1);
  expect(recordsAt(rows, 179)).toBe(0);
  expect(recordsAt(rows, 180)).toBe(1);
  expect(priority(rows.slice(0, recordsAt(rows, 209) + 1))?.case).toBe("A9");
  expect(priority(rows.slice(0, recordsAt(rows, 210) + 1))).toBeUndefined();
  expect(linked(rows[0], rows[2])).toBe(true);
  expect(linked(rows[0], rows[1])).toBe(false);
});
test("no finding handle crosses the display boundary and acknowledgement fails closed", () => {
  expect(JSON.stringify(publicView(data))).not.toContain(id);
  expect(publicView({ ...data, replay: true }).records[0].can_ack).toBeUndefined();
  const ack = (ds: Dataset) => ackId(ds, "A9", "verified", 10, false, false);
  expect(ack(data)).toBe(id);
  for (const dataset of [
    { ...data, replay: true },
    { ...data, records: [finding, finding] },
    publicView(data),
    { ...data, records: [{ ...finding, finding_id: "../unsafe" }] },
  ])
    expect(ack(dataset)).toBeNull();
  expect(ackId(data, "A9", "ok", 10, false, false)).toBeNull();
  expect(ackId(data, "A9", "verified", 10, true, false)).toBeNull();
  expect(ackId(data, "A9", "verified", 120001, false, false)).toBeNull();
  expect(ackId(data, "A9", "verified", 300001, false, true)).toBeNull();
});
test("replay requires one matching event and handles a longer history changing the login label", () => {
  const focus = replayKey(audit("login", 30));
  const same = audit("after", 30);
  expect(replayTarget([audit("login", 2), same], focus)).toBe(same);
  expect(replayTarget([same, same], focus)).toBeUndefined();
  expect(replayTarget([{ ...same, account: "D2" }], focus)).toBeUndefined();
  expect(replayTarget([{ ...finding, kind: "ack", at: 154 }], replayKey(finding))).toBeUndefined();
});

test("response separates shared sources and account activity, incomplete coverage and controls", () => {
  const row = audit("failure", 10);
  const rows = [row, { ...audit("login", 25), account: "other" }, audit("document", 28)];
  const own = sequence(row, rows, data.sources);
  expect(own).toContainEqual(["Successful sign-ins", "None shown"]);
  expect(own).toContainEqual(["Later documents / permissions / refusals", "1 / 0 / 0"]);
  expect(sequence({ ...finding, source: row.source }, rows, data.sources)).toContainEqual(["Account aliases seen", "2"]);
  expect(sequence(row, rows, { ...data.sources, audit: "unavailable" })).toEqual([["Sign-in history", "Unavailable"]]);
  expect(eventFacts({ ...row, action: "observed" })).toContainEqual(["Recorded response", "Observed only"]);
  expect(response({ ...finding, kind: "trail_events_lost" }).destination).toBe("health");
  expect(response({ ...finding, kind: "admin_outside_hours", affected: 2, renewals: 2 }).check).toContain("refreshed");
});

test("investigation buttons use only known screens and are inactive in replay", async () => {
  const exit = jest.fn();
  const root = await render(<SecurityHost onExit={exit} />);
  await act(async () => { await mockSurface.onInspect("findings"); await mockSurface.onInspect("security"); });
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/(app)/governance", params: { tab: "findings" } });
  expect(exit).toHaveBeenCalledWith("security");
  const pinned = { ...finding, case: "outside-live-window", at: 1796378400.75 };
  const scan = findingFilter({ ...data, records: [pinned] }, pinned);
  expect(scan).toEqual({ rule: "signin_spray", at: 1796378400 });
  expect(findingFilter(data, pinned)).toBeUndefined();
  await mockSurface.onInspect("findings", scan);
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/(app)/governance", params: {
    tab: "findings", rule: "signin_spray", seen: "1796378400",
  } });
  await mockSurface.onInspect("findings", { rule: "private_name", at: 1796378400 });
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/(app)/governance", params: { tab: "findings" } });
  await act(async () => { await mockSurface.onSwitch(); });
  await mockSurface.onInspect("audit");
  expect(mockPush).toHaveBeenCalledTimes(3);
  await root.unmount();
});

test("local incidents appear before analytics and retain their original time and handles", async () => {
  let resolve!: (value: unknown) => void;
  mockFetch.mockResolvedValueOnce({ ...data, edge: { status: "loading" } })
    .mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const root = await render(<SecurityHost onExit={() => {}} />);
  await act(async () => {});
  expect(mockSurface.input.data?.records[0].can_ack).toBe(true);
  expect(edgeNote(mockSurface.input.data!)).toBe("Checking…");
  expect(mockFetch.mock.calls[1][0]).toBe("/api/operations/security/wall?part=analytics");
  const at = mockSurface.input.receivedAt;
  await act(async () => {
    jest.advanceTimersByTime(1800);
    resolve({ edge: { status: "connected" }, end: 99999, records: [], replay: true });
  });
  expect(mockSurface.input.receivedAt).toBe(at);
  expect(mockSurface.input.data?.end).toBe(data.end);
  expect(mockSurface.input.data?.edge.status).toBe("connected");
  expect(mockSurface.input.data?.records[0].can_ack).toBe(true);
  expect(JSON.stringify(mockSurface.input.data)).not.toContain(id);
  await root.unmount();
});

test("a minute refresh keeps the previous charts and events only until analytics fail", async () => {
  const local = { ...data, edge: { status: "loading" } };
  const edge = {
    status: "connected", start: 0, end: 840,
    traffic: { status: "sampled", points: [[720, "requests", 42]] },
    firewall: { status: "sampled", points: [[720, "edge_block", 3]] },
  };
  let fail!: () => void;
  mockFetch.mockResolvedValueOnce(local).mockResolvedValueOnce({ edge })
    .mockResolvedValueOnce({ ...local, start: 60, end: 1010, records: [audit("login", 990)] })
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject({ status: 503 }); }));
  const root = await render(<SecurityHost onExit={() => {}} />);
  await act(async () => {});
  expect(mockSurface.input.data?.edge).toEqual(edge);
  await act(async () => { jest.advanceTimersByTime(60000); });
  const pending = mockSurface.input.data!;
  expect(mockFetch).toHaveBeenCalledTimes(4);
  expect(pending.end).toBe(1010);
  expect(pending.edge).toEqual(edge);
  expect(edgeNote(pending)).toBe("Delayed");
  expect(edgeTotal(pending, "traffic")).toBe(42);
  expect(edgeTotal(pending, "firewall")).toBe(3);
  expect(events(pending).map(r => r.kind)).toEqual(["edge_block", "login"]);
  await act(async () => { fail(); });
  const failed = mockSurface.input.data!;
  expect(edgeNote(failed)).toBe("Unavailable");
  expect(edgeTotal(failed, "traffic")).toBeNull();
  expect(events(failed).map(r => r.kind)).toEqual(["login"]);
  await root.unmount();
});

test("Worker readings survive a refresh, swap on success and never cross a session change", async () => {
  const local = { ...data, edge: { status: "loading" } };
  const worker = { start: 0, end: 900, traffic: { status: "available", requests: 42 }, decisions: { status: "no_data" } };
  let finish!: (value: unknown) => void;
  mockFetch.mockResolvedValueOnce(local).mockResolvedValueOnce({ edge: data.edge, worker })
    .mockResolvedValueOnce(local).mockImplementationOnce(() => new Promise(r => { finish = r; }))
    .mockResolvedValueOnce(local).mockImplementationOnce(() => new Promise(() => {}));
  const root = await render(<SecurityHost onExit={() => {}} />);
  await act(async () => {});
  await act(async () => { jest.advanceTimersByTime(60000); });
  expect(development(mockSurface.input.data!)).toEqual(worker);
  await act(async () => { finish({ edge: { status: "connected", end: 940 } }); });
  expect(mockSurface.input.data?.worker).toBeUndefined();
  expect(mockSurface.input.data?.edge.end).toBe(940);
  await act(async () => { bumpAuthGeneration(); });
  expect(edgeNote(mockSurface.input.data!)).toBe("Checking…");
  expect(mockSurface.input.data?.edge.end).toBeUndefined();
  await root.unmount();
});

test("a slow local read leaves the analytics request its own timeout", async () => {
  mockFetch.mockImplementationOnce(() => new Promise(r => setTimeout(() =>
    r({ ...data, edge: { status: "loading" } }), 4400)))
    .mockImplementationOnce(() => new Promise(r => setTimeout(() => r({ edge: data.edge }), 3900)));
  const root = await render(<SecurityHost onExit={() => {}} />);
  await act(async () => { jest.advanceTimersByTime(4400); });
  const signal = mockFetch.mock.calls[1][1]?.signal;
  await act(async () => { jest.advanceTimersByTime(3900); });
  expect(signal?.aborted).toBe(false);
  expect(mockSurface.input.data?.edge).toEqual(data.edge);
  await root.unmount();
});

test("a failed analytics read preserves local evidence, denied access clears it", async () => {
  for (const status of [503, 401, 403, 409]) {
    mockFetch.mockResolvedValueOnce({ ...data, edge: { status: "loading" } }).mockRejectedValueOnce({ status });
    const root = await render(<SecurityHost onExit={() => {}} />);
    await act(async () => {});
    if (status !== 503) expect(mockSurface.input.data).toBeNull();
    else {
      expect(mockSurface.input.data?.records.length).toBe(1);
      expect(mockSurface.input.data?.edge.status).toBe("unavailable");
    }
    await root.unmount();
  }
});

test("a late analytics result cannot replace a frozen replay", async () => {
  let resolve!: (value: unknown) => void;
  mockFetch.mockResolvedValueOnce({ ...data, edge: { status: "loading" } })
    .mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const root = await render(<SecurityHost onExit={() => {}} />);
  await act(async () => {});
  await act(async () => { await mockSurface.onSwitch("A9"); });
  await act(async () => { resolve({ edge: { status: "connected" } }); });
  expect(mockSurface.input.data?.replay).toBe(true);
  expect(mockSurface.input.data?.edge.status).toBe(data.edge.status);
  await root.unmount();
});

test("changing from live to replay stops polling and cannot replay a write", async () => {
  const root = await render(<SecurityHost onExit={() => {}} />);
  await act(async () => {});
  expect(mockSurface.input.data?.records[0].can_ack).toBe(true);
  expect(await mockSurface.onAck(id, "Test note")).toBe(false);
  await act(async () => {
    await mockSurface.onToggle();
  });
  expect(await mockSurface.onAck("A9", "Test note")).toBe(false);
  await act(async () => {
    await mockSurface.onSwitch("A9");
  });
  expect(mockSurface.input.replay).toBe(true);
  expect(mockSurface.input.data?.records[0].can_ack).toBeUndefined();
  await act(async () => {
    jest.advanceTimersByTime(300000);
  });
  expect(mockFetch.mock.calls.map((args) => args[0])).toEqual([
    "/api/operations/security/wall?part=local",
    "/api/operations/security/wall?replay=true",
  ]);
  expect(await mockSurface.onAck("A9", "Checked")).toBe(false);
  await root.unmount();
});
test("manual monitoring reads once and uses only the existing acknowledgement route", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
  const root = await render(<SecurityHost onExit={() => {}} />);
  await act(async () => {});
  await act(async () => {
    jest.advanceTimersByTime(160000);
  });
  expect(mockFetch.mock.calls.length).toBe(1);
  await act(async () => {
    expect(await mockSurface.onAck("A9", " Checked ")).toBe(true);
  });
  expect(mockFetch.mock.calls[1]).toEqual([
    "/api/admin/findings/" + id + "/acknowledge",
    { method: "POST", body: JSON.stringify({ note: "Checked" }) },
  ]);
  expect(mockFetch.mock.calls[2][0]).toBe("/api/operations/security/wall?part=local");
  await root.unmount();
});

test("indexed replay agrees with the visible prefix, including equal times and overlapping accounts and cases", () => {
  const all: Reading[] = [
    { feed: "audit", at: 1, kind: "failure", account: "x", case: "a" },
    { feed: "audit", at: 2, kind: "failure", account: "x", case: "b" },
    { feed: "findings", at: 2, kind: "ack", case: "a" },
    { feed: "audit", at: 3, kind: "closed", account: "y", case: "a" },
    { feed: "edge", at: 4, kind: "edge_block" },
  ];
  const related = relatedEvents(all);
  for (const rows of [all, all.filter(row => row.feed === "audit"), []]) {
    const summary = replaySummary(rows);
    for (const at of [0, 1, 1.5, 2, 3, 4, 8]) {
      const elapsed = rows.filter(row => row.at <= at);
      for (const active of all) {
        expect(related(active, at)).toBe(all.filter(row => row.at <= at && linked(active, row)).length);
        expect(summary.count(active.kind, at)).toBe(elapsed.filter(row => row.kind === active.kind).length);
        expect(summary.resolution("a", at)).toBe(elapsed.find(row => row.case === "a" && ["ack", "closed"].includes(row.kind)) ?? null);
      }
    }
  }
});
