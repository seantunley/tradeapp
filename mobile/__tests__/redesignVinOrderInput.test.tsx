/** Review on #499 (HOLD P1): the VIN box keeps what was typed or pasted, the shared rule (#457) checks that raw text,
 *  and only a VIN that passes is ordered, sent as typedVin(raw). Rendered on the real VIN reports screen. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { AppState, Platform } from "react-native";
import { useVinReports } from "@/src/redesign/vin/useVinReports";
import React from "react";

import { VIN_RULE } from "@/src/utils/vin";

type Call = { path: string; init?: { method?: string; body?: string } };
let mockCalls: Call[] = [];
let failMakeList = false;
let mockSchedule: object = {};
let mockStatus: string | null = null;
let mockWidth = 390;
const mockApiFetch = jest.fn(async (path: string, init?: { method?: string; body?: string }) => {
  mockCalls.push({ path, init });
  if (path === "/api/vin-reports/mine") return { orders: mockStatus ? [{ id: "o1", status: mockStatus, ...mockSchedule }] : [] };
  if (path === "/api/vin-reports/makes") {
    if (failMakeList) throw new Error("Make list unavailable");
    return { makes: ["Volkswagen"] };
  }
  if (path.startsWith("/api/vin-reports/available")) return { reports: [{ id: "vin_history", label: "Accident & Claim History", blurb: "Claims linked to the VIN." }] };
  if (path === "/api/vin-reports/order") return { order: { id: "o1", status: "pending" } };
  throw new Error(`unexpected ${path}`);
});

jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true, default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockApiFetch(path, init as never) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() } }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/features/scan/discScan", () => ({ takeScannedDisc: () => Promise.resolve(null) }));
jest.mock("@/src/utils/vinReportPdf", () => ({ openVinReportPdf: jest.fn() }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return { useRouter: () => ({ push: jest.fn(), setParams: jest.fn() }), useLocalSearchParams: () => ({}), useFocusEffect: (fn: () => void | (() => void)) => React.useEffect(fn, [fn]) };
});
// The page frame and the phone's wheel picker are not under test: a plain frame, and a make picker that picks on press.
jest.mock("@/src/redesign/Page", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  const pass = ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children);
  return { Page: pass, PageControls: pass, Columns: pass, Main: pass, Rail: pass, PageHead: () => null };
});
jest.mock("@/src/redesign/submit/controls", () => {
  const { Pressable } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Select: ({ options, onChange, testID }: { options: string[]; onChange: (v: string) => void; testID?: string }) =>
    React.createElement(Pressable, { testID, onPress: () => onChange(options[0]) }) };
});

const { VinReportsRedesign } = require("@/src/redesign/vin/VinReportsRedesign");
const orders = () => mockCalls.filter((c) => c.path === "/api/vin-reports/order");

async function ready() {
  await render(<VinReportsRedesign />);
  await waitFor(() => expect(mockCalls.some((c) => c.path === "/api/vin-reports/makes")).toBe(true));
  await act(async () => {});
  await fireEvent.press(screen.getByTestId("vin-make"));
  await waitFor(() => expect(screen.getByTestId("vin-report-vin_history")).toBeTruthy());
}

beforeEach(() => { mockCalls = []; failMakeList = false; mockStatus = null; mockSchedule = {}; });

it("waits for the scheduled opening before refreshing the VIN list without placing another order", async () => {
  jest.useFakeTimers({ now: Date.parse("2026-12-21T05:40:00Z") });
  const initial = AppState.currentState;
  try {
    (AppState as any).currentState = "active";
    mockStatus = "pending";
    mockSchedule = { ownership_stage: "scheduled", ownership_resumes_at: "2026-12-21T06:00:00Z" };
    const { result } = await renderHook(() => useVinReports());
    await act(async () => { await jest.advanceTimersByTimeAsync(19 * 60_000); });
    expect(mockCalls.filter(c => c.path === "/api/vin-reports/mine")).toHaveLength(1);
    await act(async () => { await jest.advanceTimersByTimeAsync(65_000); });
    expect(mockCalls.filter(c => c.path === "/api/vin-reports/mine")).toHaveLength(2);
    mockStatus = "completed";
    mockSchedule = { ownership_stage: "processing" };
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(result.current.orders[0].ownership_stage).toBe("processing");
    mockSchedule = { ownership_stage: "received" };
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(result.current.orders[0].ownership_stage).toBe("received");
    expect(orders()).toHaveLength(0);
  } finally {
    (AppState as any).currentState = initial;
    jest.useRealTimers();
  }
});

it("says in the list that an ownership order was sent but isn't confirmed (M6, #1499)", async () => {
  mockStatus = "pending";
  mockSchedule = { ownership_unconfirmed: true, make: "Volkswagen", vin: "WVWZZZ6RZEY000321", report_label: "NaTIS Ownership History" };
  await render(<VinReportsRedesign />);
  await waitFor(() => expect(screen.getAllByText(/Your order isn't confirmed yet/).length).toBeGreaterThan(0));
});

it.each<["phone" | "desktop", "ios" | "web", number]>([["phone", "ios", 390], ["desktop", "web", 1440]])(
  "says on the %s that a report couldn't be saved and can be ordered again (#1499)", async (_where, os, width) => {
    const native = Platform.OS;
    const notSaved = "The report came back but couldn't be saved. Please order it again: it won't be charged twice.";
    try {
      Platform.OS = os;
      mockWidth = width;
      mockStatus = "failed";
      mockSchedule = { make: "Volkswagen", vin: "WVWZZZ6RZEY000321", report_label: "Service History", error: notSaved };
      await render(<VinReportsRedesign />);
      await waitFor(() => expect(screen.getAllByText(notSaved).length).toBeGreaterThan(0));
      expect(screen.getAllByText("Failed").length).toBeGreaterThan(0);
      expect(screen.queryByText("Processing")).toBeNull();
      expect(screen.queryByTestId("vin-pdf-o1")).toBeNull();
    } finally {
      Platform.OS = native;
      mockWidth = 390;
    }
  });

it("rechecks a pending summary, stops when ready and never orders again", async () => {
  jest.useFakeTimers();
  const initial = AppState.currentState;
  try {
    (AppState as any).currentState = "active";
    mockStatus = "pending";
    const { result } = await renderHook(() => useVinReports());
    expect(result.current.orders[0].status).toBe("pending");
    mockStatus = "completed";
    await act(async () => { await jest.advanceTimersByTimeAsync(30000); });
    expect(result.current.orders[0].status).toBe("completed");
    await act(async () => { await jest.advanceTimersByTimeAsync(60000); });
    expect(mockCalls.filter(c => c.path === "/api/vin-reports/mine")).toHaveLength(2);
    expect(orders()).toHaveLength(0);
  } finally {
    (AppState as any).currentState = initial;
    jest.useRealTimers();
  }
});

describe("VIN reports order: the VIN as typed (#457, review on #499)", () => {
  it("recovers a failed make list with the entered details intact", async () => {
    failMakeList = true;
    await render(<VinReportsRedesign />);
    await fireEvent.changeText(screen.getByTestId("vin-input"), "WVWZZZ6RZEY000125");
    await fireEvent.changeText(screen.getByTestId("vin-plate"), "CA 315 000");
    await fireEvent.changeText(screen.getByTestId("vin-km"), "45000");
    await waitFor(() => expect(screen.getByText("Couldn’t load vehicle makes.")).toBeTruthy());
    failMakeList = false;
    await fireEvent.press(screen.getByTestId("vin-makes-retry"));
    await fireEvent.press(await screen.findByTestId("vin-make"));
    expect(screen.getByTestId("vin-input").props.value).toBe("WVWZZZ6RZEY000125");
    expect(screen.getByTestId("vin-plate").props.value).toBe("CA 315 000");
    expect(screen.getByTestId("vin-km").props.value).toBe("45 000");
    await screen.findByTestId("vin-report-vin_history");
    await fireEvent.press(screen.getByTestId("vin-order"));
    expect(JSON.parse(orders()[0].init!.body!).vin).toBe("WVWZZZ6RZEY000125");
  });

  it("a pasted VIN with a non-ASCII letter orders nothing and shows the rule under the VIN box", async () => {
    await ready();
    await fireEvent.changeText(screen.getByTestId("vin-input"), "WVWZZZ1KZAW0000ß");
    expect(screen.getByTestId("vin-input").props.value).toBe("WVWZZZ1KZAW0000ß"); // kept as pasted, not upper-cased
    await fireEvent.press(screen.getByTestId("vin-order"));
    await act(async () => {});
    expect(orders()).toEqual([]);
    expect(screen.getByText(VIN_RULE)).toBeTruthy();
  });

  it("a valid VIN typed in lower case with spaces is ordered as WVWZZZ6RZEY000125", async () => {
    await ready();
    await fireEvent.changeText(screen.getByTestId("vin-input"), " wvwzzz6rzey 000125 ");
    await fireEvent.press(screen.getByTestId("vin-order"));
    await waitFor(() => expect(orders().length).toBe(1));
    const body = JSON.parse(orders()[0].init!.body!);
    expect(body.vin).toBe("WVWZZZ6RZEY000125");
    expect(body.make).toBe("Volkswagen");
    expect(body.report_type).toBe("vin_history");
    expect(typeof body.request_id).toBe("string"); // the request-id retry key is still sent (#244)
    expect(screen.queryByText(VIN_RULE)).toBeNull();
  });
});
