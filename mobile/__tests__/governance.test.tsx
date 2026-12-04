/**
 * Admin > Audit and logs (#291, #292, #293): findings stay open until acknowledged with a note; the audit trail's
 * filters reach the server; a row follows to its request and its record's history; a failed load is shown, not
 * hidden; a report runs for a period; trail health shows failures in the open. Backend mocked.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockCalls: { path: string; method: string; body?: any }[] = [];
let mockFindings: any[] = [];
let mockFailAudit: string | null = null;
let mockParams: Record<string, string> = {};

const FINDING = () => ({ id: "f1", severity: "critical", category: "security", rule: "trail_tampered", status: "open",
  title: "Audit trail verification failed", detail: "1 entr(ies) altered.", first_seen: "2026-12-04T08:00:00Z",
  last_seen: "2026-12-04T08:00:00Z", count: 1, emailed: true, evidence: { altered: ["e1"] } });
const ENTRY = { id: "a1", at: "2026-12-04T09:00:00Z", op: "event", event: "cover.reduced", collection: "cover_offers", entity_id: "c1",
  summary: "Cover on TA-9 reduced: R95,000 to R88,000", actor_name: "Ann Agent", actor_role: "dealer", method: "POST",
  path: "/api/submissions/s1/covers", request_id: "req-7", details: { price_was: 95000, price_now: 88000 } };
const UPDATE = { id: "a2", at: "2026-12-04T09:00:01Z", op: "update", event: "cover_offers.update", collection: "cover_offers",
  entity_id: "c1", actor_name: "Ann Agent", request_id: "req-7", changes: { price_zar: [95000, 88000] }, error: "audit entry could not be built: KeyError" };

jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    const method = opts.method || "GET";
    mockCalls.push({ path, method, body: opts.body ? JSON.parse(opts.body) : undefined });
    const [route] = path.split("?");
    if (route === "/api/admin/findings/summary") {
      const open = mockFindings.filter((f) => f.status === "open");
      return { open: open.length, by_severity: { critical: open.length, high: 0, medium: 0, low: 0 }, by_category: {},
        scan: { last_pass_at: "2026-12-04T09:55:00Z", rule_failures: 0, store_failures: 0 }, scan_every_seconds: 300 };
    }
    if (route === "/api/admin/findings") {
      const status = new URLSearchParams(path.split("?")[1] || "").get("status");
      return { items: mockFindings.filter((f) => !status || status === "all" || f.status === status), next_before: null };
    }
    if (route === "/api/admin/findings/f1/acknowledge") {
      mockFindings = mockFindings.map((f) => ({ ...f, status: "acknowledged" }));
      return { finding: mockFindings[0] };
    }
    if (route === "/api/admin/findings/scan") return { new: [], rules_failed: [], emails_queued: 0 };
    if (route === "/api/admin/audit/events") return { groups: [{ group: "Covers", events: [{ event: "cover.reduced", meaning: "An agent reduced their cover" }] }] };
    if (route === "/api/admin/audit") {
      if (mockFailAudit) throw new Error(mockFailAudit);
      return { items: [ENTRY, UPDATE], next_before: null };
    }
    if (route === "/api/admin/system-logs") return { items: [{ id: "l1", at: "2026-12-04T09:00:02Z", level: "ERROR", scope: "kredo", message: "lookup failed", request_id: "req-7" }], next_before: null };
    if (route === "/api/admin/reports") return { reports: [{ name: "activity", title: "Activity summary", description: "Who did what." }, { name: "access", title: "Sign-in and access", description: "Failed sign-ins." }] };
    if (route === "/api/admin/reports/access") return { name: "access", title: "Sign-in and access", description: "", since: "2026-11-27T00:00:00Z", until: "2026-12-04T00:00:00Z",
      generated_at: "2026-12-04T10:00:00Z", sections: [{ title: "Failed sign-ins, by account", columns: ["Account", "Failures"], rows: [["d@example.com", 3]] },
        { title: "Sign-in locks", columns: ["User id", "Locks"], rows: [] }] };
    if (route === "/api/admin/governance/health") return { scope: "this server process, since start", events_lost: 2, events_waiting: 0,
      event_write_failures: 2, events_written_late: 0, degraded_entries: 0, system_log_write_failures: 0, early_log_records_dropped: 0,
      refused_before_audit: { origin_gate: { count: 61, status: 403, last_at: 1796378400, first_at: 1796378000 } },
      integrity: { guard: "failed: InsufficientPrivilegeError", last_seal_at: null, sealed_last_pass: 0, last_verify: null } };
    if (route === "/api/admin/trash") return { items: [], next_before: null };
    throw new Error(`unexpected ${method} ${path}`);
  }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm", role: "admin" } }) }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => mockParams }));
const mockToast = { success: jest.fn(), error: jest.fn(), warning: jest.fn() };
jest.mock("@/src/components/feedback/toast", () => ({ toast: mockToast }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const GovernanceScreen = require("@/src/features/governance/GovernanceScreen").default;
const queryOf = (route: string) => {
  const call = [...mockCalls].reverse().find((c) => c.path.split("?")[0] === route);
  return new URLSearchParams(call?.path.split("?")[1] || "");
};

describe("Audit and logs", () => {
  beforeEach(() => {
    mockCalls.length = 0;
    mockFindings = [FINDING()];
    mockFailAudit = null;
    mockParams = {};
    jest.clearAllMocks();
  });

  test("a finding is shown open, needs a note, and is acknowledged with it", async () => {
    await render(<GovernanceScreen />);
    expect(await screen.findByText("Audit trail verification failed")).toBeTruthy();
    expect(screen.getByTestId("findings-open-critical")).toHaveTextContent(/1 critical/);
    expect(screen.getByTestId("findings-last-scan")).toHaveTextContent(/Last scan .* every 5 min/);
    expect(queryOf("/api/admin/findings").get("status")).toBe("open");

    await fireEvent.press(screen.getByTestId("finding-toggle-f1"));
    await fireEvent.press(screen.getByTestId("finding-ack-f1"));  // no note yet
    expect(mockToast.warning).toHaveBeenCalledWith("Add a note", expect.any(String));
    expect(mockCalls.some((c) => c.path.endsWith("/acknowledge"))).toBe(false);

    await fireEvent.changeText(screen.getByTestId("finding-note-f1"), "Restored from last night's backup");
    await fireEvent.press(screen.getByTestId("finding-ack-f1"));
    await waitFor(() => expect(mockCalls.find((c) => c.path.endsWith("/f1/acknowledge"))?.body).toEqual({ note: "Restored from last night's backup" }));
    await waitFor(() => expect(screen.getByText("Nothing open")).toBeTruthy());
    expect(screen.getByTestId("findings-open-critical")).toHaveTextContent(/0 critical/);
  });

  test("the audit trail sends its filters, reads a named action plainly and shows an update before and after", async () => {
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-audit"));
    expect(await screen.findByText("Cover on TA-9 reduced: R95,000 to R88,000")).toBeTruthy();
    expect(screen.getByTestId("audit-error-a2")).toBeTruthy();  // an entry the trail could not build is marked, not hidden

    await fireEvent.press(screen.getByTestId("audit-group-Covers"));
    await fireEvent.press(await screen.findByTestId("audit-event-cover.reduced"));
    await fireEvent.changeText(screen.getByTestId("audit-dealership"), "DA");
    await fireEvent.press(screen.getByTestId("audit-apply"));
    await fireEvent.press(screen.getByTestId("audit-errors-only"));
    await waitFor(() => {
      const q = queryOf("/api/admin/audit");
      expect([q.get("event"), q.get("dealership_id"), q.get("errors_only")]).toEqual(["cover.reduced", "DA", "true"]);
      expect(q.get("since")).toBeTruthy();  // the default period, 7 days
    });

    await fireEvent.press(screen.getByTestId("audit-toggle-a2"));
    expect(screen.getByTestId("audit-changes")).toHaveTextContent(/price_zar.*95000.*88000/);
  });

  test("a row follows to everything its request did, to its record's history, and to its log lines", async () => {
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-audit"));
    await fireEvent.press(await screen.findByTestId("audit-toggle-a1"));
    await fireEvent.press(screen.getByTestId("audit-request-a1"));
    await waitFor(() => expect(queryOf("/api/admin/audit").get("request_id")).toBe("req-7"));
    expect(queryOf("/api/admin/audit").get("since")).toBeNull();  // a followed trail is not cut off by the period
    expect(screen.getByTestId("audit-linked")).toHaveTextContent(/everything one request did \(req-7\)/);

    await fireEvent.press(await screen.findByTestId("audit-toggle-a1"));
    await fireEvent.press(screen.getByTestId("audit-history-a1"));
    await waitFor(() => expect([queryOf("/api/admin/audit").get("collection"), queryOf("/api/admin/audit").get("entity_id")]).toEqual(["cover_offers", "c1"]));

    await fireEvent.press(await screen.findByTestId("audit-toggle-a1"));
    await fireEvent.press(screen.getByTestId("audit-logs-a1"));
    expect(await screen.findByText("lookup failed")).toBeTruthy();
    expect(queryOf("/api/admin/system-logs").get("request_id")).toBe("req-7");
  });

  test("a link from a submission opens that record's history", async () => {
    mockParams = { tab: "audit", collection: "submissions", entity_id: "s1" };
    await render(<GovernanceScreen />);
    await waitFor(() => expect([queryOf("/api/admin/audit").get("collection"), queryOf("/api/admin/audit").get("entity_id")]).toEqual(["submissions", "s1"]));
    expect(screen.getByTestId("audit-linked")).toHaveTextContent(/the history of submissions s1/);
  });

  test("a list that fails to load says so", async () => {
    mockFailAudit = "The database is not answering";
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-audit"));
    expect(await screen.findByText("The database is not answering")).toBeTruthy();
    expect(screen.queryByText("Nothing recorded for these filters")).toBeNull();  // an error is not dressed up as "nothing"
  });

  test("a report runs for the chosen period and shows its sections", async () => {
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-reports"));
    await fireEvent.press(await screen.findByTestId("report-name-access"));
    await fireEvent.press(screen.getByTestId("report-range-30d"));
    await fireEvent.press(screen.getByTestId("report-run"));
    expect(await screen.findByText("d@example.com")).toBeTruthy();
    expect(queryOf("/api/admin/reports/access").get("since")).toBeTruthy();
    expect(screen.getByText("Nothing in this period.")).toBeTruthy();  // the empty section still shows
  });

  test("trail health shows what is wrong in the open", async () => {
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-health"));
    expect(await screen.findByTestId("health-guard")).toHaveTextContent(/Not append-only: failed: InsufficientPrivilegeError/);
    expect(screen.getByTestId("health-verified")).toHaveTextContent(/Not verified since this server started/);
    expect(screen.getByTestId("health-events_lost")).toHaveTextContent(/Audit events lost\s*2/);
    expect(screen.getByTestId("health-refused-origin_gate")).toHaveTextContent(/Origin gate \(HTTP 403\)61/);
  });
});
