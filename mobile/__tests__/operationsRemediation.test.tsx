/**
 * Operations console, fixing from the console (#96): kill switches pulled and released with a reason, Railway links
 * for restarting or rolling back, stopping the exact statement the operator saw, and blocking an address. A refusal
 * from the server is shown and the form stays open.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";

const mockApiFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));

const { ControlsView } = require("@/src/features/operations/views/ControlsView");
const { DatabaseView } = require("@/src/features/operations/views/DatabaseView");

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

  test("no stop button without operator access", async () => {
    mockApiFetch.mockImplementation(async (path: string) => path === "/api/operations/remediation"
      ? { ...REMEDIATION, can_act: false, act_needs: "mfa" } : DATABASE);
    await render(<DatabaseView />);
    await screen.findByText(/statement abc123def456/);
    expect(screen.queryByTestId("db-stop-4242")).toBeNull();
  });
});
