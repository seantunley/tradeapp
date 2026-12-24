/**
 * Deal outcomes (#627) in the Car Feed look: the summary and figures, the `?bucket=` chip, a row opening the car, both
 * layouts, and the route (dealers get the Car Feed screen; admins keep theirs).
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import React from "react";

const mockApi = jest.fn<(path: string) => Promise<any>>();
const mockPush = jest.fn();
let mockDesk = false;
let mockRole = "dealer";
let mockParams: Record<string, string> = {};
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApi(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockRole ? { id: "u1", role: mockRole } : null }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
let mockUpdate: (version: string) => void;
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: (fn: typeof mockUpdate, on: boolean) => {
  if (on) mockUpdate = fn;
} }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); },
  };
});
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));

const { outcomeFigure, outcomeSummary } = require("@/src/redesign/history/DealOutcomes");
const Route = require("@/app/(app)/deal-outcomes").default;
const native = require("@react-native/jest-preset/jest/MockNativeMethods").default as { measureInWindow: jest.Mock };

const car = (id: string, extra: object = {}) => ({ id, reference: `TA-${id}`, year: 2021, make_name: "Toyota", model_name: "Hilux", mileage: 86000, price: 338000, ...extra });
const REPORT = {
  period_days: 90,
  counts: { pending: 1, deal_done: 2, no_deal: 1 },
  percentages: { deal_done: 66.7, no_deal: 33.3 },
  pending: [car("p1", { auto_expired: true })],
  deal_done: [car("d1", { sold: true }), car("d2")],
  no_deal: [car("n1")],
};

beforeEach(() => {
  mockApi.mockReset();
  mockPush.mockClear();
  mockApi.mockResolvedValue(REPORT);
  mockDesk = false;
  mockRole = "dealer";
  mockParams = {};
});

async function open() {
  await render(<Route />);
  await act(async () => {});
}

it("mounts a bounded initial window of a large phone outcome list", async () => {
  mockApi.mockResolvedValueOnce({
    ...REPORT, pending: Array.from({ length: 200 }, (_, i) => car(String(i))),
    counts: { ...REPORT.counts, pending: 200 },
  });
  await open();
  expect(screen.getByTestId("outcome-row-TA-0")).toBeTruthy();
  expect(screen.queryByTestId("outcome-row-TA-199")).toBeNull();
});

describe("deal outcomes wording", () => {
  it("counts the answered cars and splits them, pending left out", () => {
    expect(outcomeSummary(REPORT)).toBe("3 answered · 66.7% deal done · 33.3% no deal");
  });
  it("shows the recorded value whatever the outcome, never a profit (#833)", () => {
    expect(outcomeFigure(REPORT.deal_done[0])).toBe("R 338 000");
    expect(outcomeFigure(REPORT.no_deal[0])).toBe("R 338 000");
    expect(outcomeFigure({ id: "x" })).toBe("—");
    expect(outcomeFigure({ id: "y", price: 338000, profit_zar: 12000 } as any)).toBe("R 338 000"); // an old server's profit is ignored
  });
});

describe("Deal outcomes", () => {
  it.each([["phone", false], ["desktop", true]])("%s: rows show at once and ask for their photos after (#1459)", async (id, desk) => {
    mockDesk = desk as boolean;
    native.measureInWindow.mockImplementation((answer: any) => answer(0, 0, 100, 60)); // every photo is on the screen
    const photo = "data:image/jpeg;base64,QQ==";
    let answer!: (value: unknown) => void;
    mockApi.mockImplementation(path => path.startsWith("/api/submissions/photos") ? new Promise(resolve => { answer = resolve; })
      : Promise.resolve({ ...REPORT, counts: { ...REPORT.counts, pending: 3 }, pending: [
        car(id + "a", { front_photo: null, thumbnail_pending: true }), car(id + "b", { front_photo: null, thumbnail_pending: true }),
        car("c", { front_photo: photo + "c" })] })); // an older server still sends it in the list
    await open();
    const drawn = () => screen.container.queryAll(node => !!node.props.source?.uri).map(node => node.props.source.uri);
    expect(screen.getAllByText(new RegExp("TA-" + id + "a")).length).toBeGreaterThan(0);
    expect(mockApi.mock.calls.map(([path]) => path)).toEqual(
      ["/api/stats/deal-outcomes/list?pictures=0", `/api/submissions/photos?ids=${id}a&ids=${id}b`]);
    expect(drawn()).toEqual([photo + "c"]);
    await act(async () => { answer({ submissions: [{ id: id + "a", thumbnail: photo + "a" }, { id: id + "b", thumbnail: null }] }); });
    expect(drawn()).toEqual([photo + "a", photo + "c"]);
    expect(mockApi).toHaveBeenCalledTimes(2);
  });
  it("reads a snapshot after a dealership change without repeating the expiry sweep", async () => {
    mockApi.mockResolvedValueOnce({ ...REPORT, change_version: "a.11" });
    await open();
    await act(async () => { mockUpdate("a.11"); });
    expect(mockApi).toHaveBeenCalledTimes(1);
    await act(async () => { mockUpdate("a.22"); });
    expect(mockApi).toHaveBeenLastCalledWith("/api/stats/deal-outcomes/list?pictures=0&snapshot=1");
  });
  it("phone: the summary, Pending first, the auto-expired note, and a row opens the car", async () => {
    await open();
    expect(mockApi).toHaveBeenCalledWith("/api/stats/deal-outcomes/list?pictures=0");
    expect(screen.getByText("Your dealership · last 90 days")).toBeTruthy();
    expect(screen.getByTestId("outcomes-summary").props.accessibilityLabel).toBe("3 answered · 66.7% deal done · 33.3% no deal");
    expect(screen.getByText("66.7%")).toBeTruthy();
    expect(screen.getByText("33.3%")).toBeTruthy();
    expect(screen.getByText("Recorded value")).toBeTruthy();
    expect(screen.getByTestId("bucket-pill-pending").props.accessibilityState.selected).toBe(true);
    expect(screen.getByText("Auto-expired")).toBeTruthy();
    expect(screen.getByTestId("outcomes-expired-note")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("outcome-row-TA-p1"));
    expect(mockPush).toHaveBeenCalledWith("/vehicle/p1");
  });

  it("opens on the chip the link asks for", async () => {
    mockParams = { bucket: "deal_done" };
    await open();
    expect(screen.getByTestId("bucket-pill-deal_done").props.accessibilityState.selected).toBe(true);
    // The phone filter also says Deal Done; verify the outcome of each vehicle, not the filter label.
    for (const id of ["d1", "d2"]) {
      expect(within(screen.getByTestId(`outcome-row-TA-${id}`)).getByText("Deal Done")).toBeTruthy();
    }
    expect(screen.queryByTestId("outcome-row-TA-p1")).toBeNull();
    expect(screen.queryByTestId("outcome-row-TA-n1")).toBeNull();
    expect(screen.getAllByText("R 338 000")).toHaveLength(2);
    expect(screen.queryByText(/profit|[+−]R /i)).toBeNull();
    await fireEvent.press(screen.getByTestId("bucket-pill-no_deal"));
    expect(screen.getByTestId("outcome-row-TA-n1")).toBeTruthy();
  });

  it("desktop: a table with a Recorded value column and no Profit column on Deal done", async () => {
    mockDesk = true;
    mockParams = { bucket: "deal_done" };
    await open();
    expect(screen.getByTestId("outcomes-table")).toBeTruthy();
    expect(screen.getByText("Recorded value")).toBeTruthy();
    expect(screen.queryByText("Profit")).toBeNull();
    await fireEvent.press(screen.getByTestId("outcomes-table-row-d2"));
    expect(mockPush).toHaveBeenCalledWith("/vehicle/d2");
  });

  it("a failed load offers Retry", async () => {
    mockApi.mockRejectedValueOnce(new Error("offline"));
    await open();
    expect(screen.getByTestId("outcomes-error")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("outcomes-retry")); });
    expect(screen.getByTestId("outcomes-summary")).toBeTruthy();
  });

  it("an admin keeps the classic screen, for every dealership", async () => {
    mockRole = "admin";
    await open();
    expect(screen.queryByTestId("outcomes-page")).toBeNull();
    expect(screen.getByText("All dealerships · last 90 days")).toBeTruthy();
  });

  it("shows neither screen while the account is still loading after a reload", async () => {
    mockRole = "";
    await open();
    expect(screen.queryByTestId("outcomes-page")).toBeNull();
    expect(screen.queryByText("All dealerships · last 90 days")).toBeNull();
    expect(mockApi).not.toHaveBeenCalled();
  });
});
