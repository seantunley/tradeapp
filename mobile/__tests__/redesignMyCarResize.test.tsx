/**
 * Review on #506: the outcome dialog, its draft and a save in flight survive a resize that swaps the desktop and phone
 * layouts (the dialog state lives in useVehicleScreen, above the switch). Also rechecks #465 in both layouts: a done
 * deal shows My Offer, a closed deal offers no Sell to or Decline, a dealer who can't edit sees no outcome
 * actions, and off the live feed the open covers can still be sold to (covers never expire, #454).
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import React from "react";

import { dialog } from "@/src/components/feedback/dialog";

let mockDesk = true;
let mockChanges: (() => void) | undefined;
type Pending = { path: string; init?: { method?: string; body?: string }; resolve: (v: unknown) => void };
jest.mock("@/src/redesign/ExternalDealers", () => ({ DirectoryList: () => null }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
let mockPending: Pending[] = [];

jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { method?: string; body?: string }) => new Promise((resolve) => { mockPending.push({ path, init, resolve }); }),
}));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }));
// The shared dialog (its focus and animation have their own tests): shown while open, so closing is visible at once.
jest.mock("@/src/redesign/Sheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, title, children, actions, testID }: any) => (open ? React.createElement(View, { testID }, React.createElement(Text, null, title), children, actions) : null) };
});
jest.mock("@/src/redesign/TrustReportSheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { TrustReportSheet: ({ path, controls, builderActions, ownerCopy }: { path: string | null; controls: React.ReactNode; builderActions?: React.ReactNode; ownerCopy: string }) =>
    React.createElement(View, null, controls, builderActions, path ? React.createElement(Text, { testID: "report-path", accessibilityLabel: ownerCopy }, path) : null) };
});
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { confirm: jest.fn(async () => true) } }));
jest.mock("@/src/components/vehicle/VinLinkedReportsCard", () => ({
  availableReportTypes: (sub: any) => sub.reportTypes ?? [],
}));
const mockMarket = jest.fn((_car: unknown, _enabled: boolean) => []);
jest.mock("@/src/redesign/vehicle/useMarket", () => ({
  useMarket: (car: unknown, enabled: boolean) => mockMarket(car, enabled),
}));
jest.mock("@/src/redesign/useChangeWatch", () => ({
  useChangeWatch: (onChange: () => void, enabled: boolean) => { mockChanges = enabled ? onChange : undefined; },
}));
jest.mock("@/src/redesign/vehicle/Overlays", () => ({ Overlays: () => null }));
jest.mock("expo-linear-gradient", () => ({
  LinearGradient: jest.requireActual<typeof import("react-native")>("react-native").View,
}));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => ({ useFocusEffect: (effect: React.EffectCallback) => jest.requireActual<typeof React>("react").useEffect(effect, [effect]), useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true }) }));
jest.mock("@/src/redesign/Page", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  const pass = ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children);
  return { Page: pass, Columns: pass, Main: pass, Rail: pass, PageHead: () => null, PhoneHead: () => null };
});

jest.mock("@/src/redesign/useReduceMotion", () => ({ useReduceMotion: () => true }));
const { VehicleRedesign } = require("@/src/redesign/vehicle/VehicleRedesign");
const { detailScale } = require("@/src/redesign/vehicle/detailDesktop");

const FUTURE = "2099-01-01T00:00:00Z", PAST = "2020-01-01T00:00:00Z";
const covers = [
  { id: "a", price_zar: 310000, status: "active", agent_name: "Sipho", updated_at: "2026-12-01T10:00:00Z" },
  { id: "b", price_zar: 305000, status: "active", agent_name: "Annelie", updated_at: "2026-12-01T11:00:00Z" },
];
function view(over: { deal?: object; dealer_offer_zar?: number; feed_until?: string; canEdit?: boolean; covers?: object[] } = {}) {
  let sub: any = { id: "s1", status: "priced", price: 300000, make_name: "VW", model_name: "Polo", deal: over.deal ?? { done: null },
    dealer_offer_zar: over.dealer_offer_zar, tu_values_trade: 300000, tu_values_retail: 340000, feed_until: over.feed_until ?? FUTURE };
  return {
    sub, coversLoadedAt: "2026-12-12T10:00:00Z", coverOffers: over.covers ?? covers, setSub: (f: (p: any) => any) => { sub = f(sub); }, loadCoverOffers: jest.fn(),
    canEditDealerOffer: over.canEdit ?? true, orderedReportTypes: new Set(), REPORT_CATALOG: {}, carouselPhotos: [],
    setLiveListingsBrand: jest.fn(), setLiveListingsOpen: jest.fn(), setCarouselIdx: jest.fn(), handleDownloadPdf: jest.fn(),
  };
}
const patches = () => mockPending.filter((p) => p.init?.method === "PATCH");

beforeEach(() => { mockDesk = true; mockPending = []; mockChanges = undefined; mockMarket.mockClear(); });

it.each([true, false])("shows only live offers in the current count, keeping past offers accessible (desktop %s)", async desk => {
  mockDesk = desk;
  const v = view({ covers: [covers[0], { ...covers[1], status: "cancelled", price_zar: 350000 }] });
  const checkCovers = jest.fn(async () => "done" as const);
  await render(<VehicleRedesign view={{ ...v, checkCovers, totalCoverOffers: 2 }} />);
  if (desk) {
    expect(screen.getByTestId("received-cover-count")).toHaveTextContent("1 open");
    expect(screen.getByTestId("highest-cover")).toHaveTextContent("R 310 000");
    expect(screen.getByText("Cancelled · vehicle changed")).toBeTruthy();
  } else {
    expect(screen.getByText("1 cover received")).toBeTruthy();
    expect(screen.getByText("Other covers")).toBeTruthy();
  }
  await act(async () => { mockChanges?.(); });
  expect(checkCovers).toHaveBeenCalledTimes(1);
});

it.each([true, false])("lists external covers with the others, marked External with their status (desktop %s)", async desk => {
  mockDesk = desk;
  await render(<VehicleRedesign view={view()} />);
  const outside = (id: string, amount: number, phase: string) => ({ id, amount, phase, dealer: "Bayview " + id, person: "Jamie", email: "j@example.com",
    mobile: "+27821234567", buyer: null, contact: null, created_at: "2026-12-01T12:00:00Z", revision: "r", bought: false });
  await act(async () => { mockPending.find(r => r.path.endsWith("/external-covers"))!.resolve({ enabled: true, open: true,
    items: [outside("x", 330000, "sent"), outside("y", 320000, "matched"), outside("z", 307000, "archived")] }); });
  expect(screen.getByText("External · Awaiting reply")).toBeTruthy();
  expect(screen.getByText("External · Confirmed")).toBeTruthy();
  expect(screen.getByTestId("add-external-cover")).toBeTruthy();
  // One list by amount; only a confirmed external cover can be the highest.
  const ids = screen.getAllByTestId(desk ? /^(covers|external)-row-/ : /^(cover-[ab]|external-cover-[xyz])$/).map(r => r.props.testID.slice(-1));
  expect(ids).toEqual(["x", "y", "a", "z", "b"]);
  if (desk) {
    expect(screen.getByTestId("received-cover-count")).toHaveTextContent("5");
    expect(screen.getByTestId("highest-cover")).toHaveTextContent("R 320 000");
  } else {
    expect(screen.getByText("5 covers received")).toBeTruthy();
    expect(screen.getByTestId("external-cover-y").props.accessibilityHint).toBe("Highest cover");
  }
});

describe("Covers received on phones", () => {
  beforeEach(() => { mockDesk = false; });

  it("keeps two full figures, counts canonical photo slots and reuses the car's listing search", async () => {
    const v = view({ covers: [] });
    Object.assign(v.sub, {
      mileage: 128400, tu_values_trade: 74700, tu_values_retail: 104400, overall_condition: "Good", license_number: "CA 123 456", reference: "TA-000014", fuel_type: "Diesel", transmission: "Automatic",
      colour: "Silver", vin: "WDD2050422R214104", mm_code: "05012345",
      reconditioning_items: [{ amount_zar: 599.5 }, { amount_zar: 0.5 }],
      photos: { front: "front.jpg", side_left: "old.jpg", passenger_side: "new.jpg", side_right: "right.jpg" },
    });
    const rendered = await render(<VehicleRedesign view={v} />);
    const prices = within(screen.getByTestId("covers-reference-figures"));
    for (const label of ["TransUnion trade", "R 74 700", "TransUnion retail", "R 104 400"]) {
      expect(prices.getByText(label)).toBeTruthy();
    }
    expect(prices.getAllByTestId("figure-tu-mark")).toHaveLength(2);  // TransUnion figures carry its round mark (owner, 16 Dec 2026)
    // Condition, Mileage, Fuel and Transmission under the title, in place of the plate (owner, 16 Dec 2026)
    expect(screen.getByTestId("vehicle-facts")).toHaveTextContent(/^ConditionGoodMileage128 400 kmFuelDieselTransmissionAutomatic$/);
    // TransUnion trade and retail in the block just above the covers, under Highest cover and My offer (owner, 23 Dec 2026)
    const tree = JSON.stringify(rendered.toJSON());
    const at = (needle: string) => tree.indexOf(needle);
    expect(at("vehicle-facts")).toBeGreaterThan(-1);
    expect(at("vehicle-facts")).toBeLessThan(at("covers-reference-figures"));
    expect(at("covers-reference-figures")).toBeGreaterThan(at("My offer"));
    expect(at("covers-reference-figures")).toBeLessThan(at("No covers received"));
    expect(screen.queryByText("CA 123 456")).toBeNull();
    expect(screen.getAllByText("TA-000014")).toHaveLength(1); // in the header only, not again under the photo (#1241)
    expect(screen.queryByText(/128 400 km ·/)).toBeNull(); // mileage and condition only in the facts, not the line above (#1242)
    const bar = screen.getByTestId("tab");
    expect(bar.props.role).toBe("tablist");
    const tabs = within(bar);
    expect(tabs.getAllByRole("tab").map(tab => tab.props.accessibilityLabel)).toEqual([
      "Condition & recon", "Photos", "Market & listings", "Reports",
    ]);
    expect(tabs.getByTestId("tab-recon").props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId("vehicle-panel-summary")).toHaveTextContent(/Good · R 600$/);
    expect(screen.queryByLabelText("Photo: Driver's Side")).toBeNull();
    // Identity & mileage is gone: colour, service history, M&M code and VIN sit in fact blocks under the four facts (#1342).
    expect(screen.queryByTestId("vehicle-identity")).toBeNull();
    expect(screen.getByTestId("vehicle-facts-more")).toHaveTextContent(/^ColourSilverService history.+M&M code05012345$/);
    expect(screen.getByTestId("vehicle-vin")).toHaveTextContent("VINWDD2050422R214104");
    expect(at("vehicle-vin")).toBeLessThan(at("covers-reference-figures"));
    await fireEvent.press(screen.getByTestId("tab-recon"));
    expect(screen.queryByText("Overall")).toBeNull();
    expect(screen.queryByText("Service history", { exact: true })).toBeTruthy(); // only the fact block
    expect(mockMarket).toHaveBeenLastCalledWith(v.sub, false);
    await fireEvent.press(screen.getByTestId("tab-market"));
    expect(mockMarket).toHaveBeenLastCalledWith(v.sub, true);
    await fireEvent.press(screen.getByTestId("tab-market"));
    await fireEvent.press(screen.getByTestId("tab-photos"));
    expect(screen.getByTestId("vehicle-panel-summary")).toHaveTextContent(/3 photos$/);
    expect(screen.queryByText("Recon estimate")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Photo: Driver's Side"));
    expect(screen.getByTestId("give-photos-sheet")).toHaveTextContent(/2 of 3 · Driver's Side$/);
    expect(mockMarket).toHaveBeenLastCalledWith(v.sub, true);
    const next = { ...v, sub: { ...v.sub, id: "s2" } };
    await rendered.rerender(<VehicleRedesign view={next} />);
    expect(mockMarket).toHaveBeenLastCalledWith(next.sub, false);
    expect(screen.queryByTestId("give-photos-sheet")).toBeNull();
    expect(screen.getByTestId("tab-recon").props.accessibilityState.selected).toBe(true);
    expect(screen.queryByLabelText("Photo: Driver's Side")).toBeNull();
    mockDesk = true;
    await rendered.rerender(<VehicleRedesign view={next} />);
    expect(mockMarket).toHaveBeenLastCalledWith(next.sub, true);
    expect(screen.queryByTestId("tab-market")).toBeNull();
  });

  it("labels estimates, keeps older prices separate and handles unavailable values", async () => {
    const v = view();
    v.sub.tu_values_attempt = { at: "2026-12-15T06:00:00Z", result_code: "MSG039" };
    const rendered = await render(<VehicleRedesign view={v} />);
    expect(screen.getByText("Reference figures unavailable")).toBeTruthy();
    expect(screen.getByTestId("covers-tu-latest")).toHaveTextContent(/couldn't match/);
    expect(screen.getByText(/Previous details: R 300 000 trade/)).toBeTruthy();
    const sub = { ...v.sub, value_estimate: { trade: 289000 } };
    await rendered.rerender(<VehicleRedesign view={{ ...v, sub }} />);
    const prices = within(screen.getByTestId("covers-reference-figures"));
    expect(prices.getByText("Estimated trade")).toBeTruthy();
    expect(prices.getByText("R 289 000")).toBeTruthy();
    expect(prices.getByText("Estimated retail")).toBeTruthy();
    expect(prices.getByText("—")).toBeTruthy();
    expect(prices.queryByText("TransUnion trade")).toBeNull();
    expect(prices.queryByTestId("figure-tu-mark")).toBeNull();  // an estimate is not TransUnion's
  });

  it("keeps the chosen repair selected when the main photos arrive later", async () => {
    const v = view();
    const sub = { ...v.sub, reconditioning_items: [{ label: "Dent", photos: ["", "dent.jpg"] }] };
    const ui = await render(<VehicleRedesign view={{ ...v, sub }} />);
    await fireEvent.press(screen.getByTestId("tab-photos"));
    await fireEvent.press(screen.getByLabelText("Photo: Recon · Dent"));
    expect(screen.getByTestId("give-photos-sheet")).toHaveTextContent(/1 of 1 · Recon · Dent$/);
    await ui.rerender(<VehicleRedesign view={{ ...v, sub: { ...sub, photos: { front: "front.jpg" } } }} />);
    expect(screen.getByTestId("give-photos-sheet")).toHaveTextContent(/2 of 2 · Recon · Dent$/);
  });

  it("counts delivered VIN reports only and preserves confirmation, role guards and pending orders", async () => {
    const v = view();
    const report = { type: "outvin_spec", status: "delivered" };
    const model = {
      ...v, sub: { ...v.sub, reportTypes: ["outvin_spec", "kredo_vin_history"], report_orders: [report] },
      outvinReportLabel: "BMW Factory Options (OEM Datacard)", canOrderReports: false,
      REPORT_CATALOG: { kredo_vin_history: { name: "Accident / Claim History" } },
      setViewingReport: jest.fn(), setConfirmReport: jest.fn(), showNoManagerAlert: jest.fn(),
    };
    const rendered = await render(<VehicleRedesign view={model} />);
    await fireEvent.press(screen.getByTestId("tab-reports"));
    expect(screen.getByTestId("vehicle-panel-summary")).toHaveTextContent(/1 of 2 ready$/);
    expect(screen.getByText("OEM Datacard")).toBeTruthy();
    expect(screen.queryByTestId("report-pdf")).toBeNull();
    expect(screen.getByTestId("download-pdf")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("View: BMW Factory Options (OEM Datacard)"));
    expect(model.setViewingReport).toHaveBeenCalledWith(report);
    await fireEvent.press(screen.getByTestId("report-kredo_vin_history"));
    expect(model.showNoManagerAlert).toHaveBeenCalledTimes(1);
    expect(model.setConfirmReport).not.toHaveBeenCalled();
    await rendered.rerender(<VehicleRedesign view={{ ...model, canOrderReports: true }} />);
    await fireEvent.press(screen.getByTestId("report-kredo_vin_history"));
    expect(model.setConfirmReport).toHaveBeenCalledWith({ type: "kredo_vin_history", name: "Accident / Claim History" });
    await rendered.rerender(<VehicleRedesign view={{ ...model, orderedReportTypes: new Set(["kredo_vin_history"]) }} />);
    expect(screen.getByTestId("report-kredo_vin_history")).toBeDisabled();
    expect(screen.getByTestId("vehicle-panel-summary")).toHaveTextContent(/1 of 2 ready$/);
  });
});

it.each([{ layout: "desktop", desk: true }, { layout: "phone", desk: false }])("opens only the ownership history from the $layout report list", async ({ desk }) => {
  mockDesk = desk;
  const base = view();
  const openCartrust = jest.fn();
  const model = {
    ...base, sub: { ...base.sub, vin: "WVWZZZ1KZAW000001" }, canOrderReports: true, openCartrust,
    cartrust: { status: "completed", ownership_status: "populated", ownership_summary: { count: 3, complete: false,
      timeline: [
        { kind: "current", name: "N. Dlamini", date_iso: "2025-09-11", email: "private@example.test" },
        { kind: "previous", name: "T. Jacobs", date_iso: "2023-04-05" },
        { kind: "previous", role: "title_holder", name: "Example Vehicle Distributors (Pty) Ltd", date_iso: "2022-04-22" },
        { kind: "previous", date_iso: "2022-03-01" },
      ] }, finance: "Private finance details", pdf_url: "https://example.test/report.pdf" },
  };
  const rendered = await render(<VehicleRedesign view={model} />);
  if (!desk) await fireEvent.press(screen.getByTestId("tab-reports"));
  await fireEvent.press(screen.getByLabelText("View: Ownership report"));
  const history = within(screen.getByTestId("ownership-history-sheet"));
  expect(history.getByText("Ownership history")).toBeTruthy();
  expect(history.getByText("At least 3")).toBeTruthy();
  expect(history.getByText("Current owner")).toBeTruthy();
  expect(history.getByText("N. Dlamini · 11 Sep 2025")).toBeTruthy();
  expect(history.getByText("T. Jacobs · 5 Apr 2023")).toBeTruthy();
  expect(history.getByText("1 Mar 2022")).toBeTruthy();
  const holder = history.getByText("Example Vehicle Distributors (Pty) Ltd · 22 Apr 2022");
  expect(holder).toHaveStyle({ textAlign: desk ? "right" : "left" });
  expect(holder.props.numberOfLines).toBeUndefined();
  expect(history.queryByText(/PDF|finance|private@example/)).toBeNull();
  expect(openCartrust).not.toHaveBeenCalled();

  await rendered.rerender(<VehicleRedesign view={{ ...model, cartrust: { status: "completed", ownership_status: "no_record" } }} />);
  expect(screen.getByText("No ownership record returned.")).toBeTruthy();
  expect(screen.queryByText(/N\. Dlamini/)).toBeNull();
  await fireEvent.press(screen.getByTestId("close-ownership-history"));
  expect(screen.queryByTestId("ownership-history-sheet")).toBeNull();
});

it("refreshes the open trading desk and invalidates a manager's review of the old cover", async () => {
  const placedAt = "2026-12-01T09:10:00Z";
  const revisedAt = "2026-12-01T12:20:00Z";
  const v = {
    ...view({ covers: [{ ...covers[0], created_at: placedAt, updated_at: placedAt }] }),
    loadCoverOffers: jest.fn(async (_activity?: boolean) => true),
    loadSub: jest.fn(async () => true),
    coverActivity: {
      latest_placed_at: placedAt, latest_revision_at: null as string | null,
      placement_incomplete: false, revision_incomplete: false, truncated: false,
    },
  };
  const { rerender } = await render(<VehicleRedesign view={v} />);
  await fireEvent.press(screen.getByTestId("open-cover-trading-desk"));
  expect(v.loadCoverOffers).toHaveBeenCalledWith(true);
  expect(within(screen.getByTestId("desk-event-a-placed")).getByText("01 Dec 2026, 11:10")).toBeTruthy();
  expect(screen.getByText("Last new cover")).toBeTruthy();
  expect(screen.getByText("Last price change")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("desk-review-sale"));
  expect(screen.getByTestId("save-outcome")).toBeDisabled(); // nobody is picked for the dealer (#1536)
  await fireEvent.press(screen.getByTestId("buyer-a"));
  expect(screen.getByTestId("save-outcome")).toBeEnabled();

  await act(async () => { mockChanges?.(); });
  expect(v.loadCoverOffers).toHaveBeenCalledTimes(2);
  await rerender(<VehicleRedesign view={{
    ...v,
    coverActivity: { ...v.coverActivity, latest_revision_at: revisedAt },
    coverOffers: [{ ...covers[0], created_at: placedAt, updated_at: revisedAt, price_zar: 315000,
      price_revision: { at: revisedAt, from_zar: 310000, to_zar: 315000 } }],
  }} />);
  const revision = within(screen.getByTestId("desk-event-a-raised"));
  expect(revision.getByText("01 Dec 2026, 14:20")).toBeTruthy();
  expect(revision.getByText("R 310 000")).toBeTruthy();
  expect(revision.getByText("R 315 000")).toBeTruthy();
  expect(screen.getAllByText(/\+R 5 000 at /).length).toBeGreaterThan(0);
  expect(screen.getByTestId("buyer-stale")).toBeTruthy();
  expect(screen.getByTestId("save-outcome")).toBeDisabled();
  expect(patches()).toHaveLength(0);
});

async function chooseOutcome(id: "record-sale" | "no-deal") {
  await fireEvent.press(screen.getAllByTestId(id)[0]);
}

it.each([
  { button: "record-sale", sheet: "sale-sheet", offers: covers },
  { button: "record-sale", sheet: "sale-sheet", offers: [] },
  { button: "no-deal", sheet: "nodeal-sheet", offers: covers },
  { button: "no-deal", sheet: "nodeal-sheet", offers: [] },
])("opens $sheet directly from the desktop footer without saving (case $#)", async ({ button, sheet, offers }) => {
  await render(<VehicleRedesign view={view({ covers: offers })} />);
  const footer = within(screen.getByTestId("vehicle-outcome"));
  expect(footer.getByRole("button", { name: "Deal done" })).toBeEnabled();
  expect(footer.getByRole("button", { name: "No deal" })).toBeEnabled();
  await fireEvent.press(footer.getByTestId(button));
  expect(screen.getByTestId(sheet)).toBeTruthy();
  expect(patches()).toHaveLength(0);
});

it("hides both desktop actions while the vehicle is awaiting pricing", async () => {
  const v = view({ covers: [] });
  v.sub.status = "pending";
  await render(<VehicleRedesign view={v} />);
  expect(screen.queryByTestId("record-sale")).toBeNull();
  expect(screen.queryByTestId("no-deal")).toBeNull();
});

it("keeps the customer offer separate from the highest open cover and displays real changes", async () => {
  const v = view({ deal: { dealer_offer_zar: 180000 }, covers: [
    { ...covers[0], price_zar: 265000, price_revision: { at: covers[0].updated_at, from_zar: 260000, to_zar: 265000 } },
    { ...covers[1], price_zar: 250000, price_revision: { at: covers[1].updated_at, from_zar: 252000, to_zar: 250000 } },
    { id: "closed", status: "expired", price_zar: 395000 },
  ] });
  v.sub.tu_values_trade = null;
  v.sub.tu_values_retail = null;
  v.sub.value_estimate = { trade: 284318, retail: 295063, answered: true };
  await render(<VehicleRedesign view={v} />);
  expect(screen.getByTestId("highest-cover")).toHaveTextContent("R 265 000");
  expect(screen.getByTestId("cover-percent")).toHaveTextContent("6.8% below");
  expect(screen.getByText("vs estimated trade")).toBeTruthy();
  expect(screen.queryByTestId("valuation-source-logo", { includeHiddenElements: true })).toBeNull(); // an estimate is not TransUnion's
  expect(screen.getByText("Back to My Valuations")).toBeTruthy();
  expect(screen.getByText("+R 5 000")).toBeTruthy();
  expect(screen.getByText("−R 2 000")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("covers-sort-amount"));
  expect(screen.getByTestId("highest-cover")).toHaveTextContent("R 265 000");
  expect(screen.getByTestId("edit-my-offer")).toHaveTextContent("Change offer");
  await fireEvent.press(screen.getByTestId("edit-my-offer"));
  await fireEvent.changeText(screen.getByTestId("my-offer"), "200000");
  await fireEvent.press(screen.getByText("Cancel"));
  expect(screen.getByTestId("customer-offer")).toHaveTextContent("R 180 000");
  expect(patches()).toHaveLength(0);
});

it.each([true, false])("keeps a newer My Offer typed while the last one saves, still to be saved (desktop %s, #1499)", async desk => {
  mockDesk = desk;
  await render(<VehicleRedesign view={view({ dealer_offer_zar: 180000 })} />);
  if (desk) await fireEvent.press(screen.getByTestId("edit-my-offer"));
  else await fireEvent.press(screen.getByText("My offer to customer"));
  await fireEvent.changeText(screen.getByTestId("my-offer"), "200000");
  const saving = fireEvent.press(screen.getByTestId("save-my-offer")); // answers with the save
  await waitFor(() => expect(patches()).toHaveLength(1));
  await fireEvent.changeText(screen.getByTestId("my-offer"), "260000");
  patches()[0].resolve({ deal: { dealer_offer_zar: 200000 } });
  await saving;
  await waitFor(() => expect(screen.getByTestId("save-my-offer")).toBeEnabled());
  expect(screen.getByTestId("save-my-offer")).toHaveTextContent("Save");
  expect(screen.getByTestId("my-offer").props.value).toBe("260 000");
});

it("does not position a cover against a missing reference or a closed deal", async () => {
  const v = view();
  v.sub.tu_values_trade = null;
  const result = await render(<VehicleRedesign view={v} />);
  expect(screen.getByTestId("highest-cover")).toHaveTextContent("R 310 000");
  expect(screen.getByTestId("cover-percent")).toHaveTextContent("—");
  await result.rerender(<VehicleRedesign view={view({ covers: [] })} />);
  expect(screen.getByTestId("highest-cover")).toHaveTextContent("—");
  await result.rerender(<VehicleRedesign view={view({ deal: { done: false } })} />);
  expect(screen.queryByTestId("cover-summary")).toBeNull();
  expect(screen.queryByTestId("record-sale")).toBeNull();
  expect(screen.queryByTestId("no-deal")).toBeNull();
  expect(screen.getByTestId("change-outcome")).toBeEnabled();
});

it.each([true, false])("asks before Change outcome clears a sale, and not for a no deal (#1616, desktop: %s)", async (desk) => {
  mockDesk = desk;
  const confirm = jest.mocked(dialog.confirm);
  confirm.mockClear();
  confirm.mockResolvedValueOnce(false);
  const result = await render(<VehicleRedesign view={view({ deal: { done: true, sold: true, sale_price_zar: 305000, buyer: { kind: "stock" } } })} />);
  await fireEvent.press(screen.getByTestId("change-outcome"));
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("R 305 000") }));
  expect(patches()).toHaveLength(0);
  void fireEvent.press(screen.getByTestId("change-outcome"));
  await waitFor(() => expect(patches()).toHaveLength(1));
  await result.unmount();
  mockPending = [];
  confirm.mockClear();
  await render(<VehicleRedesign view={view({ deal: { done: false } })} />);
  void fireEvent.press(screen.getByTestId("change-outcome"));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(confirm).not.toHaveBeenCalled();
});

it("shows service history, identifiers and the timeline open, and mileage for its age in place of the trade dial (#1101)", async () => {
  const v = view();
  Object.assign(v.sub, { year_registered: 2017, mileage: 184213, vin: "AFAPXXMJ2PHC12345", service_history: "Partial Service History",
    dealership_province: "Gauteng" });
  await render(<VehicleRedesign view={v} />);
  expect(screen.getByTestId("service-history")).toHaveTextContent("Service historyPartial");
  const ids = within(screen.getByTestId("vehicle-additional-details"));
  expect(ids.getByText("AFAPXXMJ2PHC12345")).toBeTruthy();
  expect(ids.getByText("Gauteng")).toBeTruthy();
  expect(within(screen.getByTestId("vehicle-details-block")).getByTestId("submission-timeline")).toBeTruthy();
  expect(screen.queryByTestId("show-identifiers")).toBeNull();
  expect(screen.getByTestId("cover-mileage-value")).toHaveTextContent("184 213 km");
  expect(screen.getByTestId("cover-mileage-band")).toBeTruthy();
  expect(within(screen.getByTestId("vehicle-header")).queryByTestId("deal-log-open")).toBeNull();
  expect(screen.getAllByTestId("valuation-source-logo", { includeHiddenElements: true })).toHaveLength(2); // trade and retail
  expect(screen.getByText("TransUnion trade")).toBeTruthy();
  expect(screen.getByText("TransUnion retail")).toBeTruthy();
  // Trade and retail in their own block directly above Covers received, no longer under My offer (owner, 23 Dec 2026)
  expect(within(screen.getByTestId("vehicle-facts")).queryByTestId("desktop-valuation")).toBeNull();
  expect(within(screen.getByTestId("vehicle-valuation")).getByTestId("valuation-retail")).toBeTruthy();
  const page = JSON.stringify(screen.toJSON());
  expect(page).toContain('"covers"');
  expect(page.indexOf('"vehicle-valuation"')).toBeLessThan(page.indexOf('"covers"'));
  // The two rows in the order the owner set on 25 Dec 2026 (#1530)
  const inOrder = (...ids: string[]) => { const at = ids.map(id => page.indexOf(`"${id}"`)); expect(at).not.toContain(-1); expect(at).toEqual([...at].sort((a, b) => a - b)); };
  inOrder("valuation-trade", "valuation-retail", "cover-percent", "highest-cover", "customer-offer");
  inOrder("vehicle-market", "vehicle-recon", "vehicle-reports");
  expect(screen.getByTestId("highest-cover")).toHaveTextContent("R 310 000");
});

it("the desktop pages are one picture, sized to the window (#1530)", () => {
  expect(detailScale(1280)).toBe(1);
  expect(detailScale(1440)).toBeCloseTo(1.148, 3);
  expect(detailScale(1920)).toBeCloseTo(1.593, 3);
  expect(detailScale(900)).toBe(0.85); // small windows stay readable
  expect(detailScale(3840)).toBe(1.6); // and very wide ones stop growing
  expect(detailScale(1280, 56)).toBeCloseTo(1.133, 3); // a collapsed menu leaves the page more room (#1551)
});

describe("My car: a resize keeps the outcome dialog and its draft (#506 review)", () => {
  it("keeps the agreed stock amount visible without naming a buyer on either layout", async () => {
    const v = view();
    const r = await render(<VehicleRedesign view={v} />);
    await chooseOutcome("record-sale");
    await fireEvent.press(screen.getByTestId("buyer-stock"));
    expect(screen.getByText("Keep for stock")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("agreed-price"), "110 000");
    expect(screen.getByText("Keep for stock · R 110 000")).toBeTruthy();
    mockDesk = false;
    await r.rerender(<VehicleRedesign view={v} />);
    expect(screen.getByText("Keep for stock · R 110 000")).toBeTruthy();
  });
  it("Deal done, a buyer chosen, a changed price, then a resize both ways: the dialog, buyer and price are kept", async () => {
    const v = view();
    const r = await render(<VehicleRedesign view={v} />);
    await chooseOutcome("record-sale");
    await fireEvent.press(screen.getByTestId("buyer-b"));
    await fireEvent.changeText(screen.getByTestId("agreed-price"), "299 000");
    mockDesk = false;
    await r.rerender(<VehicleRedesign view={v} />);
    expect(screen.getByTestId("agreed-price").props.value).toBe("299 000");
    expect(screen.getByTestId("buyer-b").props.accessibilityState.checked).toBe(true);
    expect(screen.getByText("Save: sold to Annelie")).toBeTruthy();
    mockDesk = true;
    await r.rerender(<VehicleRedesign view={v} />);
    expect(screen.getByTestId("agreed-price").props.value).toBe("299 000");
  });

  it("No deal with a reason chosen survives a resize", async () => {
    const v = view();
    const r = await render(<VehicleRedesign view={v} />);
    await chooseOutcome("no-deal");
    await fireEvent.press(screen.getByTestId("reason-Covers too low"));
    mockDesk = false;
    await r.rerender(<VehicleRedesign view={v} />);
    expect(screen.getByTestId("reason-Covers too low").props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId("save-nodeal")).toBeTruthy();
  });

  it("a save in flight during a resize is sent once and closes the dialog when it answers", async () => {
    const v = view();
    const r = await render(<VehicleRedesign view={v} />);
    await chooseOutcome("record-sale");
    await fireEvent.press(screen.getByTestId("buyer-a"));
    await fireEvent.press(screen.getByTestId("save-outcome")); // the PATCH is answered below
    await act(async () => {});
    expect(patches().length).toBe(1);
    mockDesk = false;
    await r.rerender(<VehicleRedesign view={v} />);
    await fireEvent.press(screen.getByTestId("save-outcome")); // a second press after the resize sends nothing
    await act(async () => {});
    expect(patches().length).toBe(1);
    const body = JSON.parse(patches()[0].init!.body!);
    expect(body).toMatchObject({ done: true, sold: true, sale_price_zar: 310000, buyer: { kind: "cover", cover_id: "a" } });
    await act(async () => { patches()[0].resolve({ deal: { done: true, buyer: { kind: "cover", cover_id: "a" } } }); });
    expect(screen.queryByTestId("sale-sheet")).toBeNull(); // closed, in the layout it was swapped to
    expect(patches().length).toBe(1);
  });
});

describe.each([["desktop", true], ["phone", false]])("#465 rules on the %s layout", (_name, desk) => {
  beforeEach(() => { mockDesk = desk as boolean; });

  it("Change leaves an unsaved outside sale and lets the owner pick a different buyer", async () => {
    await render(<VehicleRedesign view={view()} />);
    await chooseOutcome("record-sale");
    await fireEvent.press(screen.getByTestId("buyer-outside"));
    await fireEvent.changeText(screen.getByTestId("agreed-price"), "299 000");
    await fireEvent.press(within(screen.getByTestId("sale-sheet")).getByText("Change"));
    expect(screen.getByText("Who bought it?")).toBeTruthy();
    expect(screen.getByTestId("buyer-outside").props.accessibilityState.checked).toBe(false);
    expect(screen.getByTestId("agreed-price").props.value).toBe("");
    expect(screen.getByTestId("save-outcome")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("buyer-b"));
    expect(screen.getByText("Save: sold to Annelie")).toBeTruthy();
    expect(screen.getByTestId("agreed-price").props.value).toBe("305 000");
    expect(patches()).toHaveLength(0);
  });

  it("no Sell to or Decline on a cover; Deal done records who covered it, nobody chosen first (owner, 9 Dec)", async () => {
    await render(<VehicleRedesign view={view()} />);
    expect(screen.queryByTestId("sell-to-a")).toBeNull();
    expect(screen.queryByTestId("decline-cover-a")).toBeNull();
    await chooseOutcome("record-sale");
    expect(screen.getByText("Choose who bought it")).toBeTruthy();
    expect(screen.getByTestId("save-outcome")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("buyer-b"));
    expect(screen.getByText("Save: sold to Annelie")).toBeTruthy();
  });

  if (!desk) it("opens the saved customer offer on the installed app without opening an outcome", async () => {
    await render(<VehicleRedesign view={view({ dealer_offer_zar: 215000 })} />);
    await fireEvent.press(screen.getByText("My offer to customer"));
    expect(screen.getByTestId("my-offer").props.value).toBe("215 000");
    await fireEvent.changeText(screen.getByTestId("my-offer"), "260000");
    await fireEvent.press(screen.getByText("Timeline"));
    await fireEvent.press(screen.getByTestId("tab-photos"));
    expect(screen.getByTestId("my-offer").props.value).toBe("260 000");
    expect(screen.getByText("Unsaved")).toBeTruthy();
    expect(screen.queryByTestId("sale-sheet")).toBeNull();
    expect(patches()).toHaveLength(0);
  });

  it("a done deal shows only My Offer, and no cover can be sold to or declined", async () => {
    await render(<VehicleRedesign view={view({ deal: { done: true, dealer_offer_zar: 270000, purchase_price_zar: 280000, sale_price_zar: 310000, buyer: { kind: "cover", cover_id: "a" } } })} />);
    if (desk) expect(screen.getByTestId("customer-offer")).toHaveTextContent("R 270 000");
    else expect(screen.getByTestId("my-offer").props.value).toBe("270 000");
    expect(screen.queryByText("Buy-in")).toBeNull();
    expect(screen.queryByLabelText("Buy-in")).toBeNull();
    expect(screen.queryByTestId("sell-to-b")).toBeNull();
    expect(screen.queryByTestId("decline-cover-b")).toBeNull();
    expect(screen.getByTestId("cover-result-a").props.children).toBe("Bought for R 310 000");
  });

  it("leaves My Offer empty when only the purchase price is recorded", async () => {
    await render(<VehicleRedesign view={view({ deal: { done: true, purchase_price_zar: 180000 } })} />);
    if (desk) {
      expect(screen.getByTestId("customer-offer")).toHaveTextContent("—");
      expect(screen.getByTestId("edit-my-offer")).toHaveTextContent("Place offer"); // #1028
    } else expect(screen.getByTestId("my-offer").props.value).toBe("");
    expect(screen.queryByLabelText("Buy-in")).toBeNull();
  });

  if (desk) it.each([[0, "R 0", "Change offer"], [180000, "R 180 000", "Change offer"], [null, "—", "Place offer"]])(
    "an offer of %s reads %s and its button says %s", async (amount, shown, label) => { // a saved R0 is an offer (#1030 review)
      await render(<VehicleRedesign view={view({ deal: { dealer_offer_zar: amount } })} />);
      expect(screen.getByTestId("customer-offer")).toHaveTextContent(shown);
      expect(screen.getByRole("button", { name: label })).toBe(screen.getByTestId("edit-my-offer"));
    });

  it("off the live feed the open covers can still be chosen in Deal done (covers never expire)", async () => {
    await render(<VehicleRedesign view={view({ feed_until: PAST })} />);
    await chooseOutcome("record-sale");
    expect(screen.getByTestId("buyer-a")).toBeTruthy();
    expect(screen.getAllByText(/No longer open for covers/).length).toBeGreaterThan(0);
  });

  it("a dealer who can't record outcomes sees no outcome actions and can't change My Offer", async () => {
    await render(<VehicleRedesign view={view({ canEdit: false })} />);
    expect(screen.queryByTestId("sell-to-a")).toBeNull();
    expect(screen.queryByTestId("decline-cover-a")).toBeNull();
    expect(screen.queryByTestId("record-sale")).toBeNull();
    expect(screen.queryByTestId("no-deal")).toBeNull();
    expect(screen.queryByTestId("edit-my-offer")).toBeNull();
    if (!desk) expect(screen.getByTestId("my-offer").props.editable).toBe(false);
  });
});

describe("Trust Report builder", () => {
  it("keeps one Trust Report action in the phone header and preserves waiting and share eligibility", async () => {
    mockDesk = false;
    const v = view();
    const ui = await render(<VehicleRedesign view={v} />);
    const header = () => within(screen.getByTestId("vehicle-header-actions"));
    expect(header().getByTestId("share-open")).toBeTruthy();
    expect(header().getByLabelText("Open Trust Report PDF")).toBeEnabled();
    expect(header().getByTestId("trust-report-seal", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getAllByTestId("download-pdf")).toHaveLength(1);
    await ui.rerender(<VehicleRedesign view={{ ...view({ feed_until: PAST }), cartrustArriving: true }} />);
    expect(header().queryByTestId("share-open")).toBeNull();
    expect(header().getByLabelText("Trust Report in progress")).toBeDisabled();
    expect(header().queryByTestId("trust-report-seal", { includeHiddenElements: true })).toBeNull();
  });

  it("keeps R0 read-only without falling back to a previous amount", async () => {
    await render(<VehicleRedesign view={view({ dealer_offer_zar: 160000, deal: { dealer_offer_zar: 0 } })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    const option = screen.getByTestId("trust-report-offer");
    expect(within(option).getByText("R 0")).toBeTruthy();
    expect(option).toBeDisabled();
    expect(screen.queryByTestId("trust-report-add-offer")).toBeNull();
  });

  it("keeps the legacy offer read-only when the nested amount is null", async () => {
    await render(<VehicleRedesign view={view({ dealer_offer_zar: 160000, deal: { dealer_offer_zar: null } })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    expect(within(screen.getByTestId("trust-report-offer")).getByText("R 160 000")).toBeTruthy();
    expect(screen.queryByTestId("trust-report-add-offer")).toBeNull();
  });

  it.each([
    { offer: false, covers: false, file: "valuation.pdf" },
    { offer: true, covers: false, file: "valuation-with-offer.pdf" },
    { offer: false, covers: true, file: "valuation-dealer-file.pdf?include_offer=false" },
    { offer: true, covers: true, file: "valuation-dealer-file.pdf" },
  ])("only requests $file after Generate PDF", async ({ offer, covers, file }) => {
    await render(<VehicleRedesign view={view({ deal: { dealer_offer_zar: 244000 } })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    expect(screen.queryByTestId("report-path")).toBeNull();
    expect(within(screen.getByTestId("trust-report-offer")).getByText("R 244 000")).toBeTruthy();
    expect(screen.queryByText("Edit offer")).toBeNull();
    expect(screen.queryByTestId("trust-report-add-offer")).toBeNull();
    if (offer) await fireEvent.press(screen.getByTestId("trust-report-offer"));
    if (covers) await fireEvent.press(screen.getByTestId("trust-report-covers"));
    expect(screen.queryByTestId("report-path")).toBeNull();
    await fireEvent.press(screen.getByTestId("trust-report-generate"));
    const report = screen.getByTestId("report-path");
    expect(report.props.children).toBe("/api/submissions/s1/" + file);
    expect(report.props.accessibilityLabel).toBe(covers ? "internal" : "customer");
    await fireEvent.press(screen.getByTestId("trust-report-edit"));
    expect(screen.queryByTestId("report-path")).toBeNull();
    expect(patches()).toHaveLength(0);
  });

  it("lists external covers in the internal copy, only for a manager and only when the vehicle has them (#1635)", async () => {
    const outside = { id: "x", amount: 330000, phase: "matched", dealer: "Bayview", person: "Jamie", email: "j@example.com", mobile: "+27821234567",
      buyer: null, contact: null, created_at: "2026-12-01T12:00:00Z", revision: "r", bought: false };
    const answer = async (items: object[]) => act(async () => {
      mockPending.filter(p => p.path.endsWith("/external-covers")).at(-1)!.resolve({ enabled: true, open: true, items }); });
    const ui = await render(<VehicleRedesign view={view({ deal: { dealer_offer_zar: 244000 } })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    expect(screen.getByTestId("trust-report-external")).toBeDisabled();
    await answer([]);
    expect(screen.getByTestId("trust-report-external")).toBeDisabled();
    expect(screen.getByTestId("trust-report-external")).toHaveTextContent(/No external covers on this vehicle\./);
    await ui.unmount();

    await render(<VehicleRedesign view={view({ deal: { dealer_offer_zar: 244000 } })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    await answer([outside]);
    const path = async () => {
      await fireEvent.press(screen.getByTestId("trust-report-generate"));
      const { children, accessibilityLabel } = screen.getByTestId("report-path").props;
      await fireEvent.press(screen.getByTestId("trust-report-edit"));
      expect(accessibilityLabel).toBe("internal");
      return children.replace("/api/submissions/s1/", "");
    };
    expect(screen.getByTestId("trust-report-external")).toHaveTextContent(/1 external cover · Internal only/);
    await fireEvent.press(screen.getByTestId("trust-report-external"));
    expect(screen.getByText("Contains dealer names and cover prices. Do not send to customers.")).toBeTruthy();
    expect(await path()).toBe("valuation-dealer-file.pdf?include_offer=false&include_covers=false&include_external=true");
    await fireEvent.press(screen.getByTestId("trust-report-covers"));
    await fireEvent.press(screen.getByTestId("trust-report-offer"));
    expect(await path()).toBe("valuation-dealer-file.pdf?include_external=true");
  });

  it("shows no External Covers switch to a dealer who isn't a manager", async () => {
    await render(<VehicleRedesign view={view({ canEdit: false })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    expect(screen.queryByTestId("trust-report-external")).toBeNull();
  });

  it("orders the ticked reports (Run all), says why one is unavailable, shows no prices and waits for arrivals", async () => {
    const row = (code: string, label: string, state: string, reason?: string) =>
      ({ code, label, detail: label + " for this VIN", state, ...(reason ? { reason } : {}) });
    const listed = (arriving: boolean) => ({ arriving, sections: [
      row("accident", "Accident", "included"), row("tyres", "Tyres and recall analysis", arriving ? "arriving" : "available"),
      row("ownership", "Ownership", arriving ? "arriving" : "available"),
      row("spec", "Spec data", "unavailable", "Spec data isn’t available for this make."),
      row("finance", "Finance history", arriving ? "arriving" : "available"),
      row("service", "Service history", "unavailable", "Service history isn’t available for this make.")] });
    await render(<VehicleRedesign view={view({ deal: { dealer_offer_zar: 244000 } })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    const read = mockPending.find((p) => p.path === "/api/submissions/s1/trust-report/sections" && !p.init?.method);
    await act(async () => { read!.resolve(listed(false)); });
    const at = (code: string) => screen.getByTestId("trust-report-section-" + code);
    expect(at("accident")).toBeChecked();
    expect(at("spec")).toBeDisabled();
    expect(at("spec")).toHaveTextContent(/Spec data isn’t available for this make\./);
    await fireEvent.press(screen.getByTestId("trust-report-section-spec-info"));
    expect(screen.getByTestId("trust-report-section-spec-info-text")).toHaveTextContent("Spec data isn’t available for this make.");
    await fireEvent.press(screen.getByTestId("trust-report-run-all"));
    for (const code of ["tyres", "ownership", "finance"]) expect(at(code)).toBeChecked();
    expect(screen.getByTestId("trust-report-sections")).not.toHaveTextContent(/R\s?\d|price|cost/i);
    await fireEvent.press(screen.getByTestId("trust-report-generate"));
    const post = mockPending.find((p) => p.init?.method === "POST");
    expect(post!.path).toBe("/api/submissions/s1/trust-report/sections");
    expect(JSON.parse(post!.init!.body!)).toEqual({ sections: ["tyres", "ownership", "finance"] });
    await act(async () => { post!.resolve({ ...listed(true), errors: {} }); });
    expect(screen.queryByTestId("report-path")).toBeNull();
    expect(screen.getByTestId("trust-report-generate")).toBeDisabled();
    expect(screen.getByText("Your reports are on their way. Generate the PDF once they arrive.")).toBeTruthy();
    expect(patches()).toHaveLength(0);
  });

  it("leaves a report the car has out of the PDF when it is switched off, and orders nothing (#1649)", async () => {
    await render(<VehicleRedesign view={view({ deal: { dealer_offer_zar: 244000 } })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    const read = mockPending.find((p) => p.path === "/api/submissions/s1/trust-report/sections" && !p.init?.method);
    const row = (code: string, state: string) => ({ code, label: code, detail: code, state });
    await act(async () => { read!.resolve({ arriving: false, sections: [row("accident", "included"), row("tyres", "included"),
      row("ownership", "arriving"), row("spec", "available")] }); });
    const at = (code: string) => screen.getByTestId("trust-report-section-" + code);
    const path = async () => {
      await fireEvent.press(screen.getByTestId("trust-report-generate"));
      const file = screen.getByTestId("report-path").props.children.replace("/api/submissions/s1/", "");
      await fireEvent.press(screen.getByTestId("trust-report-edit"));
      return file;
    };
    expect(at("ownership")).toBeDisabled();  // on its way: the PDF waits for it
    await fireEvent.press(at("accident"));
    expect(at("accident")).not.toBeChecked();
    expect(at("accident")).toHaveTextContent(/Left out of this PDF/);
    expect(await path()).toBe("valuation.pdf?leave_out=accident");
    await fireEvent.press(at("tyres"));
    await fireEvent.press(screen.getByTestId("trust-report-offer"));
    expect(await path()).toBe("valuation-with-offer.pdf?leave_out=accident&leave_out=tyres");
    await fireEvent.press(screen.getByTestId("trust-report-covers"));
    expect(await path()).toBe("valuation-dealer-file.pdf?leave_out=accident&leave_out=tyres");
    await fireEvent.press(at("tyres"));
    expect(at("tyres")).toHaveTextContent(/Included in this Trust Report/);
    expect(await path()).toBe("valuation-dealer-file.pdf?leave_out=accident");
    await fireEvent.press(screen.getByTestId("trust-report-run-all"));
    for (const code of ["accident", "tyres", "spec"]) expect(at(code)).toBeChecked();
    expect(mockPending.filter((p) => p.init?.method === "POST")).toHaveLength(0);
  });

  it("shows the highest open cover, never a declined one, and says whether each switch is on", async () => {
    const list = [{ ...covers[0], id: "x", price_zar: 900000, status: "declined" }, { ...covers[0], id: "y", price_zar: 310000, status: "active" }];
    const r = await render(<VehicleRedesign view={view({ covers: list })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    const option = screen.getByTestId("trust-report-covers");
    expect(option).toHaveTextContent(/2 covers · Highest R 310 000/);
    expect(option).not.toBeChecked();
    await fireEvent.press(option);
    expect(screen.getByTestId("trust-report-covers")).toBeChecked();
    await r.rerender(<VehicleRedesign view={view({ covers: [list[0]] })} />);
    expect(screen.getByTestId("trust-report-covers")).not.toHaveTextContent(/Highest/);
  });

  it("disables unavailable options and never substitutes the buy-in for My Offer", async () => {
    await render(<VehicleRedesign view={view({ deal: { done: true, purchase_price_zar: 280000 }, canEdit: false, covers: [] })} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    expect(screen.getByTestId("trust-report-offer")).toBeDisabled();
    expect(screen.getByTestId("trust-report-covers")).toBeDisabled();
    expect(screen.queryByTestId("trust-report-add-offer")).toBeNull();
    await fireEvent.press(screen.getByTestId("trust-report-offer-info"));
    expect(screen.getByTestId("trust-report-offer-info-text")).toHaveTextContent("Ask a dealership manager to record My Offer on this vehicle.");
    await fireEvent.press(screen.getByTestId("trust-report-generate"));
    expect(screen.getByTestId("report-path").props.children).toBe("/api/submissions/s1/valuation.pdf");
    expect(patches()).toHaveLength(0);
  });

  it.each([{ layout: "phone", desk: false }, { layout: "desktop", desk: true }])(
    "removes the $layout add form when another manager records an offer", async ({ desk }) => {
    mockDesk = desk;
    const r = await render(<VehicleRedesign view={view()} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    expect(screen.getByTestId("trust-report-offer")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("trust-report-add-offer"));
    await fireEvent.changeText(screen.getByTestId("trust-report-offer-amount"), "145000");
    await r.rerender(<VehicleRedesign view={view({ deal: { dealer_offer_zar: 160000 } })} />);
    expect(screen.queryByTestId("trust-report-save-offer")).toBeNull();
    expect(screen.queryByTestId("trust-report-add-offer")).toBeNull();
    expect(within(screen.getByTestId("trust-report-offer")).getByText("R 160 000")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("trust-report-offer"));
    expect(screen.getByTestId("trust-report-offer")).toBeChecked();
    expect(patches()).toHaveLength(0);
  });

  it("saves only the purchase offer from the prompt when a buy-in is already recorded", async () => {
    const deal = { done: true, purchase_price_zar: 280000 };
    const v = view({ deal });
    const r = await render(<VehicleRedesign view={v} />);
    await fireEvent.press(screen.getByTestId("download-pdf"));
    await fireEvent.press(screen.getByTestId("trust-report-covers"));
    await fireEvent.press(screen.getByTestId("trust-report-add-offer"));
    expect(screen.getByTestId("trust-report-generate")).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("trust-report-offer-amount"), "12,34");
    expect(screen.getByTestId("trust-report-save-offer")).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("trust-report-offer-amount"), "262 500");
    await fireEvent.press(screen.getByTestId("trust-report-save-offer"));
    const [patch] = patches();
    expect(JSON.parse(patch.init!.body!)).toEqual({ dealer_offer_zar: 262500, offer_if_absent: true });
    expect(screen.queryByTestId("report-path")).toBeNull();
    const saved = { ...deal, dealer_offer_zar: 262500 };
    await act(async () => { patch.resolve({ deal: saved }); });
    await r.rerender(<VehicleRedesign view={view({ deal: saved })} />);
    expect(screen.queryByTestId("trust-report-add-offer")).toBeNull();
    expect(screen.getByTestId("trust-report-offer")).toBeChecked();
    expect(screen.queryByTestId("report-path")).toBeNull();
    await fireEvent.press(screen.getByTestId("trust-report-generate"));
    expect(screen.getByTestId("report-path").props.children).toBe("/api/submissions/s1/valuation-dealer-file.pdf");
    expect(screen.queryByLabelText("Buy-in")).toBeNull();
    expect(screen.getByTestId("customer-offer")).toHaveTextContent("R 262 500");
  });
});

describe("Condition & recon panel (#1330)", () => {
  const owned = (over: object) => { const v: any = view(); Object.assign(v, { isOwningDealer: true }); Object.assign(v.sub, { overall_condition: "Excellent", reconditioning_items: [{ category: "Tyres", amount_zar: 1200 }], marked_panels: [], ...over }); return v; };

  it("has no edit buttons for the owning dealer, on the panel or in View condition", async () => {
    await render(<VehicleRedesign view={owned({})} />);
    expect(screen.queryByLabelText("Edit condition & recon")).toBeNull();
    expect(screen.getByText("Recon estimate")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("view-body-panels"));
    expect(screen.getByTestId("body-panel-details")).toBeTruthy();
    expect(screen.queryByText("Edit condition")).toBeNull();
  });

  it.each([true, false])("shows only Subject to View for an unseen car (desktop %s)", async (desk) => {
    mockDesk = desk;
    await render(<VehicleRedesign view={owned({ unseen: true })} />);
    if (!desk) {
      expect(screen.getByTestId("tab-recon").props.accessibilityState.selected).toBe(true);
    }
    expect(screen.getByTestId("recon-unseen")).toHaveTextContent("Subject to View");
    for (const gone of ["Recon estimate", "Extras fitted", "Tyres"]) expect(screen.queryByText(gone)).toBeNull();
    expect(screen.queryByTestId("view-body-panels")).toBeNull();
  });
});

it("offers the ownership report again once the server takes a new order for it (M5, #1499)", async () => {
  const { renderHook } = require("@testing-library/react-native");
  const { useVehicleScreen } = require("@/src/redesign/vehicle/useVehicleScreen");
  const row = async (cartrust: object) => {
    const v = { ...view(), canOrderReports: true, setConfirmReport: jest.fn(), cartrustArriving: false, cartrustLoading: false, REPORT_CATALOG: { kredo_cartrust: { name: "Ownership report" } }, cartrust };
    Object.assign(v.sub, { vin: "WDD2050422R214104" });
    const hook = await renderHook(() => useVehicleScreen(v));
    return { v, row: hook.result.current.reportRows.find((r: { key: string }) => r.key === "kredo_cartrust") };
  };
  expect((await row({ status: "pending" })).row).toMatchObject({ cta: "Ordered", disabled: true });
  const late = await row({ status: "pending", can_reorder: true });
  expect(late.row).toMatchObject({ cta: "Order again", disabled: false, sub: "The ownership report never arrived. You can order it again." });
  late.row.onPress();
  expect(late.v.setConfirmReport).toHaveBeenCalledWith({ type: "kredo_cartrust", name: "Ownership report" });
});
