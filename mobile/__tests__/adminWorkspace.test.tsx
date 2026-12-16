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

function dashboard(extra = {}) {
  return {
    setView: jest.fn(), setBucket: jest.fn(), setSelectedId: jest.fn(), setSearch: jest.fn(),
    homeIncomingRows: [], incomingTotal: 0, loadList: jest.fn(), loadMtd: jest.fn(), ...extra,
  } as unknown as WebAdminDashboardVM;
}

describe("desktop admin workspace", () => {
  test("a clear queue makes no claims about disabled modules or payments and refreshes both reads", async () => {
    const { Overview } = require("@/src/features/admin-overview/Overview");
    const vm = dashboard();
    await render(<Overview screen={vm} />);
    expect(screen.getByText("No submissions waiting for a price")).toBeTruthy();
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
    expect(screen.queryByText("No submissions waiting for a price")).toBeNull();
    expect(screen.queryByText("37")).toBeNull();
    await fireEvent.press(screen.getByText("Retry queue"));
    expect(vm.loadList).toHaveBeenCalled();
  });

  test("the full count survives the preview limit and a car opens in the correct queue", async () => {
    const { Overview } = require("@/src/features/admin-overview/Overview");
    const vm = dashboard({ incomingTotal: 8, homeIncomingRows: [{ id: "one", reference: "Test vehicle" }],
      mtd: { reports: { count: 8, by_type: [{ type: "vin", name: "VIN test", count: 8 }] } } });
    await render(<Overview screen={vm} />);
    expect(screen.getByText("Value of cover offers")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getByText("View all 8")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("cockpit-home-recent-row-one"));
    expect(vm.setBucket).toHaveBeenCalledWith("incoming");
    expect(vm.setSearch).toHaveBeenCalledWith("");
    expect(vm.setSelectedId).toHaveBeenCalledWith("one");
    expect(vm.setView).toHaveBeenCalledWith("submissions");
  });

  test("ad filters distinguish incomplete placements and keep the lightweight list", async () => {
    const before = Platform.OS;
    try {
      Object.defineProperty(Platform, "OS", { value: "web", configurable: true, writable: true });
      const Ads = require("@/src/components/AdminAdvertisingScreen").default;
      await render(<Ads />);
      expect(await screen.findByTestId("ads-slot-3")).toBeTruthy();
      expect(screen.getByText("Beta")).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("Live, no image, 1"));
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
