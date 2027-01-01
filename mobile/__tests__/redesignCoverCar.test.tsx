/**
 * #621: the Car Feed car page for a covering dealer (`/cover/{id}`, prototype `cover/<id>`). It shows the cover form
 * and never the owner's actions; it reads only what the API gives a cover agent; give and decline call the existing
 * endpoints; a car out of the live feed is read-only; a write that answers after the page moved on changes nothing;
 * and dealers never reach the classic car page (admins keep it).
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import React from "react";

type Pending = { path: string; method: string; body?: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
let mockUser: Record<string, unknown> = { id: "u1", role: "dealer", dealership_id: "DA" };
let mockParams: Record<string, string> = { id: "c1" };
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
const mockToast = { success: jest.fn(), error: jest.fn() };

jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { method?: string; body?: string }) =>
    new Promise((resolve, reject) => { mockPending.push({ path, method: init?.method ?? "GET", body: init?.body, resolve, reject }); }),
  grantedUrl: jest.fn(async (p: string) => p),
}));
let mockDesk = true;
let mockPhoneMotion = false;
jest.mock("@/src/redesign/phoneMotion", () => ({
  ...jest.requireActual<object>("@/src/redesign/phoneMotion"), phoneMotion: () => mockPhoneMotion,
}));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: mockToast }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
const mockMarket = jest.fn((_sub: unknown, _enabled: boolean) => []);
jest.mock("@/src/redesign/vehicle/useMarket", () => ({
  useMarket: (sub: unknown, enabled: boolean) => mockMarket(sub, enabled),
}));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null }));
let mockPdf: { args: unknown[]; reject: (e: unknown) => void }[] = [];
jest.mock("@/src/utils/guardedPdf", () => ({
  openGuardedPdf: (...args: unknown[]) => new Promise((_ok, reject) => { mockPdf.push({ args, reject }); }),
}));
jest.mock("expo-router", () => ({
  useIsFocused: () => true,
  useFocusEffect: (effect: React.EffectCallback) => jest.requireActual<typeof React>("react").useEffect(effect, [effect]),
  useRouter: () => mockRouter, useLocalSearchParams: () => mockParams,
  Redirect: ({ href }: { href: string }) => {
    const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
    const R = jest.requireActual<typeof import("react")>("react");
    return R.createElement(Text, { testID: "redirect" }, href);
  },
}));
jest.mock("@/src/redesign/Page", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  const pass = ({ children, testID }: { children?: React.ReactNode; testID?: string }) => React.createElement(View, { testID }, children);
  return { Page: pass, PhoneHead: () => null };
});
jest.mock("@/src/redesign/Sheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, title, children, actions, testID }: any) =>
    (open ? React.createElement(View, { testID: testID ?? "sheet" }, React.createElement(Text, null, title), typeof children === "string" ? React.createElement(Text, null, children) : children, actions) : null) };
});

const Route = require("@/app/(app)/cover/[id]").default; // one page per opening (the route keys it)

const detail = (id: string, extra: object = {}) => ({
  submission: { id, make_name: "VW", model_name: "Polo", year_registered: 2021, mileage: 54000, vin: "WVWZZZ1KZAW000001",
    tu_values_trade: 250000, tu_values_retail: 290000, tu_values_list_price: 380000, dealership_province: "Gauteng", reference: `TA-${id}` },
  report_orders: [{ id: "r1", type: "bmw_options", name: "BMW factory options", status: "delivered" }],
  my_cover: null, can_place_cover: true, ...extra,
});
const posts = () => mockPending.filter((p) => p.method === "POST");
const gets = () => mockPending.filter((p) => p.method === "GET").map((p) => p.path);

async function answer(path: string, body: unknown = {}, method = "GET") {
  const i = mockPending.findIndex((p) => p.path === path && p.method === method);
  expect(i).toBeGreaterThanOrEqual(0);
  const [p] = mockPending.splice(i, 1);
  await act(async () => { p.resolve(body); });
}
async function failWith(path: string, message: string, status: number) {
  const i = mockPending.findIndex((p) => p.path === path && p.method === "GET");
  expect(i).toBeGreaterThanOrEqual(0);
  const [p] = mockPending.splice(i, 1);
  await act(async () => { p.reject(Object.assign(new Error(message), { status })); });
}
async function open(id = "c1", body: unknown = detail(id)) {
  mockParams = { id };
  const view = await render(<Route />);
  await answer("/api/cover/submissions?queue_only=1", { ids: ["c0", id, "c2"] });
  await answer(`/api/cover/submissions/${id}`, body);
  return view;
}
async function giveCover(amount: string) {
  await fireEvent.changeText(screen.getByTestId("cover-value"), amount);
  await fireEvent.press(screen.getByTestId("cover-give"));
  await fireEvent.press(screen.getByTestId("confirm-cover"));
}

beforeEach(() => {
  mockDesk = true;
  mockPhoneMotion = false;
  mockMarket.mockReset().mockReturnValue([]);
  mockPending = [];
  mockUser = { id: "u1", role: "dealer", dealership_id: "DA" };
  mockParams = { id: "c1" };
  Object.values(mockRouter).forEach((f) => (typeof f === "function" && "mockClear" in f ? (f as jest.Mock).mockClear() : null));
  mockToast.success.mockClear();
  mockToast.error.mockClear();
  mockPdf = [];
});

describe("the covering dealer's car page (#621)", () => {
  it("keeps a phone cover draft while sections open and close, and reads Market only when it is opened", async () => {
    mockDesk = false;
    const data = detail("c1");
    await open("c1", { ...data, submission: { ...data.submission, overall_condition: "Good" } });
    const expanded = (key: string) => screen.getByTestId("car-" + key).props.accessibilityState.expanded;
    expect(["recon", "identity", "service", "photos", "market", "reports"].map(expanded)).toEqual([true, false, false, false, false, false]);
    expect(screen.getByTestId("car-recon")).toHaveTextContent(/Good/);
    expect(screen.getByTestId("car-reports")).toHaveTextContent(/1 of 1 ready/);
    await fireEvent.changeText(screen.getByTestId("cover-value"), "245000");
    await fireEvent.press(screen.getByTestId("bar-place-cover"));
    expect(screen.getByTestId("cover-value").props.value).toBe("245 000");
    expect(screen.queryByTestId("confirm-cover")).toBeNull();
    for (const key of ["identity", "service", "photos"]) await fireEvent.press(screen.getByTestId("car-" + key));
    expect(mockMarket.mock.calls.some(([, enabled]) => enabled)).toBe(false);
    await fireEvent.press(screen.getByTestId("car-market"));
    expect(mockMarket).toHaveBeenLastCalledWith(expect.anything(), true);
    await fireEvent.press(screen.getByTestId("car-reports"));
    expect(expanded("recon")).toBe(true); // opening one leaves the others as they are
    expect(screen.getByTestId("cover-value").props.value).toBe("245 000");
    expect(screen.queryByText(/Order a/)).toBeNull();
    await fireEvent.press(screen.getByTestId("open-trust-report"));
    expect(mockPdf).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("report-view-bmw_options"));
    expect(screen.getByTestId("report-sheet")).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it("says six facts at a glance and names what the record doesn't hold, and keeps the values and the time left above the bar", async () => {
    mockDesk = false;
    const data = detail("c1", { feed_until: new Date(Date.now() + 50 * 3600000).toISOString() });
    await open("c1", { ...data, submission: { ...data.submission, colour: "Red", transmission: "Manual", overall_condition: "Good" } });
    const facts = within(screen.getByTestId("car-facts"));
    for (const fact of ["Mileage: 54 000 km", "Gearbox: Manual", "Fuel: Not stated", "Colour: Red", "Service history: Not stated", "Condition: Good"]) {
      expect(facts.getByLabelText(fact)).toBeTruthy();
    }
    const figures = within(screen.getByTestId("car-figures"));
    for (const text of ["TransUnion trade", "R 250 000", "Retail", "R 290 000", "Time left"]) expect(figures.getByText(text)).toBeTruthy();
    expect(figures.getByText(/^(2d 1h|2d 2h|2d)$/)).toBeTruthy();
    expect(within(screen.getByTestId("cover-car")).getByText("2021 VW Polo")).toBeTruthy();
  });

  it("opens a legacy side photo from Photos in the correct enlarged slot, even with missing photos", async () => {
    mockDesk = false;
    const data = detail("c1");
    await open("c1", { ...data, submission: { ...data.submission, unseen: true, photos: { front: "front.jpg", side_left: "side.jpg" } } });
    expect(screen.getByTestId("subject-to-view")).toBeTruthy();
    expect(screen.getByTestId("car-photos")).toHaveTextContent(/2 photos/);
    await fireEvent.press(screen.getByTestId("car-photos"));
    expect(screen.queryByText("Recon photos")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Photo: Passenger Side"));
    expect(screen.getByTestId("give-photos-sheet")).toHaveTextContent(/2 of 2 · Passenger Side/);
    expect(posts()).toHaveLength(0);
  });

  it("groups repair photos under Photos and steps between repair and vehicle images", async () => {
    mockDesk = false;
    const data = detail("c1");
    await open("c1", { ...data, submission: { ...data.submission, photos: { front: "front.jpg" },
      reconditioning_items: [{ category: "Dent", photos: ["first.jpg", "second.jpg"], photo: "first.jpg" },
        { label: "Rim", photo: "rim.jpg" }] } });
    expect(screen.queryByText("Recon photos")).toBeNull();
    expect(screen.getByTestId("car-photos")).toHaveTextContent(/4 photos/);
    await fireEvent.press(screen.getByTestId("car-photos"));
    expect(screen.getByText("Recon photos")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Photo: Recon · Dent 2"));
    const viewer = screen.getByTestId("give-photos-sheet");
    expect(viewer).toHaveTextContent(/3 of 4 · Recon · Dent 2$/);
    await fireEvent.press(within(viewer).getByLabelText("Next photo"));
    expect(viewer).toHaveTextContent(/4 of 4 · Recon · Rim$/);
    await fireEvent.press(within(viewer).getByLabelText("Next photo"));
    expect(viewer).toHaveTextContent(/1 of 4 · Front$/);
    await fireEvent.press(within(viewer).getByLabelText("Previous photo"));
    expect(viewer).toHaveTextContent(/4 of 4 · Recon · Rim$/);
    expect(posts()).toHaveLength(0);
  });

  it("keeps a standalone phone detail usable after a queue failure and gives renewal a 44px target", async () => {
    mockDesk = false;
    await render(<Route />);
    await failWith("/api/cover/submissions?queue_only=1", "Unavailable", 503);
    await answer("/api/cover/submissions/c1", detail("c1", { my_cover: { status: "active", price_zar: 250000 } }));
    expect(screen.queryByTestId("cover-next")).toBeNull();
    expect(screen.getByTestId("revise-cover")).toHaveStyle({ minHeight: 44 });
    expect(screen.queryByTestId("cover-decline")).toBeNull();
    await fireEvent.press(screen.getByTestId("revise-cover"));
    expect(screen.getByTestId("cover-value")).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it("keeps phone price entry and review on the page and Decline in the action bar", async () => {
    mockDesk = false;
    await open();
    expect(screen.getByTestId("cover-panel")).toBeTruthy();
    for (const k of ["cover-value", "cover-give"]) expect(screen.getByTestId(k)).toBeTruthy();
    const decline = screen.getByTestId("cover-decline");
    expect(decline.parent).toBe(screen.getByTestId("bar-place-cover").parent);
    expect(decline).toHaveTextContent("Decline");
    expect(screen.queryByText("Decline this car")).toBeNull();
    expect(screen.queryByTestId("cover-bar")).toBeNull();
    expect(screen.queryByTestId("cover-place")).toBeNull();
    await giveCover("240000");
    expect(posts().length).toBe(1); // given straight from the page
  });

  it("keeps native navigation apart from Skip and waits for an explicit price confirmation", async () => {
    mockDesk = false;
    await open();
    expect(screen.queryByTestId("skip-car")).toBeNull();
    expect(screen.getByTestId("cover-next")).toBeTruthy();
    expect(screen.getByTestId("cover-prev")).toBeTruthy();
    expect(screen.queryByText("Your cover ↑")).toBeNull();
    expect(screen.getByTestId("bar-place-cover")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("vehicle-actions"));
    await fireEvent.press(screen.getByTestId("skip-car"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/cover/c2");
    expect(posts()).toHaveLength(0);
    await fireEvent.changeText(screen.getByTestId("cover-value"), "270000");
    await fireEvent.press(screen.getByTestId("cover-give"));
    expect(screen.getByTestId("confirm-cover")).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it("shows the car, the TransUnion values and the cover form, and none of the owner's actions", async () => {
    const data = detail("c1");
    await open("c1", { ...data, submission: { ...data.submission, derivative_name: "GTI DSG" } });
    expect(screen.getByTestId("cover-car")).toBeTruthy();
    const header = within(screen.getByTestId("cover-vehicle-header"));
    expect(header.getByText("2021 VW Polo")).toBeTruthy();
    expect(header.getByText("GTI DSG")).toBeTruthy();
    expect(header.getByTestId("vehicle-make-logo", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByText("Waiting for your cover")).toBeTruthy();
    const coverPanel = within(screen.getByTestId("cover-panel"));
    expect(coverPanel.getByTestId("tu-strip")).toBeTruthy();
    expect(coverPanel.getByText("New list price")).toBeTruthy();
    expect(within(screen.getByTestId("cover-reports")).getByTestId("report-view-bmw_options")).toBeTruthy(); // on the page, no strip to open (#1530)
    expect(screen.getByTestId("cover-vehicle-gallery")).toBeTruthy();
    const details = within(screen.getByTestId("cover-vehicle-details"));
    expect(details.getByText("WVWZZZ1KZAW000001")).toBeTruthy(); // always in view, no longer behind a button (#1530)
    expect(screen.queryByTestId("cover-identifiers")).toBeNull();
    expect(screen.getByText("Live listings")).toBeTruthy();
    expect(screen.getByText("Condition & service")).toBeTruthy();
    expect(screen.getByText("Reconditioning")).toBeTruthy();
    expect(screen.getByText("Recalls & known issues")).toBeTruthy();
    for (const k of ["R 250 000", "R 290 000", "R 380 000"]) expect(screen.getAllByText(k).length).toBeGreaterThan(0);
    for (const k of ["cover-value", "cover-give", "cover-skip"]) expect(screen.getByTestId(k)).toBeTruthy();
    expect(screen.getByTestId("cover-decline")).toBeTruthy(); // the list no longer opens a car in place (#1536)
    expect(screen.getByText("2 of 3")).toBeTruthy(); // Previous / Next through the Give cover queue
    expect(screen.getByTestId("open-trust-report")).toBeTruthy();
    for (const owner of [/No deal/, /Deal done/, /Sell to/, /My offer/i, /Buy-in/i, /Change outcome/, /^Order( |$)/]) {
      expect(screen.queryByText(owner)).toBeNull();
    }
  });

  it.each([["computer", true], ["phone", false]])("a covering dealer sees where this car fits among the adverts, never as a cover to give (%s, #1532)", async (_size, desk) => {
    mockDesk = desk;
    mockMarket.mockReturnValue([{ site: "webuycars", label: "WeBuyCars", count: null, price: null }] as never);
    const data = detail("c1");
    await open("c1", { ...data, submission: { ...data.submission, derivative_name: "1.0 TSI", year: 2021 } });
    if (!desk) await fireEvent.press(screen.getByTestId("car-market"));
    await fireEvent.press(screen.getByTestId("market-webuycars"));
    const listings = Array.from({ length: 12 }, (_, i) => ({ year: 2021, variant: `1.0 TSI ${i}`, price: 200000 + i * 5000, mileage_km: 100000 - i * 8000,
      url: `https://www.webuycars.co.za/buy-a-car/${i}`, match: "exact", exact: true }));
    const search = mockPending.find((p) => p.path.startsWith("/api/live-listings?"))!;
    await act(async () => { search.resolve({ status: "ok", site: "webuycars", search_url: "", total_on_site: 12, listings }); });
    const row = within(screen.getByTestId("car-place-row"));
    expect(row.getByText("This car would fit in about here")).toBeTruthy();
    expect(row.getByText("THIS CAR")).toBeTruthy();
    expect(row.getByText(/^6 adverts listed for less, 6 for more\./)).toBeTruthy(); // 54 000 km: after 60 000, before 52 000
    for (const part of [row, within(screen.getByTestId("car-place-note"))]) {
      expect(part.getByText(/It isn’t a suggested selling price or cover\./)).toBeTruthy();
      expect(part.queryByText(/your car/i)).toBeNull();
      expect(part.queryByText(/R\s?\d/)).toBeNull();
    }
    if (desk) expect(screen.getByTestId("cover-value").props.value).toBe(""); // nothing is filled in for the dealer
  });

  it("reads only what the API gives a cover agent: never the owner's record or the other dealers' covers", async () => {
    await open();
    const asked = [...gets(), ...posts().map((p) => p.path)];
    expect(asked.filter((p) => /^\/api\/submissions\/c1(\?|$)/.test(p) || /\/covers$/.test(p) || /\/media$/.test(p))).toEqual([]);
    expect(screen.getByText("BMW factory options")).toBeTruthy(); // the reports the seller ordered, read only
    expect(screen.queryByText(/Order a/)).toBeNull();
    await fireEvent.press(screen.getByTestId("report-view-bmw_options")); // the report's own Car Feed sheet
    expect(screen.queryByTestId("reports-sheet")).toBeNull();
    expect(screen.getByTestId("report-sheet")).toBeTruthy();
    expect(screen.getByTestId("open-report-pdf")).toBeTruthy();
  });

  it.each([false, true])("never auto-downloads a private certificate from the report shortcut (%s)", async hasTrustReport => {
    mockParams = { id: "c1", tab: "reports" };
    await render(<Route />);
    await answer("/api/cover/submissions/c1", detail("c1", { has_trust_report: hasTrustReport }));
    expect(screen.getByTestId("reports-sheet")).toBeTruthy();
    expect(mockPdf).toHaveLength(0);
    expect(screen.getByTestId("open-trust-report").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId("open-trust-report"));
    expect(mockPdf).toHaveLength(0);
  });

  it.each([false, true])("only unlocks the certificate with the server's active-cover flag (desk %s)", async desktop => {
    mockDesk = desktop;
    await open("c1", detail("c1", { can_download_certificate: true, my_cover: { price_zar: 257000, status: "active" } }));
    expect(screen.getByTestId("open-trust-report").props.accessibilityState?.disabled).not.toBe(true);
    expect(mockPdf).toHaveLength(0);
  });

  it("holds the Trust Report while the vehicle history is still arriving (#839 review)", async () => {
    mockParams = { id: "c1", tab: "reports" };
    await render(<Route />);
    await answer("/api/cover/submissions/c1", detail("c1", { has_trust_report: true, can_download_certificate: true, history_arriving: true }));
    expect(mockPdf).toHaveLength(0); // the link to the report shows the VIN reports instead
    expect(screen.getByTestId("reports-sheet")).toBeTruthy();
    const inSheet = screen.getByTestId("vin-open-trust-report");
    expect(inSheet.props.accessibilityState).toMatchObject({ disabled: true });
    expect(within(inSheet).getByText("Vehicle history still arriving")).toBeTruthy();
    await fireEvent.press(inSheet);
    expect(mockPdf).toHaveLength(0);
    expect(screen.getByTestId("open-trust-report").props.accessibilityState).toMatchObject({ disabled: true });
  });

  it.each([false, true])("keeps the certificate available and waits for reopening before checking ownership (desk %s)", async desktop => {
    mockDesk = desktop;
    jest.useFakeTimers({ now: Date.parse("2026-12-21T05:40:00Z") });
    try {
      await open("c1", detail("c1", { has_trust_report: true, can_download_certificate: true, history_arriving: false,
        ownership_stage: "scheduled", ownership_resumes_at: "2026-12-21T06:00:00Z" }));
      expect(screen.getByText(/Ownership history scheduled.*08:00 SAST/)).toBeTruthy();
      expect(screen.getByTestId("open-trust-report").props.accessibilityState?.disabled).not.toBe(true);
      const path = "/api/cover/submissions/c1/history-arriving";
      await act(async () => { jest.advanceTimersByTime(19 * 60_000); });
      expect(gets()).not.toContain(path);
      await act(async () => { jest.advanceTimersByTime(65_000); });
      await answer(path, { history_arriving: false, ownership_stage: "scheduled", ownership_resumes_at: "2026-12-21T06:00:00Z" });
      await act(async () => { jest.advanceTimersByTime(30_000); });
      await answer(path, { history_arriving: false, ownership_stage: "processing" });
      expect(screen.getByText(/Ownership history is processing/)).toBeTruthy();
      await act(async () => { jest.advanceTimersByTime(30_000); });
      await answer(path, { history_arriving: false, ownership_stage: "received" });
      expect(screen.getByText("Ownership history received")).toBeTruthy();
      await act(async () => { jest.advanceTimersByTime(60_000); });
      expect(gets()).not.toContain(path);
    } finally {
      jest.useRealTimers();
    }
  });

  it("lifts the hold on the open page when the history arrives, keeping the draft cover (#839 re-review)", async () => {
    jest.useFakeTimers();
    try {
      await open("c1", detail("c1", { has_trust_report: true, can_download_certificate: true, history_arriving: true }));
      await fireEvent.changeText(screen.getByTestId("cover-value"), "251000");
      await act(async () => { jest.advanceTimersByTime(30_000); });
      expect(gets().filter((p) => p.startsWith("/api/cover/submissions/c1"))).toEqual(["/api/cover/submissions/c1/history-arriving"]); // only the small read
      await answer("/api/cover/submissions/c1/history-arriving", { history_arriving: false });
      expect(screen.getByTestId("open-trust-report").props.accessibilityState?.disabled).not.toBe(true);
      expect(screen.getByTestId("cover-value").props.value).toContain("251");
      await act(async () => { jest.advanceTimersByTime(60_000); });
      expect(gets().filter((p) => p.startsWith("/api/cover/submissions/c1"))).toEqual([]); // ready: no more checks
    } finally {
      jest.useRealTimers();
    }
  });

  it("stops checking when the held car leaves the feed, and after repeated failures (#839 re-review)", async () => {
    jest.useFakeTimers();
    const checks = () => gets().filter((p) => p === "/api/cover/submissions/c1/history-arriving");
    try {
      await open("c1", detail("c1", { has_trust_report: true, can_download_certificate: true, history_arriving: true }));
      await act(async () => { jest.advanceTimersByTime(30_000); });
      await failWith("/api/cover/submissions/c1/history-arriving", "This vehicle is no longer open for covers.", 404);
      await act(async () => { jest.advanceTimersByTime(120_000); });
      expect(checks()).toEqual([]); // off the feed: no more checks
      expect(screen.getByTestId("open-trust-report").props.accessibilityState).toMatchObject({ disabled: true });
    } finally {
      jest.useRealTimers();
    }
  });

  it("gives up after five failures in a row (#839 re-review)", async () => {
    jest.useFakeTimers();
    const checks = () => gets().filter((p) => p === "/api/cover/submissions/c1/history-arriving");
    try {
      await open("c1", detail("c1", { has_trust_report: true, can_download_certificate: true, history_arriving: true }));
      for (let i = 0; i < 5; i++) {
        await act(async () => { jest.advanceTimersByTime(30_000); });
        await failWith("/api/cover/submissions/c1/history-arriving", "Network error", 0);
      }
      await act(async () => { jest.advanceTimersByTime(120_000); });
      expect(checks()).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("marks only a confirmed phone web cover and never a failed or pending write", async () => {
    mockDesk = false;
    mockPhoneMotion = true;
    await open();
    await giveCover("251 000");
    expect(mockToast.success).not.toHaveBeenCalled();
    await act(async () => { posts()[0].reject(new Error("Offline")); });
    expect(mockToast.success).not.toHaveBeenCalled();
    mockPending = mockPending.filter(p => p.method !== "POST");
    await giveCover("251 000");
    await answer("/api/submissions/c1/covers", {}, "POST");
    expect(mockToast.success).toHaveBeenCalledTimes(1);
    expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining("Cover given"), undefined, "cover");
  });

  it("gives a cover through the existing endpoint, then shows where the car stands", async () => {
    await open();
    await giveCover("251 000");
    expect(posts().map((p) => [p.path, JSON.parse(p.body!)])).toEqual([["/api/submissions/c1/covers", { price_zar: 251000 }]]);
    await answer("/api/submissions/c1/covers", {}, "POST");
    expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining("Cover given"));
    expect(gets()).toContain("/api/cover/submissions/c1"); // reloaded: the page now shows "You covered"
    await answer("/api/cover/submissions/c1", detail("c1", { my_cover: { price_zar: 251000, status: "active" } }));
    expect(screen.getAllByText("You covered R 251 000").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("cover-give")).toBeNull();
  });

  it.each([
    ["255000", "+R 5 000", "Confirm revised cover"],
    ["245000", "−R 5 000", "Confirm revised cover"],
    ["250000", "Same amount", "Confirm renewal"],
  ])("reviews an updated amount of %s against the previous cover", async (amount, change, action) => {
    await open("c1", detail("c1", { my_cover: { status: "active", price_zar: 250000 } }));
    await fireEvent.press(screen.getByTestId("revise-cover"));
    await fireEvent.changeText(screen.getByTestId("cover-value"), amount);
    await fireEvent.press(screen.getByTestId("cover-give"));
    expect(screen.getByText(`Your previous cover R 250 000 · ${change}`)).toBeTruthy();
    expect(screen.getByText(action)).toBeTruthy();
    expect(posts()).toHaveLength(0);
    await fireEvent.press(screen.getByTestId("confirm-cover"));
    expect(posts().map(p => [p.path, JSON.parse(p.body!)])).toEqual([["/api/submissions/c1/covers", { price_zar: Number(amount) }]]);
  });

  it("skips to the next vehicle without posting a cover or a decline", async () => {
    await open();
    await fireEvent.changeText(screen.getByTestId("cover-value"), "242300");
    expect(screen.getByTestId("cover-difference")).toHaveTextContent(/↘\s+R 7 700 below trade/);
    await fireEvent.press(screen.getByTestId("cover-skip"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/cover/c2");
    expect(posts()).toEqual([]);
  });

  it("declining on the desktop moves on to the next car, and Previous and Next leave the declined one out (#1536)", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("cover-decline"));
    expect(posts().map(p => p.path)).toEqual(["/api/cover/submissions/c1/decline"]);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    await answer("/api/cover/submissions/c1/decline", {}, "POST");
    expect(mockRouter.replace).toHaveBeenCalledWith("/cover/c2");
  });

  it("a price given again after the owner declined it goes out as whole rands, cents dropped (#460, #1499)", async () => {
    await open("c1", detail("c1", { my_cover: { price_zar: 240000, status: "declined" } }));
    expect(screen.getByText(/The dealer declined your cover of R 240 000/)).toBeTruthy();
    await giveCover("R 245 000,00");
    expect(JSON.parse(posts()[0].body!)).toMatchObject({ price_zar: 245000 });
  });

  it("saves a car for later from its own page (#688)", async () => {
    mockParams = { id: "c1" };
    await render(<Route />);
    await answer("/api/cover/submissions?queue_only=1", { ids: ["c0", "c1", "c2"], saved_ids: [] });
    await answer("/api/cover/submissions/c1", detail("c1"));
    await fireEvent.press(screen.getByTestId("cover-save"));
    expect(mockPending.some(p => p.method !== "GET" && p.path.includes("c1"))).toBe(true);
    expect(screen.getByLabelText("Saved for later. Remove")).toBeTruthy();
  });

  it("distinguishes an estimated reference and checks the amount before posting", async () => {
    const data = detail("c1");
    await open("c1", { ...data, submission: { ...data.submission, tu_values_trade: null, tu_values_retail: null,
      value_estimate: { trade: 250000, retail: 275000, answered: true } } });
    await fireEvent.changeText(screen.getByTestId("cover-value"), "251000");
    expect(screen.getByTestId("cover-difference")).toHaveTextContent(/↗\s+R 1 000 above estimated trade/);
    await fireEvent.press(screen.getByTestId("cover-give"));
    expect(screen.getByTestId("confirm-cover")).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it("declines once from the phone bar even with More open", async () => {
    mockDesk = false;
    await open();
    await fireEvent.press(screen.getByTestId("bar-more"));
    expect(screen.getByTestId("bar-more-menu")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("cover-decline"));
    expect(screen.queryByTestId("bar-more-menu")).toBeNull();
    expect(screen.getByTestId("cover-decline")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("cover-decline"));
    expect(posts().map((p) => p.path)).toEqual(["/api/cover/submissions/c1/decline"]);
    await answer("/api/cover/submissions/c1/decline", {}, "POST");
    expect(mockRouter.replace).toHaveBeenCalledWith("/cover");
  });

  it("is read-only once the car left the live feed (#454): your cover shows, nothing can be given or declined", async () => {
    await open("c1", detail("c1", { can_place_cover: false, my_cover: { price_zar: 240000, status: "active" } }));
    expect(screen.getByTestId("open-off-feed")).toBeTruthy();
    expect(screen.getAllByText("No longer open for covers").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("cover-give")).toBeNull();
    expect(screen.queryByTestId("cover-decline")).toBeNull();
  });

  it("a give that answers after the page moved to another car changes nothing", async () => {
    const view = await open();
    await giveCover("251 000");
    mockParams = { id: "c2" };
    await view.rerender(<Route />); // Next
    await answer("/api/submissions/c1/covers", {}, "POST");
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(gets().filter((p) => p === "/api/cover/submissions/c1")).toEqual([]);
  });

  it("the same car again (A, B, A) is a new page: the first opening's sheets, report and late give never reach it", async () => {
    const view = await open();
    await giveCover("251 000"); // still in flight when the dealer moves on
    await fireEvent.press(screen.getByTestId("report-view-bmw_options"));
    expect(screen.getByTestId("report-sheet")).toBeTruthy();
    mockParams = { id: "c2" };
    await view.rerender(<Route />);
    mockParams = { id: "c1" };
    await view.rerender(<Route />);
    expect(screen.getByTestId("cover-car-loading")).toBeTruthy(); // read again, never the first opening's data
    expect(screen.queryByTestId("report-sheet")).toBeNull();
    await answer("/api/submissions/c1/covers", {}, "POST"); // the first opening's give answers now
    expect(mockToast.success).not.toHaveBeenCalled();
    await answer("/api/cover/submissions/c1", detail("c1"));
    expect(screen.getByTestId("cover-car")).toBeTruthy();
    expect(screen.queryByTestId("report-sheet")).toBeNull();
    expect(screen.queryByTestId("reports-sheet")).toBeNull();
    expect(gets().filter((p) => p === "/api/cover/submissions?queue_only=1")).toEqual([]); // the queue loaded once, not per car
  });

  it("a report PDF goes through the guarded delivery, and one answering after the page closed says nothing", async () => {
    const view = await open();
    await fireEvent.press(screen.getByTestId("report-view-bmw_options"));
    await fireEvent.press(screen.getByTestId("open-report-pdf"));
    const [path, name, mode, opts] = mockPdf[0].args as [string, string, string, { isCurrent: () => boolean }];
    expect([path, name, mode]).toEqual(["/api/submissions/c1/reports/bmw_options.pdf", "bmw_options_TA-c1.pdf", "view"]);
    expect(opts.isCurrent()).toBe(true);
    await view.unmount();
    expect(opts.isCurrent()).toBe(false); // the delivery drops it: nothing shown, nothing shared
    await act(async () => { mockPdf[0].reject(new Error("You can't open this report.")); });
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("a PDF still on its way when its sheet closes, or the same report opens again, is dropped", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("report-view-bmw_options"));
    await fireEvent.press(screen.getByTestId("open-report-pdf"));
    const opts = mockPdf[0].args[3] as { isCurrent: () => boolean };
    expect(opts.isCurrent()).toBe(true);
    await fireEvent.press(screen.getByText("Close"));
    expect(opts.isCurrent()).toBe(false);
    await fireEvent.press(screen.getByTestId("report-view-bmw_options"));
    expect(opts.isCurrent()).toBe(false); // the same report again is a new showing
  });

  it("/cover/{id} waits for the account before deciding anything (a cold link)", async () => {
    mockUser = null as any;
    mockParams = { id: "c1" };
    await render(<Route />);
    expect(mockPending).toEqual([]);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("an owner's cover link to their own car opens it as theirs, without any owner-side read here", async () => {
    mockParams = { id: "c1" };
    await render(<Route />);
    await failWith("/api/cover/submissions/c1", "You cannot cover your own stock.", 403);
    expect(mockRouter.replace).toHaveBeenCalledWith("/vehicle/c1");
    expect(screen.queryByTestId("cover-car-error")).toBeNull();
    expect(gets().filter((p) => /^\/api\/submissions\//.test(p))).toEqual([]);
  });

  it("a refusal that isn't the owner's own car shows the error, and stays", async () => {
    mockParams = { id: "c1" };
    await render(<Route />);
    await failWith("/api/cover/submissions/c1", "This action is available to cover agents only.", 403);
    expect(screen.getByTestId("cover-car-error")).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("a decline that answers after the page closed goes nowhere", async () => {
    mockDesk = false;
    const view = await open();
    await fireEvent.press(screen.getByTestId("cover-decline"));
    await view.unmount();
    await answer("/api/cover/submissions/c1/decline", {}, "POST");
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
  });
});

describe("routes: dealers never get the classic car page (#621)", () => {
  const coverRoute = () => require("@/app/(app)/cover/[id]").default;
  const vehicleRoute = () => require("@/app/(app)/vehicle/[id]").default;

  it("/cover/{id} is the Car Feed page for a dealer", async () => {
    const Screen = coverRoute();
    await render(<Screen />);
    expect(screen.getByTestId("cover-car-loading")).toBeTruthy();
    expect(gets()).toContain("/api/cover/submissions/c1");
  });

  it("/cover/{id} keeps the classic cover mode for an admin", async () => {
    mockUser = { id: "adm", role: "admin" };
    const Screen = coverRoute();
    await render(<Screen />);
    expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: "/vehicle/[id]", params: { id: "c1", cover: "1" } });
  });

  it("/vehicle/{id}?cover=1 sends a cover agent to the Car Feed page before loading anything", async () => {
    mockUser = { id: "u1", role: "dealer", dealership_id: "DA", is_cover_agent: true };
    mockParams = { id: "c1", cover: "1" };
    const Screen = vehicleRoute();
    await render(<Screen />);
    expect(screen.getByTestId("redirect").props.children).toBe("/cover/c1");
    expect(gets()).toEqual([]);
  });
});
