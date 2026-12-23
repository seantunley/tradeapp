/** An admin's phone and narrow window: a read that fails says so and can be tried again. It is never shown as an empty
 *  list, a zero or an order that doesn't exist (#1499). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockFetch = jest.fn<(path: string) => Promise<any>>();
let mockParams: Record<string, string> = {};
jest.mock("@/src/api", () => ({
  apiFetch: (path: string) => mockFetch(path),
  buildAssetUrl: (p: string) => p, setRecordDealership: jest.fn(), getActingDealership: () => null, subscribeActingDealership: () => () => {},
}));
jest.mock("@/src/context/AuthContext", () => {
  const user = { id: "u1", role: "admin" };
  return { useAuth: () => ({ user }) };
});
jest.mock("@/src/components/ScreenBackButton", () => ({ __esModule: true, default: () => null }));
jest.mock("@/src/components/BrandLogo", () => ({ __esModule: true, default: () => null }));
jest.mock("@/src/components/brand/TradeAppLoading", () => ({ TradeAppLoading: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/reloadGate", () => ({ reloadGate: () => ({ check: async () => ({ fresh: false, v: null }), loaded: () => {} }) }));
jest.mock("expo-router", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
  return {
    useRouter: () => router, router, useLocalSearchParams: () => mockParams, usePathname: () => "/", useSegments: () => [],
    useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]),
  };
});

const CAR = { id: "s1", reference: "TA-000123", status: "pending", bucket: "incoming", make_name: "Toyota", model_name: "Corolla", year: 2019,
  created_at: "2026-11-19T08:30:00+00:00" };
const wait = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => { mockParams = {}; mockFetch.mockReset(); });

const SCREENS: [string, () => React.ComponentType, string, RegExp, any, string][] = [
  ["History", () => require("../app/(app)/history").default, "history-failed", /No submissions in your history|0 results/, { submissions: [CAR] }, "TA-000123"],
  ["Deal outcomes", () => require("../app/(app)/deal-outcomes").default, "outcomes-failed", /0%|No submissions in this bucket/,
    { counts: { pending: 1, deal_done: 0, no_deal: 0 }, percentages: { deal_done: 0, no_deal: 0 }, pending: [CAR], deal_done: [], no_deal: [] }, "TA-000123"],
  ["Reports", () => require("../app/(app)/vin-reports/index").default, "vin-reports-failed", /No reports yet/,
    { orders: [{ id: "o1", report_label: "Accident & Claim History", vin: "VIN1", status: "completed" }] }, "Accident & Claim History"],
  ["Submissions", () => require("../app/(app)/submissions").default, "submissions-failed", /No incoming submissions/, { submissions: [CAR], counts: { incoming: 1, priced: 0, archived: 0 } }, "TA-000123"],
];

test.each(SCREENS)("%s: a failed read says so, and Try again loads it", async (_name, load, id, empty, answer, shown) => {
  mockFetch.mockRejectedValue(new Error("offline"));
  const Screen = load();
  const view = await render(<Screen />);
  await wait(400);  // past the search's pause for typing
  expect(screen.getByTestId(id)).toBeTruthy();
  expect(screen.queryByText(empty)).toBeNull();
  mockFetch.mockImplementation(async () => answer);
  await fireEvent.press(screen.getByTestId(`${id}-retry`));
  await wait();
  expect(screen.queryByTestId(id)).toBeNull();
  expect(screen.getAllByText(shown, { exact: false }).length).toBeGreaterThan(0);
  await view.unmount();
});

test("History: one read per pause in typing, and a slow answer to an older search never replaces a newer one's", async () => {
  const held: Record<string, (rows: any[]) => void> = {};
  const paths = () => mockFetch.mock.calls.map(([p]) => p);
  mockFetch.mockImplementation((path) => new Promise((r) => { held[path] = (rows) => r({ submissions: rows }); }));
  const Screen = require("../app/(app)/history").default;
  const view = await render(<Screen />);
  await wait(400);
  expect(paths()).toEqual(["/api/history"]); // opening reads once
  const type = async (text: string) => { await fireEvent.changeText(screen.getByTestId("history-search"), text); };
  for (const text of ["B", "BM", "BMW"]) await type(text);
  await wait(400);
  for (const text of ["BMW ", "BMW X", "BMW X5"]) await type(text);
  await wait(400);
  expect(paths()).toEqual(["/api/history", "/api/history?q=BMW", "/api/history?q=BMW+X5"]);
  await act(async () => { held["/api/history?q=BMW+X5"]([{ ...CAR, id: "x5", reference: "TA-X5" }]); });
  await act(async () => { held["/api/history?q=BMW"]([{ ...CAR, id: "318", reference: "TA-318" }]); held["/api/history"]([CAR]); });
  expect(screen.getByText("TA-X5")).toBeTruthy();
  expect(screen.queryByText("TA-318")).toBeNull();
  expect(screen.queryByText("TA-000123")).toBeNull();
  expect(screen.getByText("1 result")).toBeTruthy();
  await view.unmount();
});

test("a pending report is read again by pulling down or Check again, and stays on screen while it is", async () => {
  mockParams = { orderId: "o1" };
  let status = "pending", reads = 0, offline = false;
  mockFetch.mockImplementation(async (path) => {
    if (path !== "/api/vin-reports/o1") return { makes: [] };
    reads++;
    if (offline) throw new Error("offline");
    return { order: { id: "o1", report_label: "Factory options", vin: "VIN1", status, result_data: {} } };
  });
  const Screen = require("../app/(app)/vin-reports/new").default;
  const view = await render(<Screen />);
  await wait();
  expect(reads).toBe(1); // nothing is read again on its own
  offline = true;
  await fireEvent.press(screen.getByTestId("vin-order-check"));
  await wait();
  expect(screen.getByTestId("vin-order-stale")).toBeTruthy();
  expect(screen.getByText("Factory options")).toBeTruthy();
  offline = false;
  status = "completed";
  await act(async () => { screen.getByTestId("vin-order-scroll").props.refreshControl.props.onRefresh(); });
  await wait();
  expect(reads).toBe(3);
  expect(screen.getByText("COMPLETED")).toBeTruthy();
  expect(screen.queryByTestId("vin-order-check")).toBeNull();
  await view.unmount();
});

test("Reports names the reports without a price: prices live in Billing", async () => {
  mockFetch.mockImplementation(async () => ({ orders: [] }));
  const Screen = require("../app/(app)/vin-reports/index").default;
  const view = await render(<Screen />);
  await wait();
  expect(screen.getByText("Accident & Claim History")).toBeTruthy();
  expect(screen.queryByText(/^R\d|^Free$/)).toBeNull();
  await view.unmount();
});

test("a report order that couldn't be read is not called missing; one the server doesn't have is", async () => {
  mockParams = { orderId: "o1" };
  mockFetch.mockImplementation(async (path) => { if (path === "/api/vin-reports/makes") return { makes: [] }; throw new Error("offline"); });
  const Screen = require("../app/(app)/vin-reports/new").default;
  const view = await render(<Screen />);
  await wait();
  expect(screen.queryByText("Order not found.")).toBeNull();
  mockFetch.mockImplementation(async (path) => { if (path === "/api/vin-reports/makes") return { makes: [] }; throw Object.assign(new Error("gone"), { status: 404 }); });
  await fireEvent.press(screen.getByTestId("vin-order-failed-retry"));
  await wait();
  expect(screen.getByText("Order not found.")).toBeTruthy();
  await view.unmount();
});
