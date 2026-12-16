/**
 * Every incident says what it means, the evidence from the server that raised it, and what to do; a problem raised
 * by a server that has stopped reporting can be retired, one raised by the server answering cannot.
 */
import { describe, expect, test } from "@jest/globals";
import { currentIssues, fromStored } from "@/src/features/operations/model";
import { explainIssue } from "@/src/features/operations/noc/explain";
import type { Snapshot } from "@/src/features/operations/types";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const me = { id: "aaaaaa111", host: "web-1", pid: 40, started_at: "2026-12-01T11:00:00Z" };
const old = { id: "bbbbbb222", host: "web-1", pid: 12, started_at: "2026-12-01T08:00:00Z" };

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    instance: me,
    observed_at: "2026-12-01T12:00:00Z",
    scope: "local instance",
    database: { status: "healthy", latency_ms: 4, size_bytes: null, pool_size: 3, pool_idle: 1, pool_max: 10 },
    api: { requests: 40, errors: 3, p95_ms: 950, scope: "x" },
    services: [],
    incidents: [{ severity: "P2", service: "api", message: "Server errors or elevated latency in local sample window" }],
    deployment: { version: null, region: null },
    jobs: [],
    modules: {},
    endpoints: [
      { key: "POST /api/submissions", requests: 20, per_minute: 20, client_errors: 0, server_errors: 3, error_rate: 0.15,
        p50_ms: 40, p95_ms: 950, p99_ms: 990, last_server_error: "2026-12-01T11:59:30Z" },
    ],
    shared_status: "available",
    shared: {
      instances: [
        { id: me.id, observed_at: "2026-12-01T12:00:00Z", stale: false },
        { id: old.id, observed_at: "2026-12-01T09:30:00Z", stale: true,
          snapshot: { instance: old, jobs: [{ id: "trash_retention", status: "failed", error: "KeyError" }] } },
      ],
      incidents: [
        { id: "hb", instance: old.id, service: "heartbeat", severity: "P3", message: "Instance heartbeat stale",
          opened_at: "2026-12-01T09:31:00Z", acknowledged_at: null, resolved_at: null },
        { id: "job", instance: old.id, service: "background_jobs", severity: "P2", message: "Configured service probe failed",
          opened_at: "2026-12-01T09:00:00Z", acknowledged_at: null, resolved_at: null },
        { id: "api", instance: me.id, service: "api", severity: "P2",
          message: "Server errors or elevated latency in local sample window",
          opened_at: "2026-12-01T11:58:00Z", acknowledged_at: null, resolved_at: null },
      ],
    },
    ...over,
  };
}

const find = (data: Snapshot, id: string) => currentIssues(data).find((i) => i.incidentId === id)!;

describe("incident explanations", () => {
  test("historical Lago errors are separate from a live failure and its current reason", () => {
    const previous = { id: "previous", instance: old.id, severity: "P2", service: "background_jobs",
      message: "Worker failed or last check incomplete: billing (LagoError: HTTP 404)",
      handed_over_at: "2026-12-01T09:00:00Z", last_seen: "2026-12-01T08:59:00Z",
      acknowledged_at: "2026-12-01T09:01:00Z", resolved_at: null };
    const active = { ...previous, id: "current", instance: me.id, service: "job:billing",
      message: "billing (Timeout)", handed_over_at: null, acknowledged_at: null };
    const data = snapshot({
      shared: { incidents: [previous, active], instances: [] },
      jobs: [{ id: "billing", status: "running", health: "failed", health_error: "HTTP 503" }],
      incidents: [{ severity: "P2", service: "job:billing", message: "billing (HTTP 503)" }],
    });
    const issues = currentIssues(data);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({ service: "background_jobs", jobId: "billing", jobState: "active", message: "HTTP 503" });
    expect(issues[1].jobState).toBe("historical");
    expect(issues[1].message).toContain("404");
    expect(explainIssue(issues[1], data, NOW).steps.join(" ")).not.toContain("Restart");
    data.incidents = [];
    data.jobs = [{ id: "billing", status: "running", health: "healthy", last_success: "2026-12-01T11:59:00Z" }];
    expect(find(data, "current").jobState).toBe("pending");
    expect(find(data, "current").message).toContain("Awaiting confirmation");
    data.jobs = [];
    expect(find(data, "current").message).toContain("Waiting for a job result");
    expect(fromStored({ ...previous, resolved_at: data.observed_at }).jobState).toBe("resolved");
  });

  test("a stopped server: which one, when, who serves now, and it can be retired", () => {
    const data = snapshot();
    const why = explainIssue(find(data, "hb"), data, NOW);
    expect(why.meaning).toMatch(/^server bbbbbb is no longer running/);
    expect(why.meaning).toContain("served by server aaaaaa, which is working");
    expect(why.evidence.join("\n")).toContain("Stopped (not running): server bbbbbb on web-1 (process 12)");
    expect(why.evidence.join("\n")).toContain("2 h ago");
    expect(why.evidence.join("\n")).toContain("Running and serving the app: server aaaaaa on web-1");
    expect(why.evidence.join("\n")).toMatch(/most likely replaced it/);
    expect(why.steps[0]).toContain("Retire server bbbbbb");
    expect(why.steps[0]).toContain("does not stop, restart or change server aaaaaa");
    expect(why.retirable).toBe(true);
  });

  test("failing requests name the route, its count and the limit; the live server's problem cannot be retired", () => {
    const data = snapshot();
    const why = explainIssue(find(data, "api"), data, NOW);
    const evidence = why.evidence.join("\n");
    expect(evidence).toContain("40 requests, 3 failed with a server error");
    expect(evidence).toContain("limit 800 ms");
    expect(evidence).toContain("POST /api/submissions: 3 of 20 failed");
    expect(why.view?.id).toBe("endpoints");
    expect(why.retirable).toBe(false);
  });

  test("a crashed job from a stopped server: the job, its error, and whether the server running now sees it", () => {
    const data = snapshot();
    const why = explainIssue(find(data, "job"), data, NOW);
    const evidence = why.evidence.join("\n");
    expect(evidence).toContain("which stopped reporting");
    expect(why.meaning).toContain("does not see this problem: it is a leftover record");
    expect(evidence).toContain("Trash clean-up stopped with KeyError");
    expect(why.steps).toEqual([expect.stringMatching(/^Nothing to fix\. Press "Retire server bbbbbb"/)]);
    expect(why.retirable).toBe(true);
  });
});
