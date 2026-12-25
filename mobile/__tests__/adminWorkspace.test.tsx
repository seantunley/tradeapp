import { describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

const mockFetch = jest.fn(async (path: string) => {
  if (path === "/api/admin/ads?light=1") return { slots: [
    { slot_number: 1, dealership_id: "d1", active: true, has_image: false },
    { slot_number: 2, active: false, has_image: false },
    { slot_number: 3, dealership_id: "d2", active: true, has_image: true },
  ] };
  if (path === "/api/admin/dealerships?brief=true") return { dealerships: [] };
  throw new Error("Unexpected request " + path);
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false, loaded: true }) }));

const NONE = { live: 0, no_outcome: 0, done: 0, nodeal: 0, archived: 0, attention: 0 };

function dashboard(extra = {}) {
  return {
    setView: jest.fn(), setQueueState: jest.fn(), setSelectedId: jest.fn(), setSearch: jest.fn(),
    counts: NONE, reasons: { no_value: 0, check: 0 }, loadList: jest.fn(), loadMtd: jest.fn(), ...extra,
  } as unknown as WebAdminDashboardVM;
}

describe("desktop admin workspace", () => {
  test("a clear queue makes no claims about disabled modules or payments and refreshes both reads", async () => {
    const { Overview } = require("@/src/features/admin-overview/Overview");
    const vm = dashboard();
    await render(<Overview screen={vm} />);
    expect(screen.getByTestId("overview-clear")).toBeTruthy();
    expect(screen.queryByText(/price/i)).toBeNull(); // TradeAPP does not price cars (#331, #1126)
    expect(screen.queryByText(/voucher|paid up/i)).toBeNull();
    expect(screen.getByText(/Figures unavailable/)).toBeTruthy();
    expect(mockFetch).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Refresh"));
    expect(vm.loadList).toHaveBeenCalledTimes(1);
    expect(vm.loadMtd).toHaveBeenCalledTimes(1);
  });

  test("failed reads never appear as empty queues or successful month data", async () => {
    const { Overview } = require("@/src/features/admin-overview/Overview");
    const vm = dashboard({ listError: true, mtdError: true, mtd: { evaluations: { priced_count: 37 } } });
    await render(<Overview screen={vm} />);
    expect(screen.queryByTestId("overview-clear")).toBeNull();
    expect(screen.queryByText("37")).toBeNull();
    await fireEvent.press(screen.getByText("Retry queue"));
    expect(vm.loadList).toHaveBeenCalled();
  });

  test("each reason a car needs attention is its own row, and Review opens that queue tab", async () => {
    const { Overview } = require("@/src/features/admin-overview/Overview");
    const vm = dashboard({ counts: { ...NONE, no_outcome: 7, attention: 6 }, reasons: { no_value: 5, check: 2 },
      mtd: { reports: { count: 8, by_type: [{ type: "vin", name: "VIN test", count: 8 }] } } });
    await render(<Overview screen={vm} />);
    expect(screen.getByText("Value of covers given")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getByText("Cars without a TransUnion value")).toBeTruthy();
    expect(screen.getByText("Valuations to check")).toBeTruthy();
    expect(screen.getByText("Covers closed without an outcome")).toBeTruthy();
    expect(screen.queryByTestId("overview-clear")).toBeNull();
    await fireEvent.press(screen.getByTestId("overview-task-no_outcome-go"));
    expect(vm.setQueueState).toHaveBeenLastCalledWith("no_outcome");
    expect(vm.setSearch).toHaveBeenCalledWith("");
    expect(vm.setSelectedId).toHaveBeenCalledWith(null);
    expect(vm.setView).toHaveBeenCalledWith("submissions");
    await fireEvent.press(screen.getByTestId("overview-task-check-go"));
    expect(vm.setQueueState).toHaveBeenLastCalledWith("attention");
  });

  test("truncated counts never read as an all-clear (#1126 review)", async () => {
    const { Overview } = require("@/src/features/admin-overview/Overview");
    await render(<Overview screen={dashboard({ countsTruncated: true })} />);
    expect(screen.queryByTestId("overview-clear")).toBeNull();
    expect(screen.getByTestId("overview-partial")).toBeTruthy();
    expect(screen.getByText(/Nothing needs attention among the newest 4,000 cars/)).toBeTruthy();
  });

  test("a response without reasons shows the cars that need attention as one row, never an all-clear", async () => {
    const { Overview } = require("@/src/features/admin-overview/Overview");
    await render(<Overview screen={dashboard({ counts: { ...NONE, attention: 3 }, reasons: null })} />);
    expect(screen.queryByTestId("overview-clear")).toBeNull();
    expect(screen.getByText("Cars that need attention")).toBeTruthy();
    expect(screen.getByTestId("overview-task-attention")).toBeTruthy();
  });

  test("no attention row for a reason with no cars", async () => {
    const { Overview } = require("@/src/features/admin-overview/Overview");
    await render(<Overview screen={dashboard({ counts: { ...NONE, attention: 1 }, reasons: { no_value: 1, check: 0 } })} />);
    expect(screen.getByText("Car without a TransUnion value")).toBeTruthy();
    expect(screen.queryByTestId("overview-task-check")).toBeNull();
    expect(screen.queryByTestId("overview-task-no_outcome")).toBeNull();
  });

  test("ad filters distinguish incomplete placements and keep the lightweight list", async () => {
    const before = Platform.OS;
    try {
      Object.defineProperty(Platform, "OS", { value: "web", configurable: true, writable: true });
      const Ads = require("@/src/components/AdminAdvertisingScreen").default;
      await render(<Ads />);
      expect(await screen.findByTestId("ads-slot-3")).toBeTruthy();
      expect(screen.getByText("Beta")).toBeTruthy();
      // No dealer screen shows adverts, so nothing here says that one is live (#1499).
      expect(screen.getByText("Dealers don't see adverts yet")).toBeTruthy();
      expect(screen.queryByText(/\bLive\b/)).toBeNull();
      await fireEvent.press(screen.getByLabelText("Booked, no image, 1"));
      expect(screen.getByTestId("ads-slot-1")).toBeTruthy();
      expect(screen.queryByTestId("ads-slot-2")).toBeNull();
      expect(screen.queryByTestId("ads-slot-3")).toBeNull();
      await fireEvent.press(screen.getByLabelText("Free, 1"));
      expect(screen.getByTestId("ads-slot-2")).toBeTruthy();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(Platform, "OS", { value: before, configurable: true, writable: true });
    }
  });
});
