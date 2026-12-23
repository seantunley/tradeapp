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
let mockCoverage: any = null;
let mockScan: any = { new: [], rules_failed: [], emails_queued: 0 };
let mockFailHealth: string | null = null;
let mockExport: any = { raw: "at,event\n2026-12-04T09:00:00Z,cover.reduced\n" };
const HEALTH = () => ({ scope: "this server process, since start", events_lost: 2, events_waiting: 0,
  event_write_failures: 2, events_written_late: 0, degraded_entries: 0, system_log_write_failures: 0, early_log_records_dropped: 0,
  refused_before_audit: { origin_gate: { count: 61, status: 403, last_at: 1796378400, first_at: 1796378000 } },
  integrity: { guard: "failed: InsufficientPrivilegeError", last_seal_at: null, sealed_last_pass: 0, last_verify: null } });
let mockHealth: any = HEALTH();
let mockManualPass = false;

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
        scan: { last_pass_at: "2026-12-04T09:55:00Z", rule_failures: 0, store_failures: 0 }, scan_every_seconds: 300, coverage: mockCoverage };
    }
    if (route === "/api/admin/findings") {
      const status = new URLSearchParams(path.split("?")[1] || "").get("status");
      return { items: mockFindings.filter((f) => !status || status === "all" || f.status === status), next_before: null };
    }
    if (route === "/api/admin/findings/f1/acknowledge") {
      mockFindings = mockFindings.map((f) => ({ ...f, status: "acknowledged" }));
      return { finding: mockFindings[0] };
    }
    if (route === "/api/admin/findings/scan") return mockScan;
    if (route === "/api/admin/audit/export.csv") return mockExport;
    if (route === "/api/admin/audit/verify") return mockManualPass ? { status: "ok", ok: true, checked: 12 }
      : { status: "incomplete", ok: false, checked: 12, problems: ["3 entries are overdue for a seal"] };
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
    if (route === "/api/admin/governance/health") {
      if (mockFailHealth) throw new Error(mockFailHealth);
      return mockHealth;
    }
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
    mockCoverage = null;
    mockScan = { new: [], rules_failed: [], emails_queued: 0 };
    mockFailHealth = null;
    mockHealth = HEALTH();
    mockManualPass = false;
    mockExport = { raw: "at,event\n2026-12-04T09:00:00Z,cover.reduced\n" };
    jest.clearAllMocks();
  });

  test("clearing a Security NOC link returns the register to open findings", async () => {
    mockParams = { tab: "findings", rule: "trail_tampered", seen: String(Date.parse(FINDING().first_seen) / 1000) };
    await render(<GovernanceScreen />);
    expect(await screen.findByText("Matches NOC time")).toBeTruthy();
    const readings = () => mockCalls.filter(c => c.path.startsWith("/api/admin/findings?")).map(c => c.path);
    expect(readings().some(p => p.includes("rule=trail_tampered") && p.includes("status=all"))).toBe(true);
    await fireEvent.press(screen.getByText("Clear rule filter"));
    await waitFor(() => expect(readings().some(p => !p.includes("rule=") && p.includes("status=open"))).toBe(true));
    expect(screen.queryByText("Matches NOC time")).toBeNull();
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

  test.each([["audit", "audit", "/api/admin/audit", "Cover on TA-9 reduced: R95,000 to R88,000"], ["system", "logs", "/api/admin/system-logs", "lookup failed"]])(
    "a mistyped date in %s is marked, and nothing is read or exported until it is real or blank", async (page, tab, route, row) => {
      const platform = require("react-native").Platform;
      const was = Object.getOwnPropertyDescriptor(platform, "OS")!;
      Object.defineProperty(platform, "OS", { configurable: true, value: "web" });  // the export is offered on the web
      try {
        const reads = () => mockCalls.filter((c) => c.path.split("?")[0] === route).length;
        await render(<GovernanceScreen />);
        await fireEvent.press(screen.getByTestId("governance-tab-" + page));
        await screen.findByText(row);
        await fireEvent.press(screen.getByTestId(tab + "-range-custom"));
        await screen.findByText(row);  // both dates blank: everything
        const before = reads();
        await fireEvent.changeText(screen.getByTestId(tab + "-range-from"), "2026-13-40");
        expect(await screen.findByTestId(tab + "-range-problem")).toHaveTextContent(/^From needs a real date/);
        expect(screen.queryByText(row)).toBeNull();
        expect(screen.queryByText(/for these filters/)).toBeNull();  // not "nothing recorded" either
        expect(screen.getByTestId(tab + "-export")).toBeDisabled();
        await fireEvent.press(screen.getByTestId(tab + "-refresh"));
        expect(reads()).toBe(before);
        await fireEvent.changeText(screen.getByTestId(tab + "-range-from"), "2026-12-04");
        expect(await screen.findByText(row)).toBeTruthy();
        expect(queryOf(route).get("since")).toBe("2026-12-03T22:00:00.000Z");
        expect(screen.queryByTestId(tab + "-range-problem")).toBeNull();
        expect(screen.getByTestId(tab + "-export")).toBeEnabled();
      } finally {
        Object.defineProperty(platform, "OS", was);
      }
    });

  test("a report is not run for a mistyped date", async () => {
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-reports"));
    await fireEvent.press(await screen.findByTestId("report-name-access"));
    await fireEvent.press(screen.getByTestId("report-range-custom"));
    await fireEvent.changeText(screen.getByTestId("report-range-to"), "4 Dec");
    expect(screen.getByTestId("report-range-problem")).toHaveTextContent(/^To needs a real date/);
    expect(screen.getByTestId("report-run")).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("report-range-to"), "");
    expect(screen.getByTestId("report-run")).toBeEnabled();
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
    expect(screen.queryByText(/Only the daily comparison/)).toBeNull();
    expect(screen.getByTestId("health-events_lost")).toHaveTextContent(/Audit events lost\s*2/);
    expect(screen.getByTestId("health-refused-origin_gate")).toHaveTextContent(/Origin gate \(HTTP 403\)61/);
  });

  test("manual success leaves the incomplete daily comparison visible", async () => {
    mockHealth.integrity.external_anchor = "store unavailable or retention unconfirmed";
    mockHealth.integrity.last_verify = { status: "incomplete", ok: false, at: new Date().toISOString(), checked: 12 };
    mockManualPass = true;
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-health"));
    expect(await screen.findByText(/Only the daily comparison/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("health-verify"));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith("Manual audit check passed", "12 seals checked."));
    expect(screen.getByTestId("health-verified")).toHaveTextContent(/Last verification incomplete/);
  });

  test("a scan that was not complete, or did not start, says so; an e-mail that was only queued is not called sent", async () => {
    mockCoverage = { at: "2026-12-04T09:55:00Z", complete: false, failed: ["privilege_changes"], behind: ["errors"], capped: [], notices_owed: 2 };
    mockFindings = [{ ...FINDING(), notice_state: "queued" }];
    await render(<GovernanceScreen />);
    expect(await screen.findByText(/these checks failed and did not run: privilege changes/)).toBeTruthy();
    expect(screen.getByText(/still catching up on older events: errors/)).toBeTruthy();
    expect(screen.getByText(/2 serious finding\(s\) have not been e-mailed to anyone yet/)).toBeTruthy();
    expect(screen.getByText(/e-mail to admins queued/)).toBeTruthy();
    expect(screen.queryByText(/· e-mailed to admins$/)).toBeNull();

    mockScan = { skipped: "another scan pass is running", new: [] };
    await fireEvent.press(screen.getByTestId("findings-scan-now"));
    await waitFor(() => expect(mockToast.warning).toHaveBeenCalledWith("A scan is already running", expect.any(String)));
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  test("trail health tells zero, unknown, incomplete and out of date apart", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { verification } = require("@/src/features/governance/HealthPanel");
    const at = "2026-12-04T08:00:00Z";
    const now = new Date("2026-12-04T10:00:00Z").getTime();
    expect(verification(null, now).label).toMatch(/Not verified/);
    expect(verification({ status: "ok", ok: true, at }, now)).toEqual({ label: "Last verification passed", tone: "ok" });
    expect(verification({ status: "incomplete", ok: false, at }, now)).toEqual({ label: "Last verification incomplete", tone: "warn" });
    expect(verification({ status: "failed", ok: false, at }, now).tone).toBe("danger");
    expect(verification({ status: "ok", ok: true, at: "2026-12-01T08:00:00Z" }, now).label).toMatch(/out of date/);  // days old: not a pass
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { sealing } = require("@/src/features/governance/HealthPanel");
    const sealed = (minutesAgo: number, extra: any = {}) => sealing({ sealing: "running", seal_every_seconds: 60,
      last_seal_at: new Date(now - minutesAgo * 60000).toISOString(), ...extra }, now);
    expect(sealed(1)).toEqual({ label: "Last sealing pass 1 min ago", tone: "ok" });       // when it last ran, not "is running"
    expect(sealed(30).tone).toBe("warn");                                                 // late against its own interval
    expect(sealed(300, { economy_mode: true })).toEqual({ label: "Last sealing pass 5 hours ago (economy mode: runs after activity)", tone: "neutral" });
    expect(sealing({ sealing: "running", last_seal_at: null }, now).label).toMatch(/No sealing pass yet/);
    expect(sealing({ sealing: "stopped: 2 seal(s) were removed", last_seal_at: at }, now).tone).toBe("danger");

    mockHealth = { scope: "this server process, since start", events_lost: 0,   // the other counters are absent: not zero
      integrity: { guard: "installed", sealing: "running", keyed: false, app_role_can_remove_guard: true, last_seal_at: at, sealed_last_pass: 3,
        seal_every_seconds: 60, in_production: true, production_gaps: ["AUDIT_SEAL_KEY is not set: seals are plain digests"],
        last_verify: { status: "incomplete", ok: false, at, checked: 12, unsealed_overdue: 3, problems: ["3 entries are overdue for a seal"],
          head: { anchor: "12:" + "a".repeat(64) } } } };
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-health"));
    expect(await screen.findByTestId("health-verified")).toHaveTextContent(/Last verification incomplete/);
    expect(screen.getByTestId("health-problems")).toHaveTextContent(/3 entries are overdue for a seal/);
    expect(screen.getByTestId("health-keyed")).toHaveTextContent(/not signed with a key/);
    expect(screen.getByTestId("health-sealing")).toHaveTextContent(/Last sealing pass/);     // a time, never a bare "running"
    expect(screen.queryByText(/Sealing is running/)).toBeNull();
    expect(screen.getByTestId("health-production-gaps")).toHaveTextContent(/Not yet protected as production needs:.*AUDIT_SEAL_KEY is not set/);
    expect(screen.getByText(/What this server reported at /)).toBeTruthy();                 // whose answer, and when
    expect(screen.getByTestId("health-events_lost")).toHaveTextContent(/Audit events lost\s*0/);
    expect(screen.getByTestId("health-degraded_entries")).toHaveTextContent(/unknown/);   // never shown as 0
    expect(screen.getByTestId("health-refused-unknown")).toBeTruthy();
    expect(screen.getByText(new RegExp("12:" + "a".repeat(64)))).toBeTruthy();

    // "Verify now" reports an incomplete check as a warning, never as verified
    await fireEvent.press(screen.getByTestId("health-verify"));
    await waitFor(() => expect(mockToast.warning).toHaveBeenCalledWith("Verification incomplete", "3 entries are overdue for a seal"));
    expect(mockToast.success).not.toHaveBeenCalled();

    // an anchor that isn't one is not sent
    await fireEvent.changeText(screen.getByTestId("health-anchor"), "not an anchor");
    await fireEvent.press(screen.getByTestId("health-verify-anchor"));
    expect(mockToast.warning).toHaveBeenCalledWith("That is not an anchor", expect.any(String));
    await fireEvent.changeText(screen.getByTestId("health-anchor"), "12:" + "a".repeat(64));
    await fireEvent.press(screen.getByTestId("health-verify-anchor"));
    await waitFor(() => expect(queryOf("/api/admin/audit/verify").get("anchor")).toBe("12:" + "a".repeat(64)));

    // a refresh that fails keeps what was loaded, and says it is from earlier
    mockFailHealth = "The server is not answering.";
    await fireEvent.press(screen.getByTestId("health-refresh"));
    expect(await screen.findByText(/Couldn't refresh: The server is not answering\. What is shown below was loaded at .* and may be out of date\./)).toBeTruthy();
    expect(screen.getByTestId("health-verified")).toHaveTextContent(/Last verification incomplete/);
  });

  test("a load that fails before anything was loaded shows unknown, not healthy zeros", async () => {
    mockFailHealth = "The server is not answering.";
    await render(<GovernanceScreen />);
    await fireEvent.press(screen.getByTestId("governance-tab-health"));
    expect(await screen.findByText("The server is not answering.")).toBeTruthy();
    expect(screen.getByTestId("health-integrity-unknown")).toBeTruthy();
    expect(screen.getByTestId("health-events_lost")).toHaveTextContent(/unknown/);
    expect(screen.queryByTestId("health-guard")).toBeNull();
  });

  test("on a phone an export asks the server for nothing, so no export is recorded that never happened", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { downloadCsv, canDownload } = require("@/src/features/governance/data");
    expect(canDownload()).toBe(false);  // the test device is a phone
    expect(await downloadCsv("/api/admin/audit/export.csv", { event: "cover.reduced" }, "tradeapp-audit.csv")).toBe(false);
    expect(mockCalls.some((c) => c.path.includes("export.csv"))).toBe(false);
  });

  test("in the browser an export that comes back empty is an error, and a good one is saved", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Platform } = require("react-native");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { downloadCsv } = require("@/src/features/governance/data");
    const realOS = Platform.OS;
    const g = globalThis as any;
    const saved: { href?: string; download?: string; clicked?: boolean } = {};
    const realDocument = g.document, realCreate = g.URL.createObjectURL, realRevoke = g.URL.revokeObjectURL;
    Platform.OS = "web";
    g.document = { createElement: () => ({ click() { saved.clicked = true; }, remove() {}, set href(v: string) { saved.href = v; }, set download(v: string) { saved.download = v; } }),
      body: { appendChild() {} } };
    g.URL.createObjectURL = () => "blob:1";
    g.URL.revokeObjectURL = () => {};
    try {
      for (const empty of [null, {}, { raw: "   " }, { detail: "Not a CSV" }]) {
        mockExport = empty;
        await expect(downloadCsv("/api/admin/audit/export.csv", {}, "tradeapp-audit.csv")).rejects.toThrow("came back empty");
      }
      expect(saved.clicked).toBeUndefined();
      mockExport = { raw: "at,event\n2026-12-04T09:00:00Z,cover.reduced\n" };
      expect(await downloadCsv("/api/admin/audit/export.csv", { event: "cover.reduced" }, "tradeapp-audit.csv")).toBe(true);
      expect(saved).toEqual({ href: "blob:1", download: "tradeapp-audit.csv", clicked: true });
    } finally {
      Platform.OS = realOS;
      g.document = realDocument;
      g.URL.createObjectURL = realCreate;
      g.URL.revokeObjectURL = realRevoke;
    }
  });
});
