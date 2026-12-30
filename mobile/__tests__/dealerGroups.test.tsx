/**
 * Dealer groups in the app: a group manager switches between All and each dealership, every request carries the
 * choice, a new car in "All" view must name its dealership, and admins manage groups from the User Manager.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";

const mockUser: { current: any } = { current: null };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser.current }) }));
jest.mock("@/src/utils/storage", () => ({
  storage: {
    getItem: async (_k: string, fallback: unknown) => fallback,
    setItem: async () => true,
    secureGet: async () => "tok",
  },
}));

const api = require("@/src/api");
const { DealershipSwitcher, dealershipForNewRecord, SubmitDealershipPicker } = require("@/src/features/groups/DealershipSwitcher");

const GROUP_USER = {
  id: "u1", email: "m@group.example", role: "dealer", dealership_id: "DA", dealership_ids: ["DA", "DB"],
  dealer_group: { id: "g1", name: "North", dealerships: [{ id: "DA", name: "A Motors" }, { id: "DB", name: "B Motors" }] },
};

describe("dealer groups", () => {
  beforeEach(() => {
    api.setActingDealership(null);
    (global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => "{}" }));
  });

  test("a group manager starts on All, switches dealership, and every request says which", async () => {
    mockUser.current = GROUP_USER;
    await render(<DealershipSwitcher />);
    await waitFor(() => expect(api.getActingDealership()).toBe("all"));
    fireEvent.press(screen.getByTestId("dealership-chip-DB"));
    expect(api.getActingDealership()).toBe("DB");
    await api.apiFetch("/api/submissions/my");
    const headers = ((global as any).fetch as jest.Mock).mock.calls[0][1] as any;
    expect(headers.headers["X-Dealership-Id"]).toBe("DB");
  });

  test("other users see no switcher and send no dealership", async () => {
    mockUser.current = { id: "u2", email: "d@x.example", role: "dealer", dealership_id: "DC" };
    await render(<DealershipSwitcher />);
    expect(screen.queryByTestId("dealership-switcher")).toBeNull();
    expect(api.getActingDealership()).toBeNull();
  });

  test("in All view a new car must name its dealership", async () => {
    mockUser.current = GROUP_USER;
    api.setActingDealership("all");
    expect(dealershipForNewRecord()).toBeNull();
    await render(<SubmitDealershipPicker />);
    fireEvent.press(screen.getByTestId("submit-for-DB"));
    expect(dealershipForNewRecord()).toEqual({ "X-Dealership-Id": "DB" });
    api.setActingDealership("DA");
    expect(dealershipForNewRecord()).toEqual({});
  });
});

describe("User Manager: dealer groups panel", () => {
  test("shows the affected user count before removing a dealership or deleting a group", async () => {
    const writes: string[] = [];
    jest.spyOn(api, "apiFetch").mockImplementation((async (path: string, options?: any) => {
      if (path.includes("/reporting-impact")) return { affected: 2, confirmation: "reviewed" };
      if (options?.method) writes.push(options.method + " " + path);
      return { groups: [{ id: "g1", name: "North", dealership_ids: ["DA"], managers: [] }] };
    }) as any);
    const { DealerGroupsModal } = require("@/src/features/dealers/sections/DealerGroupsModal");
    await render(<DealerGroupsModal visible onClose={() => {}} dealers={[]} dealerships={[{ id: "DA", name: "A Motors" }]} />);
    await fireEvent.press(await screen.findByTestId("group-g1-dealership-DA"));
    expect(await screen.findByText(/2 people will lose/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Cancel"));
    expect(writes).toHaveLength(0);
    await fireEvent.press(screen.getByText("Delete group"));
    expect(await screen.findByText(/2 people will lose/)).toBeTruthy();
    expect(writes).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("confirm-group-removal"));
    expect(writes).toEqual(["DELETE /api/admin/dealer-groups/g1?confirmation=reviewed"]);
    jest.restoreAllMocks();
  });

  test("a group is renamed in place, and Cancel sends nothing", async () => {
    const writes: any[] = [];
    jest.spyOn(api, "apiFetch").mockImplementation((async (path: string, options?: any) => {
      if (options?.method) writes.push([options.method, path, JSON.parse(options.body)]);
      return { groups: [{ id: "g1", name: "Nroth", dealership_ids: [], managers: [] }] };
    }) as any);
    const { DealerGroupsModal } = require("@/src/features/dealers/sections/DealerGroupsModal");
    await render(<DealerGroupsModal visible onClose={() => {}} dealers={[]} dealerships={[]} />);
    await fireEvent.press(await screen.findByTestId("group-g1-rename"));
    await fireEvent.press(screen.getByText("Cancel"));
    expect(writes).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("group-g1-rename"));
    await fireEvent.changeText(screen.getByTestId("group-g1-name"), " North ");
    await fireEvent.press(screen.getByTestId("group-g1-rename-save"));
    await waitFor(() => expect(writes).toEqual([["PATCH", "/api/admin/dealer-groups/g1", { name: "North" }]]));
    await waitFor(() => expect(screen.queryByTestId("group-g1-name")).toBeNull());
    jest.restoreAllMocks();
  });

  test("says what a change did to billing", async () => {
    const note = "A Motors: own billing stops, with a final invoice. North pays from now.";
    jest.spyOn(api, "apiFetch").mockImplementation((async (_path: string, options?: any) => options?.method
      ? { group: {}, billing: [note] } : { groups: [{ id: "g1", name: "North", dealership_ids: [], managers: [] }] }) as any);
    const { DealerGroupsModal } = require("@/src/features/dealers/sections/DealerGroupsModal");
    await render(<DealerGroupsModal visible onClose={() => {}} dealers={[]} dealerships={[{ id: "DA", name: "A Motors" }]} />);
    const chip = await screen.findByTestId("group-g1-dealership-DA");
    expect(screen.queryByTestId("dealer-groups-billing")).toBeNull();
    await fireEvent.press(chip);
    expect(await screen.findByTestId("dealer-groups-billing")).toBeTruthy();
    expect(screen.getByText(note)).toBeTruthy();
    jest.restoreAllMocks();
  });

  test("lists groups and creates one with the chosen dealerships", async () => {
    const calls: [string, any][] = [];
    jest.spyOn(api, "apiFetch").mockImplementation((async (path: string, options?: any) => {
      calls.push([path, options]);
      return path === "/api/admin/dealer-groups" && !options ? {
        groups: [{ id: "g1", name: "North", dealership_ids: ["DA"], managers: [{ id: "u1", email: "m@group.example" }] }],
      } : { ok: true };
    }) as any);
    const { DealerGroupsModal } = require("@/src/features/dealers/sections/DealerGroupsModal");
    await render(<DealerGroupsModal visible onClose={() => {}} dealers={[]}
      dealerships={[{ id: "DA", name: "A Motors" }, { id: "DB", name: "B Motors" }]} />);
    expect(await screen.findByText("North")).toBeTruthy();
    expect(screen.getByText("m@group.example")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("new-group-name"), "South");
    await fireEvent.press(screen.getByTestId("new-group-dealership-DB"));
    await fireEvent.press(screen.getByTestId("new-group-create"));
    await waitFor(() => expect(calls.some(([p, o]) => p === "/api/admin/dealer-groups" && o?.method === "POST"
      && JSON.parse(o.body).dealership_ids[0] === "DB" && JSON.parse(o.body).name === "South")).toBe(true));
  });
});

describe("dealer groups: changes from a record screen", () => {
  test("in All view, reads say all and changes name the record's dealership", async () => {
    jest.restoreAllMocks();  // the panel test above spies on apiFetch
    (global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => "{}" }));
    api.setActingDealership("all");
    api.setRecordDealership("sub-b", "DB");
    await api.apiFetch("/api/submissions/sub-b");
    await api.apiFetch("/api/submissions/sub-b/deal", { method: "PATCH", body: "{}" });
    const calls = ((global as any).fetch as jest.Mock).mock.calls as any[];
    expect(calls[0][1].headers["X-Dealership-Id"]).toBe("all");
    expect(calls[1][1].headers["X-Dealership-Id"]).toBe("DB");
    api.setActingDealership(null);
  });

  test("a car opened earlier never names its dealership for a cover, a report order or another car (#1499)", async () => {
    (global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => "{}" }));
    api.setActingDealership("all");
    api.setRecordDealership("sub-b", "DB"); // its page is still mounted behind these tabs
    api.setRecordDealership("sub-a", "DA");
    const post = (path: string, body: object = {}) => api.apiFetch(path, { method: "POST", body: JSON.stringify(body) });
    await post("/api/submissions/another-dealers-car/covers", { price_zar: 250000 });
    await post("/api/vin-reports/order", { vin: "AHTKB3CD702614573", report_type: "vin_history" });
    await post("/api/kredo/tu-values", { vin: "AHTKB3CD702614573", reg: "CA1", mileage: 1 });
    await post("/api/kredo/cartrust/order", { submission_id: "sub-b" });
    await post("/api/submissions/sub-a/covers/c1/decline?x=1");
    const calls = ((global as any).fetch as jest.Mock).mock.calls as any[];
    expect(calls.map(c => c[1].headers["X-Dealership-Id"])).toEqual(["all", "all", "all", "DB", "DA"]);
    api.setActingDealership(null);
  });

  test("in All view, Covers received declines and records an outcome as the car's dealership (#1499)", async () => {
    const car = { id: "own-car", dealership_id: "DB", deal: {} };
    const cover = { id: "c1", agent_name: "Ann", price_zar: 250000, status: "active", created_at: "2026-12-20T08:00:00Z" };
    (global as any).fetch = jest.fn(async (url: any) => ({ ok: true, status: 200, text: async () => JSON.stringify(
      String(url).endsWith("/covers") ? { covers: [cover] } : { submission: car, deal: { done: true } }) }));
    mockUser.current = GROUP_USER;
    api.setActingDealership("all");
    const { useCoversScreen } = require("@/src/redesign/covers/useCoversScreen");
    const { result } = await renderHook(() => useCoversScreen("own-car"));
    await waitFor(() => expect(result.current.open).toHaveLength(1));
    await act(async () => { result.current.setPick("c1"); });
    await act(async () => { await result.current.accept(); });
    const sent = ((global as any).fetch as jest.Mock).mock.calls.map((c: any[]) => [c[1].method ?? "GET", c[1].headers["X-Dealership-Id"]]);
    expect(sent).toContainEqual(["PATCH", "DB"]);
    expect(sent.filter(([method]) => method === "GET").every(([, dealership]) => dealership === "all")).toBe(true);
    api.setActingDealership(null);
  });
});
