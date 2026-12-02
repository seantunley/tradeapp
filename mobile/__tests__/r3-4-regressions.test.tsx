/**
 * Runtime checks for the code changed to clear the TypeScript errors (#36 R3-4): zero type errors does not prove the
 * behaviour, so each change is exercised here. Report purchase and confirmation, licence-disc scan attachment, the
 * CarTrust PDF, the billing form fields, the home hero video and the cover tabs at phone width.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react-native";
import { Alert } from "react-native";
import * as WebBrowser from "expo-web-browser";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { storage } from "@/src/utils/storage";
import { SCAN_BUFFER_KEY, SCAN_PHOTO_KEY } from "@/src/features/vehicle/constants";

type Route = (path: string, init?: { method?: string; body?: string }) => unknown;
let mockRoute: Route = () => ({});
const mockApiFetch = jest.fn((path: string, init?: { method?: string; body?: string }) => Promise.resolve(mockRoute(path, init)));
const mockGrantedUrl = jest.fn(async (path: string, query: string) => `https://api.test${path}?${query}&grant=g1`);
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true, setParams: jest.fn() };
const mockPlayer = { play: jest.fn(), pause: jest.fn(), loop: false, muted: true };
let mockHeroTime: { currentTime: number } = { currentTime: 0 };
let mockVideoProps: Record<string, unknown> = {};

jest.mock("@/src/api", () => ({
  TOKEN_KEY: "app.auth.token",
  withSession: async (init: object = {}) => init,
  setUnauthorizedHandler: jest.fn(),
  buildAssetUrl: (p: string) => p,
  openAuthedPdf: jest.fn(),
  apiFetch: (path: string, init?: { method?: string; body?: string }) => mockApiFetch(path, init),
  grantedUrl: (path: string, query: string) => mockGrantedUrl(path, query),
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "adm", role: "admin", email: "admin@example.com", is_cover_agent: true }, loading: false, refresh: jest.fn(), logout: jest.fn(), setUser: jest.fn() }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("expo-router", () => {
  const React = require("react");
  return {
    useRouter: () => mockRouter,
    router: mockRouter,
    useLocalSearchParams: () => ({}),
    useFocusEffect: (fn: () => void | (() => void)) => React.useEffect(fn, []),
    usePathname: () => "/",
    useSegments: () => [],
    Link: ({ children }: { children: React.ReactNode }) => children,
    Stack: Object.assign(({ children }: { children?: React.ReactNode }) => children ?? null, { Screen: () => null }),
    Redirect: () => null,
  };
});
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: jest.fn(async () => ({ type: "opened" })),
  WebBrowserPresentationStyle: { PAGE_SHEET: "pageSheet" },
}));
jest.mock("expo-video", () => ({
  useVideoPlayer: (_src: unknown, setup?: (p: unknown) => void) => {
    setup?.(mockPlayer);
    return mockPlayer;
  },
  VideoView: function VideoView(props: Record<string, unknown>) {
    mockVideoProps = props;
    return null;
  },
}));
jest.mock("expo", () => ({ ...jest.requireActual<object>("expo"), useEvent: () => mockHeroTime }));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({ width: 360, height: 760, scale: 2, fontScale: 1 }),
}));

const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
// Messages are toasts now (no dialog); only questions use Alert.
const { toast } = require("@/src/components/feedback/toast");
const toastSuccess = jest.spyOn(toast, "success");
const toastWarning = jest.spyOn(toast, "warning");
const calls = (method: string) => mockApiFetch.mock.calls.filter(([, init]) => (init?.method || "GET") === method);

beforeEach(async () => {
  mockApiFetch.mockClear();
  mockGrantedUrl.mockClear();
  mockRouter.setParams.mockClear();
  alert.mockClear();
  jest.mocked(WebBrowser.openBrowserAsync).mockClear();
  mockRoute = () => ({});
  await AsyncStorage.clear();
});

describe("report purchase", () => {
  const { useVehicleDocuments } = require("@/src/features/vehicle/hooks/useVehicleDocuments");
  const base = () => ({
    id: "sub-1", sub: { id: "sub-1", report_orders: [{ id: "o0", type: "car_vertical" }] }, colors: {}, router: mockRouter,
    setSub: jest.fn(), setDeleting: jest.fn(), setOrderingReportType: jest.fn(), setConfirmReport: jest.fn(),
    setDownloadingPdf: jest.fn(), fetchKredoHistory: jest.fn(async () => {}), orderCartrust: jest.fn(async () => {}),
  });

  test("a confirmed report is ordered with the accepted charge and added to the list", async () => {
    const prev = { ...base(), confirmReport: { type: "lightstone_verification", name: "Lightstone Verification", cost_zar: 150 } };
    mockRoute = () => ({ order: { id: "o1", type: "lightstone_verification" } });
    const { result } = await renderHook(() => useVehicleDocuments(prev as never));
    await act(() => result.current.submitReportOrder());
    expect(mockApiFetch).toHaveBeenCalledWith("/api/submissions/sub-1/reports", {
      method: "POST", body: JSON.stringify({ type: "lightstone_verification", accepted_charge: true }),
    });
    expect(prev.setOrderingReportType.mock.calls).toEqual([["lightstone_verification"], [null]]);
    expect(prev.setSub).toHaveBeenCalledWith({
      id: "sub-1", report_orders: [{ id: "o1", type: "lightstone_verification" }, { id: "o0", type: "car_vertical" }],
    });
    expect(toastSuccess).toHaveBeenCalledWith("Report Ordered", expect.stringContaining("R150 plus VAT"));
  });

  test("Kredo VIN history uses its live lookup, not the reports endpoint", async () => {
    const prev = { ...base(), confirmReport: { type: "kredo_vin_history", name: "VIN history", cost_zar: 100 } };
    mockRoute = () => ({ submission: { id: "sub-1" } });
    const { result } = await renderHook(() => useVehicleDocuments(prev as never));
    await act(() => result.current.submitReportOrder());
    expect(prev.fetchKredoHistory).toHaveBeenCalledWith(true, { skipConfirm: true });
    expect(calls("POST")).toHaveLength(0);
    expect(prev.setOrderingReportType.mock.calls).toEqual([["kredo_vin_history"], [null]]);
  });

  test("the confirmation shows the name and price, and Accept orders", async () => {
    const { ConfirmReportModal } = require("@/src/components/vehicle/modals/ReportModals");
    const onConfirm = jest.fn();
    await render(
      <ConfirmReportModal visible report={{ type: "car_vertical", name: "carVertical", cost_zar: 90 }} ordering={false}
        onCancel={jest.fn()} onConfirm={onConfirm} colors={{}} styles={{}} />,
    );
    expect(screen.getByText("carVertical")).toBeTruthy();
    expect(screen.getByText(/R90 excl\. VAT/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("confirm-report-order"));
    expect(onConfirm).toHaveBeenCalled();
  });
});

describe("vehicle actions", () => {
  const { useVehicleActions } = require("@/src/features/vehicle/hooks/useVehicleActions");
  const base = (over: Record<string, unknown>) => ({
    id: "sub-1", router: mockRouter, sub: { id: "sub-1", photos: {} }, setSub: jest.fn(), setExpired: jest.fn(),
    cartrust: { status: "complete" }, ...over,
  });

  test("a stashed licence-disc scan is attached once and the stash is cleared", async () => {
    await storage.setItem(SCAN_BUFFER_KEY, "%MVL1CC%0154%4025T0AB%1%");
    await storage.setItem(SCAN_PHOTO_KEY, "data:image/jpeg;base64,AAAA");
    mockRoute = (path, init) => (init?.method === "PATCH" ? { submission: { id: "sub-1" }, vin: "AHTBB3HE300012345" } : { submission: { id: "sub-1" } });
    await renderHook(() => useVehicleActions(base({ attach: "1" }) as never));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Licence disc attached", expect.stringContaining("AHTBB3HE300012345")));
    const [[path, init]] = calls("PATCH");
    expect(path).toBe("/api/submissions/sub-1/license-disk");
    expect(JSON.parse(init!.body!)).toEqual({ license_disk_data: "%MVL1CC%0154%4025T0AB%1%", license_disk_photo: "data:image/jpeg;base64,AAAA" });
    expect(await storage.getItem(SCAN_BUFFER_KEY, "")).toBe("");
    expect(mockRouter.setParams).toHaveBeenCalledWith({ attach: undefined });
  });

  test("with nothing stashed, the dealer is told and nothing is sent", async () => {
    await renderHook(() => useVehicleActions(base({ attach: "1" }) as never));
    await waitFor(() => expect(toastWarning).toHaveBeenCalledWith("No scan detected", expect.any(String)));
    expect(calls("PATCH")).toHaveLength(0);
  });

  test("the CarTrust PDF opens in the in-app browser with a download grant, never the token", async () => {
    const { result } = await renderHook(() => useVehicleActions(base({}) as never));
    await act(() => result.current.openCartrust());
    expect(mockGrantedUrl).toHaveBeenCalledWith("/api/kredo/cartrust/pdf/sub-1", expect.stringMatching(/^t=\d+$/));
    const [url, opts] = jest.mocked(WebBrowser.openBrowserAsync).mock.calls[0];
    expect(url).toMatch(/^https:\/\/api\.test\/api\/kredo\/cartrust\/pdf\/sub-1\?t=\d+&grant=g1$/);
    expect(opts).toMatchObject({ presentationStyle: "pageSheet" });
  });

  test("without a loaded submission the CarTrust opener does nothing", async () => {
    const { result } = await renderHook(() => useVehicleActions(base({ sub: null }) as never));
    await act(() => result.current.openCartrust());
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });
});

test("billing form fields: edited company details are saved as typed", async () => {
  mockRoute = (path, init) => {
    if (path === "/api/admin/billing/overview") return { dealerships: [] };
    if (path === "/api/admin/company-settings" && !init?.method) return { settings: { trading_name: "Old Co", vat_rate_percent: 15 } };
    return {};
  };
  const Cockpit = require("@/src/components/AdminBillingCockpit").default;
  await render(<Cockpit />);
  await fireEvent.press(screen.getByText("Company details"));
  await fireEvent.changeText(await screen.findByDisplayValue("Old Co"), "TradeAPP (Pty) Ltd");
  await fireEvent.changeText(screen.getByDisplayValue("15"), "15.5");
  await fireEvent.press(screen.getByTestId("company-settings-submit"));
  await waitFor(() => expect(calls("PUT")).toHaveLength(1));
  expect(JSON.parse(calls("PUT")[0][1]!.body!)).toEqual({ trading_name: "TradeAPP (Pty) Ltd", vat_rate_percent: 15.5 });
});

test("billing overview: Load more follows the cursor and the notice keeps incomplete totals", async () => {
  const row = (id: string, extra = {}) => ({ id, name: id, wallet_balance_zar: 1, wallet_usage_zar: 0, wallet_credits_zar: 0, suspended: false, ...extra });
  mockRoute = (path) => {
    if (path === "/api/admin/billing/overview")
      return { dealerships: [row("A", { totals_complete: false, malformed_invoice_count: 2 })], total: 2, truncated: true,
               next: { name: "A", id: "A" }, malformed_invoices: 2, orphan_invoices: 1 };
    if (path === "/api/admin/billing/overview?after_name=A&after_id=A")
      return { dealerships: [row("B")], total: 2, truncated: false, next: null, malformed_invoices: 2, orphan_invoices: 1 };
    if (path.endsWith("/billing-summary"))
      return { dealership: { id: "A", name: "A" }, wallet: { balance_zar: 1, credits_zar: 0, usage_zar: 0, refunds_zar: 0, suspended: false }, invoices: [], payments: [], refunds: [] };
    return {};
  };
  const Cockpit = require("@/src/components/AdminBillingCockpit").default;
  await render(<Cockpit />);
  expect(await screen.findByText(/Showing 1 of 2 dealerships\..*2 unpaid invoice.*1 unpaid invoice/)).toBeTruthy();
  expect(screen.getByText("Unknown  +2 invalid")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("billing-load-more"));
  await waitFor(() => expect(screen.getByTestId("billing-row-B")).toBeTruthy());
  expect(screen.getByTestId("billing-row-A")).toBeTruthy();                       // appended, not replaced
  expect(screen.queryByTestId("billing-load-more")).toBeNull();
  expect(screen.getByTestId("billing-overview-notice").props.children).not.toMatch(/Showing/);
  expect(screen.getByTestId("billing-overview-notice").props.children).toMatch(/not in the totals/);
});

test("home hero video: no fullscreen, and it freezes on the logo frame", async () => {
  mockPlayer.pause.mockClear();
  mockHeroTime = { currentTime: 0 };
  const Home = require("@/app/(app)/index").default;
  await render(<Home />);
  expect(mockVideoProps.fullscreenOptions).toEqual({ enable: false });
  expect(mockVideoProps).not.toHaveProperty("allowsFullscreen");
  expect(mockPlayer.pause).not.toHaveBeenCalled();
  mockHeroTime = { currentTime: 7.6 };
  await screen.rerender(<Home />);
  expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
});

test("cover tabs at phone width keep each label on one line", async () => {
  const given = Array.from({ length: 27 }, (_, i) => ({ id: `c${i}`, my_cover: { price: 100000 } }));
  mockRoute = (path) => (path === "/api/cover/submissions" ? { submissions: given } : { submissions: [] });
  const Cover = require("@/app/(app)/cover").default;
  await render(<Cover />);
  const label = await within(screen.getByTestId("cover-tab-given")).findByText("Cover given · 27");
  expect(label.props.numberOfLines).toBe(1);
  for (const id of ["cover-tab-available", "cover-tab-declined"]) {
    const texts = within(screen.getByTestId(id)).getAllByText(/·/);
    expect(texts.every((t) => t.props.numberOfLines === 1)).toBe(true);
  }
});
