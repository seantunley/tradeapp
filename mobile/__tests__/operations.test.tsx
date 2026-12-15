/**
 * Operations page: what it says for each state of the server. The wording and the de-duplication of problems
 * are checked on the pure model; the screen is rendered for the states an operator meets during an outage.
 */
import { describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { currentIssues, formatMs, headline, incidentAge, serviceGroups, vitals } from "@/src/features/operations/model";
import { OperationsScreen } from "@/src/features/operations/OperationsScreen";
import type { Snapshot, Workflow } from "@/src/features/operations/types";
import type { OperationsData } from "@/src/features/operations/useOperationsData";

// The Operations page is rendered outside the app router. SecurityHost navigation is exercised in securityWall.test.
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    observed_at: "2026-11-30T18:00:00+00:00",
    scope: "local instance",
    database: {
      status: "healthy",
      latency_ms: 4.31,
      size_bytes: 1024 ** 3,
      pool_size: 6,
      pool_idle: 4,
      pool_max: 10,
      stats: null,
    },
    api: { requests: 600, errors: 0, p95_ms: 162.4, scope: "" },
    services: [
      { id: "api", status: "healthy" },
      { id: "database", status: "healthy" },
      { id: "payments", status: "unknown", source: "not monitored" },
      { id: "background_jobs", status: "unknown", source: "task existence only" },
    ],
    incidents: [],
    deployment: { version: "c8d1f87c08d9", region: "fra1" },
    jobs: [{ id: "trash_retention", status: "running" }],
    modules: { vehicles: { requests: 200, errors: 0 } },
    shared_status: "not_configured",
    shared: null,
    ...over,
  };
}

const SLOW_DB = { severity: "P2", service: "database", message: "Database response exceeds 500 ms" };

const signIn: Workflow = {
  key: "sign_in", requests: 25, server_errors: 0, client_errors: 0, complete: true, status: "healthy",
  p95_ms: 140, previous_ms: 120, route: "POST /api/auth/login", series: [],
};

function withWorkflows(...rows: Workflow[]) {
  return snapshot({ workflows: { minutes: 15, end: 1796100000, rows } });
}

function ops(over: Partial<OperationsData> = {}): OperationsData {
  return {
    phase: "live",
    data: snapshot(),
    receivedAt: Date.parse("2026-11-30T18:00:02+00:00"),
    history: [],
    deployments: null,
    busy: false,
    notice: null,
    refresh: jest.fn(),
    act: jest.fn(async () => {}),
    retireStopped: jest.fn(async () => {}),
    ...over,
  };
}

describe("operations model", () => {
  test("a problem reported live and stored is listed once, and the stored one can be acknowledged", () => {
    const data = snapshot({
      incidents: [SLOW_DB],
      shared_status: "available",
      shared: {
        instances: [],
        incidents: [
          { id: "i1", ...SLOW_DB, opened_at: "2026-11-30T17:56:00+00:00", acknowledged_at: null, resolved_at: null },
          {
            id: "i0",
            ...SLOW_DB,
            opened_at: "2026-11-29T10:00:00+00:00",
            acknowledged_at: null,
            resolved_at: "2026-11-29T10:05:00+00:00",
          },
        ],
      },
    });
    const issues = currentIssues(data);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      incidentId: "i1",
      title: "The database is responding slowly",
      alert: "not sent",
    });
    expect(incidentAge(issues[0].openedAt, "2026-11-30T18:03:00Z")).toBe("7 min");
    expect(incidentAge(issues[0].openedAt, "2026-11-30T17:55:00Z")).toBe("—");
    expect(incidentAge(issues[0].openedAt, "invalid")).toBe("—");
  });

  test("without the incident store, live problems are still listed but cannot be acknowledged", () => {
    const issues = currentIssues(snapshot({ incidents: [SLOW_DB] }));
    expect(issues).toHaveLength(1);
    expect(issues[0].incidentId).toBeNull();
  });

  test("the headline never claims more than was checked", () => {
    const data = withWorkflows(signIn);
    expect(headline("live", data, [])).toMatchObject({
      level: "ok",
      title: "Everything checked is working",
      detail: "2 services checked, 1 not monitored.",
    });
    expect(headline("live", data, currentIssues(snapshot({ incidents: [SLOW_DB] }))).title).toBe(
      "1 problem needs attention",
    );
    expect(headline("unreachable", null, []).title).toBe("Can't reach the server");
    expect(headline("loading", null, []).level).toBe("none");
    expect(headline("live", snapshot(), [])).toMatchObject({ level: "none", title: expect.stringContaining("Workflows not assessed") });
    expect(headline("live", withWorkflows(), []).level).toBe("none");
    expect(headline("live", withWorkflows({ ...signIn, status: "unknown", requests: 1, p95_ms: null }), []).level).toBe("none");
  });

  test("several affected workflows retain the worst severity in either order", () => {
    const slow = { ...signIn, status: "degraded", p95_ms: 650 };
    const failed = { ...signIn, status: "failed", key: "trust_report", server_errors: 7 };
    for (const rows of [[slow, failed], [failed, slow]]) {
      expect(headline("live", withWorkflows(...rows), [])).toMatchObject({
        level: "down", title: "2 dealer workflows need attention",
      });
    }
    expect(headline("live", withWorkflows(slow, { ...slow, key: "photos" }), []).level).toBe("warn");
  });

  test("TLS headline distinguishes verified, exempt, failed and unknown readings", () => {
    const data = withWorkflows(signIn);
    for (const status of ["ok", "not_required", "fail", "not_measured"] as const) {
      data.database.tls = { status, detail: "sample" };
      expect(headline("live", data, []).level).toBe(status === "fail" ? "down" : status === "not_measured" ? "warn" : "ok");
    }
  });

  test("unmonitored services are named, not shown as a status", () => {
    expect(serviceGroups(snapshot())).toEqual({
      monitored: [
        expect.objectContaining({ id: "api", level: "ok" }),
        expect.objectContaining({ id: "database", level: "ok" }),
      ],
      unmonitored: ["Payments"],
    });
  });

  test("vital signs turn to a warning past the server's own limits", () => {
    const calm = vitals(snapshot(), []);
    expect(calm.map((v) => v.level)).toEqual(["ok", "ok", "ok", "ok"]);
    const data = snapshot();
    data.api = { requests: 1000, errors: 25, p95_ms: 1284.6, scope: "" };
    data.database = { ...data.database, latency_ms: 642, pool_idle: 0, pool_size: 10 };
    const hot = vitals(data, []);
    expect(hot.map((v) => v.level)).toEqual(["warn", "warn", "warn", "warn"]);
    expect(hot[1].note).toContain("of 1");
    expect(formatMs(4.31)).toMatch(/^4[,.]3 ms$/);
    expect(formatMs(null)).toBe("—");
  });
});

describe("operations screen", () => {
  test("healthy: says so, and says what is not monitored", async () => {
    await render(<OperationsScreen ops={ops({ data: withWorkflows(signIn) })} onBack={jest.fn()} />);
    expect(screen.getByText("Everything checked is working")).toBeTruthy();
    expect(screen.getByText("1 not monitored")).toBeTruthy();
  });

  test("a stored problem can be acknowledged from the overview", async () => {
    const act = jest.fn(async () => {});
    const data = snapshot({
      incidents: [SLOW_DB],
      shared_status: "available",
      shared: {
        instances: [],
        incidents: [
          { id: "i1", ...SLOW_DB, opened_at: "2026-11-30T17:56:00+00:00", acknowledged_at: null, resolved_at: null },
        ],
      },
    });
    await render(<OperationsScreen ops={ops({ data, act })} onBack={jest.fn()} />);
    expect(screen.getByText("1 problem needs attention")).toBeTruthy();
    expect(screen.getByText("Database, P2, started 4 min ago")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ops-ack-i1"));
    expect(act).not.toHaveBeenCalled(); // a note first: who is on it and what they are doing
    expect(screen.getByTestId("ops-ack-confirm-i1").props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(screen.getByTestId("ops-ack-note-i1"), "Sam is restarting the worker");
    await fireEvent.press(screen.getByTestId("ops-ack-confirm-i1"));
    expect(act).toHaveBeenCalledWith("acknowledge", "i1", "Sam is restarting the worker");
  });

  test("an unsuccessful save keeps the operator's draft and displays the response", async () => {
    const data = snapshot({shared_status:"available", shared:{instances:[], incidents:[{id:"i1", ...SLOW_DB,
      acknowledged_at:null, resolved_at:null}]},controls:{can_acknowledge:true}});
    const act = jest.fn(async () => false);
    await render(<OperationsScreen ops={ops({data,act,notice:{tone:"error",text:"Save failed"}})} onBack={jest.fn()}/>);
    await fireEvent.press(screen.getByTestId("ops-ack-i1"));
    await fireEvent.changeText(screen.getByTestId("ops-ack-note-i1"), "Checking storage");
    await fireEvent.press(screen.getByTestId("ops-ack-confirm-i1"));
    expect(screen.getByText("Save failed")).toBeTruthy();
    expect(screen.getByTestId("ops-ack-note-i1").props.value).toBe("Checking storage");
  });

  test("an acknowledged problem says who acknowledged it and why", async () => {
    const data = snapshot({
      incidents: [SLOW_DB],
      shared_status: "available",
      shared: {
        instances: [],
        incidents: [{ id: "i1", ...SLOW_DB, opened_at: "2026-11-30T17:56:00+00:00", acknowledged_at: "2026-11-30T17:58:00+00:00",
          resolved_at: null, acknowledged_by: "ops@example.com", acknowledged_note: "Sam is on it" }],
      },
    });
    await render(<OperationsScreen ops={ops({ data })} onBack={jest.fn()} />);
    expect(screen.getByTestId("ops-acked-i1")).toBeTruthy();
    expect(screen.getByText("Acknowledged by ops@example.com")).toBeTruthy();
    expect(screen.getByText(/Sam is on it/)).toBeTruthy();
  });

  test("when the server stops answering, the last reading stays on screen and is marked as old", async () => {
    await render(<OperationsScreen ops={ops({ phase: "stale" })} onBack={jest.fn()} />);
    expect(screen.getByText("This page has stopped updating")).toBeTruthy();
    expect(screen.getByText("Current status unknown")).toBeTruthy();
    expect(screen.queryByText("Everything checked is working")).toBeNull();
  });

  test("with no reading at all it says the server cannot be reached", async () => {
    await render(
      <OperationsScreen ops={ops({ phase: "unreachable", data: null, receivedAt: null })} onBack={jest.fn()} />,
    );
    expect(screen.getByText("Can't reach the server")).toBeTruthy();
  });

  test("every section renders", async () => {
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    for (const [tab, text] of [
      ["Incidents", "No open incidents"],
      ["Performance", "Requests by area"],
      ["Infrastructure", "Running version"],
    ]) {
      await fireEvent.press(screen.getByText(tab));
      expect(screen.getByText(text)).toBeTruthy();
    }
  });
});
