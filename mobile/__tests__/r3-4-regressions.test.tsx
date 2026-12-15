/**
 * Runtime checks for the code changed to clear the TypeScript errors (#36 R3-4): zero type errors does not prove the
 * behaviour, so each change is exercised here. Report purchase and confirmation, licence-disc scan attachment, the
 * CarTrust PDF and the home hero video. (The classic cover tabs went with the classic Give cover list, #622.)
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { useState } from "react";
import { Alert } from "react-native";
import * as WebBrowser from "expo-web-browser";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { storage } from "@/src/utils/storage";
import { stashScan } from "@/src/features/scan/discScan";

type Route = (path: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => unknown;
let mockRoute: Route = () => ({});
const mockApiFetch = jest.fn((path: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => Promise.resolve(mockRoute(path, init)));
const mockGrantedUrl = jest.fn(async (path: string, query: string) => `https://api.test${path}?${query}&grant=g1`);
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true, setParams: jest.fn() };
const mockPlayer = { play: jest.fn(), pause: jest.fn(), loop: false, muted: true };
let mockHeroTime: { currentTime: number } = { currentTime: 0 };
let mockVideoProps: Record<string, unknown> = {};

// The screen's focus: run on mount and again when its callback changes (as while focused), and `refocus` runs the latest
// one again, as coming back to the screen does (#540).
const mockFocus: { current?: { fn: () => void | (() => void); undo: void | (() => void) } } = {};
const refocus = async () => {
  await act(async () => {
    const f = mockFocus.current!;
    if (typeof f.undo === "function") f.undo();
    f.undo = f.fn();
  });
};
const mockUser = { id: "adm" };
const mockActing = { id: null as string | null }; // the acting dealership (api.ts getActingDealership)

jest.mock("@/src/api", () => ({
  TOKEN_KEY: "app.auth.token",
  getActingDealership: () => mockActing.id,
  subscribeActingDealership: () => () => {},
  withSession: async (init: object = {}) => init,
  setUnauthorizedHandler: jest.fn(),
  buildAssetUrl: (p: string) => p,
  openAuthedPdf: jest.fn(),
  apiFetch: (path: string, init?: { method?: string; body?: string }) => mockApiFetch(path, init),
  grantedUrl: (path: string, query: string) => mockGrantedUrl(path, query),
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: mockUser.id, role: "admin", email: "admin@example.com", is_cover_agent: true }, loading: false, refresh: jest.fn(), logout: jest.fn(), setUser: jest.fn() }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("expo-router", () => {
  const React = require("react");
  return {
    useRouter: () => mockRouter,
    router: mockRouter,
    useLocalSearchParams: () => ({}),
    useFocusEffect: (fn: () => void | (() => void)) =>
      React.useEffect(() => {
        const focus = { fn, undo: fn() };
        mockFocus.current = focus;
        return () => { if (typeof focus.undo === "function") focus.undo(); };
      }, [fn]),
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
const toastError = jest.spyOn(toast, "error");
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

  test("a confirmed report is ordered and added to the list", async () => {
    const prev = { ...base(), confirmReport: { type: "lightstone_verification", name: "Lightstone Verification" } };
    mockRoute = () => ({ order: { id: "o1", type: "lightstone_verification" } });
    const { result } = await renderHook(() => useVehicleDocuments(prev as never));
    await act(() => result.current.submitReportOrder());
    expect(mockApiFetch).toHaveBeenCalledWith("/api/submissions/sub-1/reports", {
      method: "POST", body: JSON.stringify({ type: "lightstone_verification" }),
    });
    expect(prev.setOrderingReportType.mock.calls).toEqual([["lightstone_verification"], [null]]);
    expect(prev.setSub).toHaveBeenCalledWith({
      id: "sub-1", report_orders: [{ id: "o1", type: "lightstone_verification" }, { id: "o0", type: "car_vertical" }],
    });
    expect(toastSuccess).toHaveBeenCalledWith("Report Ordered", expect.stringContaining("Lightstone Verification has been ordered"));
  });

  test.each([
    ["outvin_spec", "No factory options are on file for this VIN yet. Not all models are covered; try again in a few weeks. Nothing was charged.", "No factory data for this VIN", "a few weeks"],
    ["outvin_spec", "This VIN couldn't be decoded just now. Nothing was charged.", "Factory lookup unavailable", "a few minutes"],
    ["outvin_spec", "The factory options report couldn't be fetched just now. Nothing was charged.", "Factory lookup unavailable", "a few minutes"],
    ["mb_options", "No Mercedes-Benz factory data is on file for this VIN.", "No factory data for this VIN", "a few weeks"],
    ["landrover_osh", "Nothing was found for this VIN.", "No records for this VIN", "Check the VIN"],
  ])("a no-charge result for %s has one clear next step: %s", async (type, message, title, next) => {
    const prev = { ...base(), confirmReport: { type, name: "Report" } };
    mockRoute = () => { throw Object.assign(new Error(message), { status: 404 }); };
    const notice = jest.spyOn(toast, "reportUnavailable");
    toastError.mockClear();
    try {
      const { result } = await renderHook(() => useVehicleDocuments(prev as never));
      await act(() => result.current.submitReportOrder());
      expect(notice).toHaveBeenCalledWith(title, expect.stringContaining(next));
      expect(toastError).not.toHaveBeenCalled();
      expect(prev.setConfirmReport).toHaveBeenCalledWith(null);
      expect(prev.setOrderingReportType).toHaveBeenLastCalledWith(null);
      expect(prev.setSub).not.toHaveBeenCalled();
      expect(calls("POST")).toHaveLength(1);
    } finally { notice.mockRestore(); }
  });

  test.each<[number, string]>([[404, "Valuation not found"], [404, "HTTP 404"], [502, "Service unavailable"]])(
    "a real report error (%s, %s) never promises no charge", async (status, message) => {
      const prev = { ...base(), confirmReport: { type: "outvin_spec", name: "Report" } };
      const error = Object.assign(new Error(message), { status });
      mockRoute = () => { throw error; };
      const notice = jest.spyOn(toast, "reportUnavailable");
      toastError.mockClear();
      try {
        const { result } = await renderHook(() => useVehicleDocuments(prev as never));
        await act(() => result.current.submitReportOrder());
        expect(notice).not.toHaveBeenCalled();
        expect(toastError).toHaveBeenCalledWith("Couldn't order the report", error);
      } finally { notice.mockRestore(); }
    });

  test("Kredo VIN history uses its live lookup, not the reports endpoint", async () => {
    const prev = { ...base(), confirmReport: { type: "kredo_vin_history", name: "VIN history" } };
    mockRoute = () => ({ submission: { id: "sub-1" } });
    const { result } = await renderHook(() => useVehicleDocuments(prev as never));
    await act(() => result.current.submitReportOrder());
    expect(prev.fetchKredoHistory).toHaveBeenCalledWith(true);
    expect(calls("POST")).toHaveLength(0);
    expect(prev.setOrderingReportType.mock.calls).toEqual([["kredo_vin_history"], [null]]);
  });

  test("the confirmation shows the name, and Accept orders", async () => {
    const { ConfirmReportModal } = require("@/src/components/vehicle/modals/ReportModals");
    const onConfirm = jest.fn();
    await render(
      <ConfirmReportModal visible report={{ type: "car_vertical", name: "carVertical" }} ordering={false}
        onCancel={jest.fn()} onConfirm={onConfirm} colors={{}} styles={{}} />,
    );
    expect(screen.getByText("carVertical")).toBeTruthy();
    expect(screen.queryByText(/excl\. VAT/)).toBeNull();
    await fireEvent.press(screen.getByTestId("confirm-report-order"));
    expect(onConfirm).toHaveBeenCalled();
  });
});

describe("vehicle actions", () => {
  const { useVehicleActions } = require("@/src/features/vehicle/hooks/useVehicleActions");
  const base = (over: Record<string, unknown>) => ({
    id: "sub-1", router: mockRouter, sub: { id: "sub-1", photos: {} }, setSub: jest.fn(), setExpired: jest.fn(),
    cartrust: { status: "complete" }, loadSub: jest.fn(), ...over,
  });
  const hook = (over: Record<string, unknown>) => {
    const prev = base(over); // the same props each render, as the screen's are, so the focus runs once
    return renderHook(() => useVehicleActions(prev as never));
  };

  test("opening the car doesn't download the full record again (#539)", async () => {
    // The open already reads the light record (useVehicleData); the focus refresh used to fetch the full one, with
    // every photo (2.9 MB, 2.3 s on the owner's line), each time a car opened.
    const loadSub = jest.fn();
    await hook({ loadSub });
    await act(async () => undefined);
    expect(calls("GET").filter(([path]) => /^\/api\/submissions\/sub-1(\?|$)/.test(path))).toHaveLength(0);
    expect(loadSub).not.toHaveBeenCalled();                        // the first focus is the open itself
  });

  test("a stashed licence-disc scan is attached once and the stash is cleared", async () => {
    await stashScan({ raw: "%MVL1CC%0154%4025T0AB%1%", parsed: null, photo: "data:image/jpeg;base64,AAAA" }, { owner: "adm", target: "attach:sub-1" });
    mockRoute = (path, init) => (init?.method === "PATCH" ? { submission: { id: "sub-1" }, vin: "AHTBB3HE300012345" } : { submission: { id: "sub-1" } });
    const loadSub = jest.fn();
    await hook({ attach: "1", loadSub });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Licence disc attached", expect.stringContaining("AHTBB3HE300012345")));
    expect(loadSub).toHaveBeenCalledTimes(1);                      // the refresh follows the PATCH (#540 review)
    expect(mockApiFetch.mock.invocationCallOrder[0]).toBeLessThan(loadSub.mock.invocationCallOrder[0]);
    const [[path, init]] = calls("PATCH");
    expect(path).toBe("/api/submissions/sub-1/license-disk");
    expect(JSON.parse(init!.body!)).toEqual({ license_disk_data: "%MVL1CC%0154%4025T0AB%1%", license_disk_photo: "data:image/jpeg;base64,AAAA" });
    expect(await storage.getItem("app.scan.stash", "")).toBe("");
    expect(mockRouter.setParams).toHaveBeenCalledWith({ attach: undefined });
  });

  test("a scan another account left on this device is never attached (#240)", async () => {
    await stashScan({ raw: "%MVL1CC%0154%4025T0AB%1%", parsed: null, photo: null }, { owner: "someone-else", target: "attach:sub-1" });
    await hook({ attach: "1" });
    await waitFor(() => expect(toastWarning).toHaveBeenCalledWith("No scan detected", expect.any(String)));
    expect(calls("PATCH")).toHaveLength(0);
    expect(await storage.getItem("app.scan.stash", "")).toBe("");
  });

  test("with nothing stashed, the dealer is told and nothing is sent", async () => {
    await hook({ attach: "1" });
    await waitFor(() => expect(toastWarning).toHaveBeenCalledWith("No scan detected", expect.any(String)));
    expect(calls("PATCH")).toHaveLength(0);
  });

  test("the CarTrust PDF opens in the in-app browser with a download grant, never the token", async () => {
    const { result } = await hook({});
    await act(() => result.current.openCartrust());
    expect(mockGrantedUrl).toHaveBeenCalledWith("/api/kredo/cartrust/pdf/sub-1", expect.stringMatching(/^t=\d+$/));
    const [url, opts] = jest.mocked(WebBrowser.openBrowserAsync).mock.calls[0];
    expect(url).toMatch(/^https:\/\/api\.test\/api\/kredo\/cartrust\/pdf\/sub-1\?t=\d+&grant=g1$/);
    expect(opts).toMatchObject({ presentationStyle: "pageSheet" });
  });

  test("without a loaded submission the CarTrust opener does nothing", async () => {
    const { result } = await hook({ sub: null });
    await act(() => result.current.openCartrust());
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });
});

describe("the focus refresh and the licence-disc attach on the screen (#540 review)", () => {
  // The screen as it runs: the record's state, useVehicleData's guarded loads and the focus refresh together. Every
  // request waits until the test answers it, so the answers can come in any order.
  const { useVehicleActions } = require("@/src/features/vehicle/hooks/useVehicleActions");
  const { useVehicleData } = require("@/src/features/vehicle/hooks/useVehicleData");
  const noop = () => {};
  function useScreen({ id, attach }: { id: string; attach?: string }) {
    const [sub, setSub] = useState<any>(null);
    const [, setLoading] = useState(true);
    const s = {
      id, attach, router: mockRouter, isAdmin: false, isCoverMode: false, sub, setSub, setLoading, kredoHistory: null,
      setKredoHistory: noop, setKredoLoading: noop, setCoverOffers: noop, setCoverOffersOpen: noop,
      setPriceHistoryOpen: noop, setCoverMeta: noop, cartrust: null, setCartrust: noop,
    };
    useVehicleActions({ ...s, ...useVehicleData(s as never) } as never);
    return sub;
  }
  type Held = { path: string; method: string; signal?: AbortSignal; resolve: (v: unknown) => void; reject: (e: unknown) => void };
  let held: Held[] = [];
  const hold: Route = (path, init) =>
    new Promise((resolve, reject) => { held.push({ path, method: init?.method || "GET", signal: init?.signal, resolve, reject }); });
  const take = async (match: (h: Held) => boolean) => {
    await waitFor(() => expect(held.some(match)).toBe(true));
    const h = held.find(match)!;
    held = held.filter((x) => x !== h);
    return h;
  };
  const reply = async (h: Held, v: unknown) => { await act(async () => { h.resolve(v); }); };
  const light = (id: string) => (h: Held) => h.path === `/api/submissions/${id}?light=1&recon_links=1`;
  const lightReads = (id: string) => calls("GET").filter(([p]) => p === `/api/submissions/${id}?light=1&recon_links=1`);
  const fullReads = () => calls("GET").filter(([p]) => /^\/api\/submissions\/[^/?]+$/.test(p));
  const before = { submission: { id: "sub-1", vin: "TBC", license_disk_photo: "disc-old" } };
  const after = { submission: { id: "sub-1", vin: "AHTBB3HE300012345", license_disk_photo: "disc-new" }, vin: "AHTBB3HE300012345" };
  const stash = () => stashScan({ raw: "%MVL1CC%0154%4025T0AB%1%", parsed: null, photo: "data:image/jpeg;base64,AAAA" }, { owner: "adm", target: "attach:sub-1" });

  // The stashed scan, read only when the test answers (its storage read is otherwise too quick to come between).
  const discScan = require("@/src/features/scan/discScan");
  let scans: ((v: unknown) => void)[] = [];
  let scanSpy: { mockRestore: () => void } | null = null;
  const holdScans = () => (scanSpy =
    jest.spyOn(discScan, "takeScan").mockImplementation(() => new Promise((resolve) => { scans.push(resolve); })));
  const scanned = { raw: "%MVL1CC%0154%4025T0AB%1%", parsed: null, photo: "data:image/jpeg;base64,AAAA" };
  const giveScan = async (i: number) => { await act(async () => { scans[i](scanned); }); };
  /** Nothing the cancelled run could do: no record, toast, refresh or param change. */
  const quiet = (screenHook: { result: { current: unknown } }, shown: unknown) => {
    expect(screenHook.result.current).toEqual(shown);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(toastWarning).not.toHaveBeenCalled();
    expect(mockRouter.setParams).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    held = [];
    scans = [];
    mockUser.id = "adm";
    mockActing.id = "DA";
    mockRoute = hold;
    toastSuccess.mockClear();
    toastError.mockClear();
    toastWarning.mockClear();
  });
  afterEach(() => {
    scanSpy?.mockRestore();
    scanSpy = null;
    mockActing.id = null;
  });

  test("a switch of acting dealership while the scan is read: nothing is sent or shown for the old one", async () => {
    holdScans();
    const screenHook = await renderHook(useScreen, { initialProps: { id: "sub-1", attach: "1" } as { id: string; attach?: string } });
    await waitFor(() => expect(scans).toHaveLength(1));
    const opened = await take(light("sub-1"));
    mockActing.id = "DB";
    await screenHook.rerender({ id: "sub-1", attach: "1" });
    expect(opened.signal?.aborted).toBe(true);                     // the switch reads the car again (useVehicleData)
    await waitFor(() => expect(scans).toHaveLength(2));          // the new scope's own run
    const fresh = { submission: { id: "sub-1", vin: "TBC" } };
    await reply(await take(light("sub-1")), fresh);
    await giveScan(0);                                           // the old run's scan answers late
    expect(calls("PATCH")).toHaveLength(0);
    quiet(screenHook, fresh.submission);
  });

  test.each([
    ["succeeds", (h: Held) => h.resolve(after)],
    ["fails", (h: Held) => h.reject(Object.assign(new Error("HTTP 500"), { status: 500 }))],
  ])("a switch of acting dealership while the PATCH is out, and it %s: the old run does nothing", async (_how, answer) => {
    holdScans();
    const screenHook = await renderHook(useScreen, { initialProps: { id: "sub-1", attach: "1" } as { id: string; attach?: string } });
    await waitFor(() => expect(scans).toHaveLength(1));
    await take(light("sub-1"));                                    // the open's read, left unanswered
    await giveScan(0);
    const patch = await take((h) => h.method === "PATCH");
    mockApiFetch.mockClear();
    mockActing.id = "DB";
    await screenHook.rerender({ id: "sub-1", attach: "1" });
    const fresh = { submission: { id: "sub-1", vin: "TBC" } };
    await reply(await take(light("sub-1")), fresh);
    await act(async () => { answer(patch); });
    quiet(screenHook, fresh.submission);
    expect(lightReads("sub-1")).toHaveLength(1);                  // the new scope's read only: no refresh from the old run
  });

  test("another car opened while the PATCH is out: the old car's answer is never shown there", async () => {
    holdScans();
    const screenHook = await renderHook(useScreen, { initialProps: { id: "sub-1", attach: "1" } as { id: string; attach?: string } });
    await waitFor(() => expect(scans).toHaveLength(1));
    await giveScan(0);
    const patch = await take((h) => h.method === "PATCH");
    mockApiFetch.mockClear();
    await screenHook.rerender({ id: "sub-2" });
    const other = { submission: { id: "sub-2", vin: "TBC" } };
    await reply(await take(light("sub-2")), other);
    await reply(patch, after);
    quiet(screenHook, other.submission);
    expect(lightReads("sub-1")).toHaveLength(0);
    expect(lightReads("sub-2")).toHaveLength(1);
  });

  test("back from the scanner (attach=1): an older read answering after the PATCH can't put the old car back", async () => {
    const screenHook = await renderHook(useScreen, { initialProps: { id: "sub-1" } as { id: string; attach?: string } });
    await reply(await take(light("sub-1")), before);
    const oldMedia = await take((h) => h.path === "/api/submissions/sub-1/media"); // the open's photos, still loading
    await stash();
    await screenHook.rerender({ id: "sub-1", attach: "1" });
    const patch = await take((h) => h.method === "PATCH");
    const readsBeforePatch = held.filter(light("sub-1")); // a refresh started with the attach (as at 11dba1a)
    await reply(patch, after);
    for (const h of readsBeforePatch) await reply(h, before);
    await reply(oldMedia, { media: { license_disk_photo: "disc-old" } });
    expect(screenHook.result.current).toMatchObject({ vin: "AHTBB3HE300012345", license_disk_photo: "disc-new" });
    // The one refresh, started after the PATCH answered, reads the car again under the current user.
    expect(readsBeforePatch).toHaveLength(0);
    expect(oldMedia.signal?.aborted).toBe(true);
    await reply(await take(light("sub-1")), { submission: after.submission });
    await reply(await take((h) => h.path === "/api/submissions/sub-1/media"), { media: { license_disk_photo: "disc-new" } });
    expect(screenHook.result.current).toMatchObject({ vin: "AHTBB3HE300012345", license_disk_photo: "disc-new" });
    expect(lightReads("sub-1")).toHaveLength(2);                  // the open, and the one after the PATCH
    expect(fullReads()).toHaveLength(0);
    expect(mockRouter.setParams).toHaveBeenCalledWith({ attach: undefined });
  });

  test("opened with attach=1: the open's read answering after the PATCH is superseded", async () => {
    await stash();
    const screenHook = await renderHook(useScreen, { initialProps: { id: "sub-1", attach: "1" } as { id: string; attach?: string } });
    const open = await take(light("sub-1"));
    const patch = await take((h) => h.method === "PATCH");
    await reply(patch, after);
    expect(open.signal?.aborted).toBe(true);
    await reply(open, before);
    expect(screenHook.result.current).toMatchObject({ vin: "AHTBB3HE300012345" });
    await reply(await take(light("sub-1")), { submission: after.submission });
    expect(screenHook.result.current).toMatchObject({ vin: "AHTBB3HE300012345" });
    expect(lightReads("sub-1")).toHaveLength(2);
  });

  test("a later focus of the same car reads the light record exactly once", async () => {
    await renderHook(useScreen, { initialProps: { id: "sub-1" } });
    await reply(await take(light("sub-1")), before);
    expect(lightReads("sub-1")).toHaveLength(1);                  // the open; its first focus reads nothing more
    mockApiFetch.mockClear();
    await refocus();
    expect(lightReads("sub-1")).toHaveLength(1);
    expect(fullReads()).toHaveLength(0);
  });

  test("another car, or another account, is read once by the open, not again by the focus", async () => {
    const screenHook = await renderHook(useScreen, { initialProps: { id: "sub-1" } });
    await reply(await take(light("sub-1")), before);
    mockApiFetch.mockClear();
    await screenHook.rerender({ id: "sub-2" });
    expect(lightReads("sub-2")).toHaveLength(1);
    await reply(await take(light("sub-2")), { submission: { id: "sub-2", vin: "TBC" } });
    expect(screenHook.result.current).toMatchObject({ id: "sub-2" });
    mockApiFetch.mockClear();
    mockUser.id = "someone-else";
    await screenHook.rerender({ id: "sub-2" });
    expect(lightReads("sub-2")).toHaveLength(1);
    mockApiFetch.mockClear();
    await refocus();                                               // and a later focus there reads once
    expect(lightReads("sub-2")).toHaveLength(1);
    expect(fullReads()).toHaveLength(0);
  });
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
