/** #623: a dealer opening a VIN report order (`/vin-reports/new?orderId=…`) gets the Car Feed screen with the report in
 *  the prototype's sheet (`reportSheet`), never the classic screen; admins keep the classic one. Opening reads the
 *  stored order only (no order is placed). Each opening starts empty (review on #630): a reopen never shows the last
 *  answer or its Download, and a refused or missing order shows nothing of it. The sheet's lines are allowlisted. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import React from "react";

import { reportLines } from "@/src/redesign/vin/model";

const ORDER = {
  id: "o1", make: "Toyota", vin: "AHTKB3CD702614573", report_type: "vin_history", report_label: "Accident & Claim History",
  status: "completed", ordered_at: "2026-12-06T10:00:00Z",
  result_data: { claims: [{ accident_date: "2022-03-01", damage_locations: ["front-left"], mileage_at_claim: 45000 }] },
};

let mockRole = "dealer";
let mockParams: { orderId?: string } = { orderId: "o1" };
let mockCalls: string[] = [];
/** The answer to the next GET of the order: the stored order by default, or one the test settles itself. */
let mockGetOrder: () => Promise<unknown> = () => Promise.resolve({ order: ORDER });
let mockGetOrders: () => Promise<unknown> = () => Promise.resolve({ orders: [ORDER] });
const mockOpenPdf = jest.fn((..._a: unknown[]) => Promise.resolve("done"));
const mockSetParams = jest.fn();
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string) => {
    mockCalls.push(path);
    if (path === "/api/vin-reports/mine") return mockGetOrders();
    if (path === "/api/vin-reports/makes") return { makes: ["Toyota"] };
    if (path === "/api/vin-reports/o1") return mockGetOrder();
    return {};
  },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: mockRole } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/features/scan/discScan", () => ({ takeScan: () => Promise.resolve(null), takeScannedDisc: () => Promise.resolve(null) }));
jest.mock("@/src/utils/vinReportPdf", () => ({ openVinReportPdf: (...a: unknown[]) => mockOpenPdf(...a) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() }, subscribeToasts: () => () => {} }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/components/ScreenBackButton", () => ({ __esModule: true, default: () => null }));
jest.mock("expo-router", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), setParams: mockSetParams }),
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, []),
  };
});
jest.mock("@/src/redesign/Page", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  const pass = ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children);
  return { Page: pass, PageControls: pass, Columns: pass, Main: pass, Rail: pass, PageHead: () => null };
});

const Route = require("../app/(app)/vin-reports/new").default;
const ListRoute = require("../app/(app)/vin-reports/index").default;

/** A GET answer the test settles when it chooses. */
function deferred() {
  let settle!: { ok: (v: unknown) => void; fail: (e: unknown) => void };
  const p = new Promise((ok, fail) => { settle = { ok, fail }; });
  return { p, ...settle };
}

beforeEach(() => {
  mockCalls = []; mockOpenPdf.mockClear(); mockSetParams.mockClear();
  mockRole = "dealer"; mockParams = { orderId: "o1" }; mockGetOrder = () => Promise.resolve({ order: ORDER });
  mockGetOrders = () => Promise.resolve({ orders: [ORDER] });
});

it("keeps typed details when a dealer checks previous reports without placing an order", async () => {
  mockParams = {};
  await render(<Route />);
  await fireEvent.changeText(await screen.findByTestId("vin-input"), "WVWZZZ6RZEY000125");
  await fireEvent.press(screen.getByTestId("vin-tab-reports"));
  await screen.findByTestId("vin-order-o1");
  await fireEvent.press(screen.getByTestId("vin-tab-new"));
  expect(screen.getByTestId("vin-input").props.value).toBe("WVWZZZ6RZEY000125");
  expect(mockCalls.some(p => p === "/api/vin-reports/order")).toBe(false);
});

it("keeps My reports selected while the existing order list loads", async () => {
  mockParams = {};
  const pending = deferred();
  mockGetOrders = () => pending.p;
  await render(<ListRoute />);
  expect(screen.getByTestId("vin-tab-reports").props.accessibilityState.selected).toBe(true);
  expect(screen.queryByTestId("vin-input")).toBeNull();
  await act(async () => { pending.ok({ orders: [ORDER] }); });
  await screen.findByTestId("vin-order-o1");
  expect(screen.getByTestId("vin-tab-reports").props.accessibilityState.selected).toBe(true);
  expect(mockCalls).not.toContain("/api/vin-reports/order");
});

it("opens the first-order form only after the empty report list is confirmed", async () => {
  mockParams = {};
  const pending = deferred();
  mockGetOrders = () => pending.p;
  await render(<ListRoute />);
  expect(screen.getByTestId("vin-tab-reports").props.accessibilityState.selected).toBe(true);
  await act(async () => { pending.ok({ orders: [] }); });
  await screen.findByTestId("vin-input");
  expect(screen.getByTestId("vin-tab-new").props.accessibilityState.selected).toBe(true);
  expect(mockCalls).not.toContain("/api/vin-reports/order");
});

describe("a VIN report order's detail", () => {
  it("a dealer gets the Car Feed screen with the report in its sheet, never the classic screen", async () => {
    await render(<Route />);
    await waitFor(() => expect(screen.getByText("Claims on file")).toBeTruthy());
    expect(screen.getByTestId("vin-form")).toBeTruthy();          // the Car Feed list and form behind it
    expect(screen.getByTestId("vin-sheet")).toBeTruthy();
    expect(screen.getByText("Toyota · AHTKB3CD702614573")).toBeTruthy();
    expect(screen.getByText("Front left · 45 000 km")).toBeTruthy(); // the mileage never splits over two lines
    expect(screen.queryByTestId("vin-report-view-pdf")).toBeNull(); // the classic detail's buttons
    expect(screen.queryByText("Report payload")).toBeNull();
    expect(mockCalls.some((p) => p === "/api/vin-reports/order")).toBe(false); // opening never orders
    mockOpenPdf.mockImplementationOnce(() => new Promise(() => {})); // still on its way
    await fireEvent.press(screen.getByTestId("vin-sheet-pdf"));
    await fireEvent.press(screen.getByTestId("vin-sheet-pdf")); // a second tap while the first is on its way
    await act(async () => {});
    expect(mockOpenPdf).toHaveBeenCalledTimes(1);
    expect(mockOpenPdf).toHaveBeenCalledWith(expect.objectContaining({ id: "o1" }), "download", expect.objectContaining({ signal: expect.anything() }));
    await fireEvent.press(screen.getByTestId("vin-sheet-close"));
    expect(mockSetParams).toHaveBeenCalledWith({ orderId: undefined });
  });

  it("a reopen starts empty: no earlier report or Download before the new answer, and a revoked order shows nothing of it", async () => {
    const view = await render(<Route />);
    await waitFor(() => expect(screen.getByTestId("vin-sheet-pdf")).toBeTruthy());
    mockParams = {};
    await view.rerender(<Route />); // closed
    const again = deferred();
    mockGetOrder = () => again.p;
    mockParams = { orderId: "o1" };
    await view.rerender(<Route />); // the same order opened again
    expect(screen.getByTestId("vin-sheet-loading")).toBeTruthy();
    expect(screen.queryByTestId("vin-sheet-pdf")).toBeNull();
    expect(screen.queryByText("Claims on file")).toBeNull();
    await act(async () => { again.fail(Object.assign(new Error("gone"), { status: 404 })); });
    await waitFor(() => expect(screen.getByTestId("vin-sheet-error")).toBeTruthy());
    expect(screen.queryByTestId("vin-sheet-car")).toBeNull(); // not even the list's make and VIN
    expect(screen.queryByText("Accident & Claim History")).toBeNull();
    expect(screen.queryByTestId("vin-sheet-pdf")).toBeNull();
  });

  it("permission lost while opening: the 403 shows nothing of the order and offers no Download", async () => {
    const first = deferred();
    mockGetOrder = () => first.p;
    await render(<Route />);
    expect(screen.queryByTestId("vin-sheet-pdf")).toBeNull();
    await act(async () => { first.fail(Object.assign(new Error("no"), { status: 403 })); });
    await waitFor(() => expect(screen.getByText("This report isn't available.")).toBeTruthy());
    expect(screen.queryByTestId("vin-sheet-car")).toBeNull();
    expect(screen.queryByTestId("vin-sheet-pdf")).toBeNull();
  });

  it("an admin keeps the classic screen", async () => {
    mockRole = "admin";
    await render(<Route />);
    await waitFor(() => expect(screen.getByTestId("vin-report-view-pdf")).toBeTruthy());
    expect(screen.queryByTestId("vin-sheet")).toBeNull();
  });
});

describe("the report sheet's lines: approved fields only", () => {
  it("ownership: owners' names and dates and the count; nothing else from the record", () => {
    const r = reportLines({ report_type: "kredo_cartrust", result_data: { ownership_status: "populated", id_number: "8001015009087",
      phone: "082 123 4567", ownership_summary: {
        count: 2, complete: false, last_change: "2023-03-01T00:00:00Z",
        timeline: [{ name: "Sample Bank", kind: "current", role: "title_holder", date_iso: "2023-03-01T00:00:00Z" },
          { name: "J Smith", kind: "current", role: "owner", date_iso: "2023-03-01T00:00:00Z", id_number: "8001015009087" }, { name: "A Brown", kind: "previous" }] } } });
    expect(r.blocks[0].rows).toEqual([["Owners on record", "At least 2"], ["Last change of ownership", "1 Mar 2023"],
      ["Current title holder", "Sample Bank · 1 Mar 2023"], ["Current owner", "J Smith · 1 Mar 2023"], ["Previous owner", "A Brown"]]);
    expect(JSON.stringify(r)).not.toMatch(/8001015009087|082 123/);
  });

  it("ownership: title holders alone are listed with the status note, never counted as owners (#1087)", () => {
    const r = reportLines({ report_type: "kredo_cartrust", result_data: { ownership_status: "no_record", ownership_summary: {
      count: 0, timeline: [{ name: "Sample Bank", kind: "current", role: "title_holder", date_iso: "2023-03-01T00:00:00Z" }] } } });
    expect(r.blocks[0].rows).toEqual([["Current title holder", "Sample Bank · 1 Mar 2023"]]);
    expect(r.notes).toEqual(["No ownership record returned."]);
    expect(reportLines({ report_type: "kredo_cartrust", result_data: { ownership_status: "unknown" } }).blocks).toEqual([]);
    // Not populated: an owner row (should one be there) is never listed, only title holders.
    const stray = reportLines({ report_type: "kredo_cartrust", result_data: { ownership_status: "unknown", ownership_summary: {
      count: 2, last_change: "2023-03-01", timeline: [{ name: "J Smith", kind: "current", role: "owner" }] } } });
    expect(stray.blocks).toEqual([]);
  });

  it("claims: date, damage and mileage only, never the claim reference, insurer or claimant", () => {
    const r = reportLines({ report_type: "vin_history", result_data: { claims: [{ id: "CLAIM-1", insurer: "Some Insurer",
      claimant: "Jane Person", accident_date: "2022-03-01", damage_locations: ["rear"], mileage_at_claim: 1000 }] } });
    expect(r.blocks[0].rows).toEqual([["Claims on file", "1"], ["Claim · 1 Mar 2022", "Rear · 1 000 km"]]);
    expect(JSON.stringify(r)).not.toMatch(/CLAIM-1|Some Insurer|Jane Person/);
  });

  it("a spec decode shows its approved fields only: no supplier, unknown key, nested record or option list", () => {
    const r = reportLines({ report_type: "outvin", result_data: { provider: "outvin", source: "OutVIN", make: "BMW", model: "X3",
      power_kw: 140, owner_name: "Jane Person", serial_number: "X9876543", raw: { id: 1 }, options: [{ description: "Sunroof" }], options_total: 2 } });
    expect(r.blocks[0].rows).toEqual([["Make", "BMW"], ["Model", "X3"], ["Power", "140 kW"], ["Factory options", "2"]]);
    expect(JSON.stringify(r)).not.toMatch(/OutVIN|outvin|Jane Person|X9876543|Sunroof/);
  });

  it("a report type with no approved fields shows none, whatever its result holds", () => {
    const r = reportLines({ report_type: "something_new", result_data: { model: "X3", owner: "Jane Person" } });
    expect(r.blocks).toEqual([]);
  });

  it("a service history section titled with a source name is retitled", () => {
    const r = reportLines({ report_type: "kredo_service_history", result_data: { reports: { history: { sections: [{ title: "Kredo records", rows: [{ label: "Last service", value: "2024-01-01" }] }] } } } });
    expect(r.blocks).toEqual([{ title: "Details", rows: [["Last service", "2024-01-01"]] }]);
  });
});
