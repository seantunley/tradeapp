/** #510 review: the classic VIN report order screen (admins only since #623) orders as safely as the redesign. One press is
 *  one attempt (key + payload); a lost answer that can't be found stays unsure, blocks a fresh order, and Try again
 *  resends the same key and payload; two confirms send one order; an expired order is a failure; a refusal or a
 *  failed order shows the server's words. Rendered on the real screen. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import React from "react";

const NO_RECORDS = "No Accident & Claim History records were found for this VIN. Nothing was charged.";
const UNAVAILABLE = "Accident & Claim History couldn't be fetched just now. Nothing was charged. Please order it again in a few minutes.";

type Call = { path: string; body?: string };
let mockCalls: Call[] = [];
/** Holds the list of makes back, as a slow connection does right after a page reload. */
let mockMakesGate: Promise<void> | null = null;
let mockOrder: () => Promise<unknown> = () => Promise.resolve({});
let mockLookup: () => Promise<unknown> = () => Promise.reject({ status: 404 });
const mockApiFetch = jest.fn(async (path: string, init?: { body?: string }) => {
  mockCalls.push({ path, body: init?.body });
  if (path === "/api/vin-reports/makes") { if (mockMakesGate) await mockMakesGate; return { makes: ["BMW"] }; }
  if (path.startsWith("/api/vin-reports/available")) return { reports: [{ id: "vin_history", label: "Accident & Claim History", blurb: "Claims." }, { id: "kredo_cartrust", label: "Ownership", blurb: "" }] };
  if (path === "/api/vin-reports/order") return mockOrder();
  if (path.startsWith("/api/vin-reports/request/")) return mockLookup();
  return {};
});
const mockConfirm = jest.fn((..._a: unknown[]) => Promise.resolve(true));
const mockToast = { error: jest.fn(), success: jest.fn(), warning: jest.fn() };
const mockReplace = jest.fn();

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockApiFetch(path, init as never) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: mockToast }));
jest.mock("@/src/utils/vehicle-detail", () => ({ confirmAsync: (...a: unknown[]) => mockConfirm(...a) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "admin" } }) })); // classic is admin-only (#623)
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
let mockDisc: object | null = null;
let mockFocus: (() => void)[] = [];
jest.mock("@/src/features/scan/discScan", () => ({ takeScan: async () => mockDisc && { raw: "", parsed: mockDisc, photo: null }, takeScannedDisc: () => Promise.resolve(null) }));
jest.mock("@/src/utils/vinReportPdf", () => ({ openVinReportPdf: jest.fn() }));
jest.mock("@/src/components/ScreenBackButton", () => ({ __esModule: true, default: () => null }));
jest.mock("@/src/components/PopupModal", () => ({ PopupModal: ({ visible, children }: any) => (visible ? children : null) }));
jest.mock("expo-router", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
    useLocalSearchParams: () => ({}),
    useFocusEffect: (fn: () => void | (() => void)) => { mockFocus = [fn]; R.useEffect(fn, []); }, // eslint-disable-line react-hooks/exhaustive-deps
  };
});

const Screen = require("../app/(app)/vin-reports/new").default;
const orders = () => mockCalls.filter((c) => c.path === "/api/vin-reports/order");
const lookups = () => mockCalls.filter((c) => c.path.startsWith("/api/vin-reports/request/"));
const lost = () => Promise.reject(new Error("Network request failed"));

async function ready() {
  await render(<Screen />);
  await waitFor(() => expect(mockCalls.some((c) => c.path === "/api/vin-reports/makes")).toBe(true));
  await act(async () => {});
  await fireEvent.press(screen.getByTestId("vin-reports-make-select"));
  await fireEvent.press(screen.getByText("BMW"));
  await fireEvent.changeText(screen.getByTestId("vin-reports-vin-input"), "WBA8E9C50GK000001");
  await waitFor(() => expect(screen.getByTestId("vin-reports-order-vin_history")).toBeTruthy());
}
const press = async () => { await fireEvent.press(screen.getByTestId("vin-reports-order-vin_history")); await act(async () => {}); };

beforeEach(() => {
  mockCalls = [];
  mockDisc = null;
  mockMakesGate = null;
  mockConfirm.mockClear();
  mockReplace.mockClear();
  Object.values(mockToast).forEach((f) => f.mockClear());
  mockConfirm.mockImplementation(() => Promise.resolve(true));
});

describe("classic VIN report ordering (#510 review)", () => {
  it("keeps an unfound order unsure, blocks a fresh Order, and Try again resends the same key and payload", async () => {
    mockOrder = lost;
    mockLookup = () => Promise.reject({ status: 404 });
    await ready();
    await press();
    await waitFor(() => expect(screen.getByTestId("vin-unsure")).toBeTruthy());
    expect(lookups().length).toBe(1);
    expect(mockToast.success).not.toHaveBeenCalled();

    // A fresh Order is blocked while unsure: no dialog, no order.
    await press();
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(orders().length).toBe(1);

    // Check again looks the same key up; still not found stays unsure.
    await fireEvent.press(screen.getByTestId("vin-check-again"));
    await waitFor(() => expect(lookups().length).toBe(2));
    expect(lookups()[1].path).toBe(lookups()[0].path);
    expect(screen.getByTestId("vin-unsure")).toBeTruthy();

    // Try again: the same request_id and the same payload; a definite answer clears unsure.
    mockOrder = () => Promise.resolve({ order: { id: "o1", status: "completed" } });
    await fireEvent.press(screen.getByTestId("vin-try-again"));
    await waitFor(() => expect(orders().length).toBe(2));
    expect(orders()[1].body).toBe(orders()[0].body);
    const sent = JSON.parse(orders()[0].body!);
    expect(sent).toMatchObject({ make: "BMW", vin: "WBA8E9C50GK000001", report_type: "vin_history" });
    expect(lookups()[0].path).toBe(`/api/vin-reports/request/${sent.request_id}`);
    await waitFor(() => expect(screen.queryByTestId("vin-unsure")).toBeNull());
    expect(mockReplace).toHaveBeenCalledWith({ pathname: "/(app)/vin-reports/new", params: { orderId: "o1" } });
  });

  it("a second car's disc never keeps the first car's plate, mileage or make (#1499)", async () => {
    await ready();
    mockDisc = { vin: "WBA8E9C50GK000001", licenseNumber: "AAA111GP", make: "BMW" };
    await act(async () => { mockFocus[0](); });
    expect(screen.getByTestId("vin-reports-ct-plate").props.value).toBe("AAA111GP");
    await fireEvent.changeText(screen.getByTestId("vin-reports-ct-mileage"), "120000");
    mockDisc = { vin: "WBA7X1105N9K40817", licenseNumber: "BBB222GP", make: "BMW" };
    await act(async () => { mockFocus[0](); });
    expect(screen.getByTestId("vin-reports-vin-input").props.value).toBe("WBA7X1105N9K40817");
    expect(screen.getByTestId("vin-reports-ct-plate").props.value).toBe("BBB222GP");
    expect(screen.getByTestId("vin-reports-ct-mileage").props.value).toBe("");
  });

  it("an order found after another car was scanned leaves the new car's form alone (#1499)", async () => {
    mockOrder = lost;
    mockLookup = () => Promise.reject({ status: 404 });
    await ready();
    await press();
    await waitFor(() => expect(screen.getByTestId("vin-unsure")).toBeTruthy());
    mockDisc = { vin: "WBA7X1105N9K40817", licenseNumber: "BBB222GP", make: "BMW" };
    await act(async () => { mockFocus[0](); });
    mockLookup = () => Promise.resolve({ order: { id: "o5", status: "completed" } });
    await fireEvent.press(screen.getByTestId("vin-check-again"));
    await waitFor(() => expect(screen.queryByTestId("vin-unsure")).toBeNull());
    expect(screen.getByTestId("vin-reports-vin-input").props.value).toBe("WBA7X1105N9K40817");
    expect(screen.getByTestId("vin-reports-ct-plate").props.value).toBe("BBB222GP");
    expect(mockReplace).not.toHaveBeenCalled(); // the form isn't swapped for the first car's report
    expect(mockToast.success).toHaveBeenCalledWith("Report ready", expect.stringContaining("VIN WBA8E9C50GK000001: "));
  });

  it("a disc read before the list of makes has arrived still fills the make in (#1499)", async () => {
    let arrive!: () => void;
    mockMakesGate = new Promise<void>((ok) => { arrive = ok; });
    mockDisc = { vin: "WBA8E9C50GK000001", licenseNumber: "AAA111GP", make: "BMW" };
    await render(<Screen />); // the disc is read as the screen opens
    await waitFor(() => expect(screen.getByTestId("vin-reports-vin-input").props.value).toBe("WBA8E9C50GK000001"));
    mockDisc = null;
    await act(async () => { arrive(); });
    await waitFor(() => expect(screen.getByTestId("vin-reports-order-vin_history")).toBeTruthy()); // the reports for its make
  });

  it("two quick confirms send only one order", async () => {
    mockOrder = () => Promise.resolve({ order: { id: "o2", status: "completed" } });
    let resolve: (v: boolean) => void = () => {};
    mockConfirm.mockImplementation(() => new Promise<boolean>((r) => { resolve = r; }));
    await ready();
    await press();
    await press(); // the dialog is still open: the guard is already held
    await act(async () => { resolve(true); });
    await waitFor(() => expect(orders().length).toBe(1));
    expect(mockConfirm).toHaveBeenCalledTimes(1);
  });

  it("an expired order found by its key is a failure, not 'Report ready'", async () => {
    mockOrder = lost;
    mockLookup = () => Promise.resolve({ order: { id: "o3", status: "expired", error: null } });
    await ready();
    await press();
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(mockToast.error.mock.calls[0][0]).toBe("Report couldn't be ordered");
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByTestId("vin-unsure")).toBeNull();
  });

  it("a 404 shows the server's words without a lookup", async () => {
    mockOrder = () => Promise.reject({ status: 404, message: NO_RECORDS });
    await ready();
    await press();
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith("No report available", NO_RECORDS));
    expect(lookups()).toEqual([]);
  });

  it("a 502 is looked up and shows the failed order's own words", async () => {
    mockOrder = () => Promise.reject({ status: 502, message: UNAVAILABLE });
    mockLookup = () => Promise.resolve({ order: { id: "o4", status: "failed", error: UNAVAILABLE } });
    await ready();
    await press();
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(mockToast.error.mock.calls[0][1]).toContain(UNAVAILABLE);
    expect(lookups().length).toBe(1);
    expect(mockToast.success).not.toHaveBeenCalled();
  });
});
