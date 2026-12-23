/**
 * Operations console, fixing from the console (#96): kill switches pulled and released with a reason, Railway links
 * for restarting or rolling back, stopping the exact statement the operator saw, and blocking an address. A refusal
 * from the server is shown and the form stays open. An operator whose last passkey or code is too old gets the same
 * buttons, here and on every operations screen with a form, and is asked for it in place (#1499).
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";

const mockApiFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
let mockFresh = false; // has this session just used its passkey or code?
jest.mock("@/src/features/profile/StepUpPrompt", () => {
  const { Pressable } = require("react-native");
  return function MockStepUpPrompt({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
    return <>
      <Pressable testID="check-done" onPress={() => { mockFresh = true; require("@/src/context/authGeneration").bumpAuthGeneration(); onDone(); }} />
      <Pressable testID="check-cancel" onPress={onCancel} />
    </>;
  };
});

const { ControlsView } = require("@/src/features/operations/views/ControlsView");
const { DatabaseView } = require("@/src/features/operations/views/DatabaseView");
const { IncidentsView } = require("@/src/features/operations/views/IncidentsView");
const { OwnershipView } = require("@/src/features/operations/views/OwnershipView");
const { ThresholdsView } = require("@/src/features/operations/views/ThresholdsView");
const { DEFAULT_THRESHOLDS } = require("@/src/features/operations/noc/thresholds");
const { DesktopConsole } = require("@/src/features/operations/ui");
const { useOperationsData } = require("@/src/features/operations/useOperationsData");

const REMEDIATION = {
  switches: [
    { name: "live_listings", label: "Live listing searches", effect: "Stops reading the listing sites.",
      setting: "LIVE_LISTINGS_ENABLED", engaged: false },
    { name: "threat_enforce", label: "Threat detection enforcement", effect: "Records only.",
      setting: "THREAT_DETECTION_MODE", engaged: true, by: "sam@example.com", at: "2026-12-16T10:00:00+00:00",
      reason: "False positives" },
  ],
  operators: [{ id: "adm", email: "admin@example.com" }],
  railway: { service: "https://railway.com/project/p/service/s", deployments: "https://railway.com/project/p/service/s/deployments",
    settings: "https://railway.com/project/p/service/s/settings", environment: "development" },
  can_act: true,
  act_needs: null,
};
const DATABASE = {
  connections: { by_state: { active: 2 }, total: 2, max: 10, pool: null }, running: [
    { pid: 4242, state: "active", wait_event_type: null, wait_event: null, seconds: 600,
      query: { operation: "SELECT", id: "abc123def456" }, execution: "0f1e2d3c4b5a6978" }],
  waiting_locks: 0, cache_hit_ratio: 0.99, deadlocks: 0, commits: 1, rollbacks: 0, temp_bytes: 0, tables: [],
  replication: { status: "none_visible", replicas: [] }, instance_disk: { used_bytes: null, total_bytes: null },
  size: { bytes: 1, limit_bytes: null }, migration: { status: "verified" }, complete: true,
};
const posts = () => mockApiFetch.mock.calls.filter(([, o]) => o?.method === "POST");

describe("Fixing from the console", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(async (path: string) =>
      path === "/api/operations/remediation" ? REMEDIATION : path === "/api/operations/database" ? DATABASE : { ok: true });
  });

  test("a kill switch is pulled only with a reason, and a pulled one says who and why", async () => {
    await render(<ControlsView openView={() => {}} />);
    expect(await screen.findByText(/Pulled by sam@example.com.*False positives/)).toBeTruthy();
    expect(screen.getByText("Released: LIVE_LISTINGS_ENABLED decides.")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ops-switch-open-live_listings"));
    await fireEvent.press(screen.getByTestId("ops-switch-live_listings-go-0"));
    expect(posts()).toHaveLength(0);
    await fireEvent.changeText(screen.getByTestId("ops-switch-live_listings-reason"), "Site refuses our reads");
    await fireEvent.press(screen.getByTestId("ops-switch-live_listings-go-0"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [path, options] = posts()[0];
    expect(path).toBe("/api/operations/switches/live_listings");
    expect(JSON.parse(options.body)).toEqual({ engage: true, reason: "Site refuses our reads" });
  });

  test("restart and roll back open Railway, and a refusal keeps the form open", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true as never);
    await render(<ControlsView openView={() => {}} />);
    await fireEvent.press(await screen.findByTestId("ops-railway-deployments"));
    expect(open).toHaveBeenCalledWith(REMEDIATION.railway.deployments);
    mockApiFetch.mockImplementation(async (path: string, o?: any) => {
      if (o?.method === "POST") throw Object.assign(new Error("x"), { status: 409, data: { detail: "Already released. Reload and check." } });
      return REMEDIATION;
    });
    await fireEvent.press(screen.getByTestId("ops-switch-open-threat_enforce"));
    await fireEvent.changeText(screen.getByTestId("ops-switch-threat_enforce-reason"), "Rules tuned");
    await fireEvent.press(screen.getByTestId("ops-switch-threat_enforce-go-0"));
    expect(await screen.findByText("Already released. Reload and check.")).toBeTruthy();
    expect(screen.getByTestId("ops-switch-threat_enforce-reason")).toBeTruthy();
  });

  test("stopping a query names the statement the operator saw", async () => {
    await render(<DatabaseView />);
    await fireEvent.press(await screen.findByTestId("db-stop-4242"));
    await fireEvent.changeText(screen.getByTestId("db-stop-4242-reason"), "Report holding locks");
    await fireEvent.press(screen.getByTestId("db-stop-4242-go-1"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [path, options] = posts()[0];
    expect(path).toBe("/api/operations/queries/4242/stop");
    expect(JSON.parse(options.body)).toEqual({ mode: "terminate", execution_id: "0f1e2d3c4b5a6978", reason: "Report holding locks" });
  });

  test("a later run on the same pid never inherits the open stop form", async () => {
    const { OperationsRefresh } = require("@/src/features/operations/economy");
    const later = { ...DATABASE, running: [{ ...DATABASE.running[0], execution: "a1b2c3d4e5f60718" }] };
    const view = (revision: number) => (
      <OperationsRefresh.Provider value={{ revision, refresh: () => {} }}><DatabaseView /></OperationsRefresh.Provider>);
    const { rerender } = await render(view(0));
    await fireEvent.press(await screen.findByTestId("db-stop-4242"));
    await fireEvent.changeText(screen.getByTestId("db-stop-4242-reason"), "Report holding locks");
    mockApiFetch.mockImplementation(async (path: string) =>
      path === "/api/operations/remediation" ? REMEDIATION : path === "/api/operations/database" ? later : { ok: true });
    await rerender(view(1));
    await screen.findByTestId("db-stop-4242-moved");
    expect(screen.queryByTestId("db-stop-4242-reason")).toBeNull();
    expect(screen.queryByTestId("db-stop-4242-go-0")).toBeNull();
    expect(screen.queryByTestId("db-stop-4242-go-1")).toBeNull();
    expect(posts()).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("db-stop-4242"));
    expect(screen.getByTestId("db-stop-4242-reason").props.value ?? "").toBe("");
    await fireEvent.changeText(screen.getByTestId("db-stop-4242-reason"), "The new one is stuck too");
    await fireEvent.press(screen.getByTestId("db-stop-4242-go-0"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][1].body)).toEqual(
      { mode: "cancel", execution_id: "a1b2c3d4e5f60718", reason: "The new one is stuck too" });
  });

  test("without operator access there is no button, and the screen says why", async () => {
    mockApiFetch.mockImplementation(async (path: string) => path === "/api/operations/remediation"
      ? { ...REMEDIATION, can_act: false, act_needs: "operator" } : DATABASE);
    const database = await render(<DatabaseView />);
    await screen.findByText(/statement abc123def456/);
    expect(await screen.findByText(/^Operator access required/)).toBeTruthy();
    expect(screen.queryByTestId("db-stop-4242")).toBeNull();
    await database.unmount();
    await render(<ControlsView openView={() => {}} />);
    expect(await screen.findByText(/^Operator access required/)).toBeTruthy();
    expect(screen.queryByTestId("ops-switch-open-live_listings")).toBeNull();
  });
});

const OWNERSHIP = {
  calendar: { weekdays: { start: "08:00", end: "17:00" }, saturday: null, sunday: null, closed_dates: [] },
  revision: 2, is_open: true, next_open: "2026-12-21T06:00:00Z", as_of: "2026-12-20T19:00:00Z", scheduled: 0,
  processing: 0, overdue: 0, reorders_today: 0, average_minutes: null, success_percent: null,
};
const SNAPSHOT = { observed_at: "2026-12-20T08:00:00Z", incidents: [], services: [], jobs: [], instance: { id: "now" },
  controls: { can_acknowledge: true }, shared_status: "available",
  shared: { incidents: [], instances: [{ id: "old-1", stale: true }, { id: "old-2", stale: true }] } };
function Incidents() {
  const ops = useOperationsData(true);
  return <>{ops.prompt}<IncidentsView ops={ops} issues={[]} onOpenView={() => {}} /></>;
}
const thresholds = (desktop: boolean) => ({
  view: <DesktopConsole.Provider value={desktop}><ThresholdsView /></DesktopConsole.Provider>,
  path: "/api/operations/thresholds", reason: "th-reason", go: "th-save", done: /^Saved: 1 measure changed/,
  open: async () => { await fireEvent.changeText(await screen.findByTestId("th-api_p95_ms-warn"), "400"); },
});
const SCREENS: Record<string, { view: React.ReactElement; path: string; reason: string; go: string; done: RegExp | null; open: () => Promise<void> }> = {
  Controls: { view: <ControlsView openView={() => {}} />, path: "/api/operations/switches/live_listings", done: null,
    reason: "ops-switch-live_listings-reason", go: "ops-switch-live_listings-go-0",
    open: async () => { await fireEvent.press(await screen.findByTestId("ops-switch-open-live_listings")); } },
  Database: { view: <DatabaseView />, path: "/api/operations/queries/4242/stop", done: null,
    reason: "db-stop-4242-reason", go: "db-stop-4242-go-0",
    open: async () => { await fireEvent.press(await screen.findByTestId("db-stop-4242")); } },
  "Thresholds on a phone": thresholds(false),
  "Thresholds on a desktop": thresholds(true),
  "Ownership History": { view: <OwnershipView />, path: "/api/operations/ownership", done: /^Service hours saved/,
    reason: "own-reason", go: "own-save", open: async () => {
      await fireEvent.press(await screen.findByText("Edit schedule"));
      await fireEvent.changeText(screen.getByLabelText("Closed dates"), "2026-12-25");
    } },
  Incidents: { view: <Incidents />, path: "/api/operations/incidents/retire-stopped", done: /^2 stopped servers retired/,
    reason: "ops-retire-all-reason", go: "ops-retire-all", open: async () => { await screen.findByTestId("ops-retire-all"); } },
};

describe.each(Object.keys(SCREENS))("%s, with a passkey or code over 10 minutes old", (name) => {
  const { view, path, reason, go, done, open } = SCREENS[name];
  const sent = () => mockApiFetch.mock.calls.filter(([p, o]) => p === path && ["POST", "PATCH"].includes(o?.method));

  beforeEach(() => {
    mockFresh = false;
    const needs = () => (mockFresh ? null : "mfa");
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(async (p: string, o?: any) => {
      if (p === "/api/auth/mfa") return { totp: true, passkeys: 0, recent: mockFresh };
      if (["POST", "PATCH"].includes(o?.method)) {
        // As these routes answer (core/ops_operator): the request for a check is inside `detail`.
        if (!mockFresh) throw Object.assign(new Error("x"), { status: 403, data: { detail: { step_up: "mfa", message: "Sign in" } } });
        return { ok: true, retired: 2 };
      }
      if (p === "/api/operations/remediation") return { ...REMEDIATION, can_act: mockFresh, act_needs: needs() };
      if (p === "/api/operations/database") return DATABASE;
      if (p.startsWith("/api/operations/thresholds"))
        return { thresholds: DEFAULT_THRESHOLDS, revision: 3, can_change: mockFresh, change_needs: needs() };
      if (p === "/api/operations/ownership") return { ...OWNERSHIP, can_change: mockFresh, change_needs: needs() };
      if (p === "/api/operations/ownership/unresolved") // the orders to sort out, on the same page
        return { orders: [], reports: [], can_change: mockFresh, change_needs: needs() };
      if (p.startsWith("/api/operations/snapshot")) return SNAPSHOT;
      return { points: [] };
    });
  });

  test("the change is offered, the check is taken in place and the change is sent once more", async () => {
    const { authGeneration } = require("@/src/context/authGeneration");
    const before = authGeneration();
    const { unmount } = await render(view);
    await open();
    await fireEvent.changeText(screen.getByTestId(reason), "A good reason");
    await fireEvent.press(screen.getByTestId(go));
    await fireEvent.press(await screen.findByTestId("check-done"));
    await waitFor(() => expect(sent()).toHaveLength(2));
    if (done) expect(await screen.findByText(done)).toBeTruthy();
    else await waitFor(() => expect(screen.queryByTestId(reason)).toBeNull()); // the form closes
    expect(sent().map(([, o]) => o.generation)).toEqual([before, before + 1]);
    expect(JSON.parse(sent()[1][1].body)).toEqual(JSON.parse(sent()[0][1].body));
    expect(JSON.parse(sent()[1][1].body).reason).toBe("A good reason");
    await unmount();
  });

  test("cancelling the check changes nothing and keeps what was typed", async () => {
    const { unmount } = await render(view);
    await open();
    await fireEvent.changeText(screen.getByTestId(reason), "A good reason");
    await fireEvent.press(screen.getByTestId(go));
    await fireEvent.press(await screen.findByTestId("check-cancel"));
    await waitFor(() => expect(screen.queryByTestId("check-cancel")).toBeNull());
    expect(sent()).toHaveLength(1); // the refused one
    expect(screen.getByTestId(reason).props.value).toBe("A good reason");
    await waitFor(() => expect(screen.getByTestId(go).props.accessibilityState?.disabled).toBeFalsy());
    await unmount();
  });
});
