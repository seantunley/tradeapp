/** The admin car page on screen (#1126): the header and values panel, each of the seven tabs, and that Documents and
 *  History are read only when their tab opens. Backend mocked. */
import { fonts } from "@/src/theme";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

const mockCalls: string[] = [];
const mockApi = jest.fn(async (path: string): Promise<any> => {
  mockCalls.push(path);
  if (path.includes("/records")) {
    return {
      documents: [
        { kind: "valuation", edition: null, audience: "owner", for_name: "Northgate Motors", version: 2, versions: 2, created_at: "2026-12-15T13:48:00Z", size_bytes: 120000 },
        { kind: "valuation", edition: null, audience: "agent", for_name: "Ridgeway Auto", version: 1, versions: 1, created_at: "2026-12-15T15:19:00Z" },
      ],
      charges: [{ item: "Trust Report", at: "2026-12-15T13:00:00Z", payer_name: "Northgate Motors" }],
      shares: [],
      tu_lookups: [{ at: "2026-12-15T10:32:00Z", by: "vin", result: "No car on file", who: "System" }],
    };
  }
  if (path.includes("/admin/audit")) return { items: [{ seq: 2, at: "2026-12-15T15:19:00Z", event: "cover.placed", summary: "Cover of R655 000 placed on TA-000026", actor_name: "Thandi" }] };
  if (path === "/api/kredo/tu-values") return mockLookup;
  return {};
});
// What "Look up again" answers: the server sends the estimate dealers see with it (null: TransUnion's value stands).
const PRICED = { trade: 661000, retail: 744000, adjusted: { trade: 699000, retail: 780000 }, list_price: null, mm_code: "29035470", key: "K", fetched_at: "2026-12-15T18:00:00Z", last_attempt_at: "2026-12-15T18:00:00Z", value_estimate: null };
let mockLookup: any = PRICED;
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApi(path) }));
const mockConfirm = jest.fn(async () => true);
jest.mock("@/src/components/feedback/dialog", () => ({ useDialog: () => ({ confirm: mockConfirm }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/src/components/PhotoCarousel", () => () => null);
jest.mock("@/src/components/ComparableListingsCard", () => () => null);
jest.mock("@/src/components/WeBuyCarsListingsCard", () => () => null);
jest.mock("@/src/utils/authedPdf", () => ({ openAuthedPdfWeb: jest.fn(async () => "opened") }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: () => {}, info: () => {}, success: () => {} } }));

import { CarPage } from "@/src/features/admin-dashboard/sections/car/CarPage";

const FUTURE = new Date(Date.now() + 10 * 86_400_000).toISOString();
const selected = {
  id: "S1", reference: "TA-000026", year: 2022, make_name: "Jaguar", model_name: "E-PACE", derivative_name: "D200 HSE", mileage: 82000, colour: "Blue",
  dealer_name: "Sipho Dlamini", company_name: "Northgate Motors", dealer_phone: "082 555 0101", dealer_email: "sipho@example.test",
  created_at: "2026-12-05T10:31:00Z", feed_until: FUTURE, feed_days: 14, unseen: true, status: "priced", price: 658200, price_source: "transunion",
  tu_values_trade: 658200, tu_values_retail: 741500, tu_values_list_price: 1091200, tu_values_mm_code: "29035470", mm_code: "29035470",
  tu_values_found_by: "mm_code", tu_values_vin_match: { vin_missed: true }, tu_values_attempt: { mm_used: "29035470" }, market_values: { trade_price_zar: 800166, retail_price_zar: 874242 },
  deal: { dealer_offer_zar: 640000, dealer_offer_history: [{ price_zar: 630000, at: "2026-12-15T13:20:00Z" }, { price_zar: 640000, at: "2026-12-15T14:02:00Z", by_name: "Sipho" }] },
  mechanical_condition: 9, cosmetic_condition: 9, interior_condition: 9, history_condition: 6, overall_condition: "Good",
  marked_panels: [{ panel: "front_bumper", state: "Scratches", microns: 145 }, { panel: "left_front_tyre", state: null, tread_mm: 5.5, microns: null }],
  reconditioning_items: [{ label: "Tyres", category: "Tyres", amount_zar: 8000 }], reconditioning_total_zar: 8000,
  photos: { front: "https://img.test/front.jpg" },
  reports: { kredo_cartrust: { status: "completed", ownership_status: "populated", ownership_summary: { count: 2, timeline: [{ name: "A. Owner", kind: "current", role: "owner", date_iso: "2025-03-03" }] } } },
};
const covers = [
  { id: "c1", price_zar: 655000, status: "active", created_at: "2026-12-15T15:12:00Z", agent_name: "Thandi", agent_phone: "083 555 0142", agent_dealership_name: "Ridgeway Auto" },
  { id: "c2", price_zar: 630000, status: "declined", created_at: "2026-12-15T13:55:00Z", agent_name: "Ayesha", agent_dealership_name: "Metro Motor Group" },
];
const book = (over: Record<string, unknown> = {}) => ({ status: "ready", rows: covers, counts: { open: 1, all: 2 }, reload: jest.fn(), ...over });
const vm = (over: Record<string, unknown> = {}) => ({
  selected, isWideGrid: true, coverBook: book(), vinMatches: [], vinCompareOpen: false, setVinCompareOpen: jest.fn(), patchSelected: jest.fn(), loadList: jest.fn(),
  handleDelete: jest.fn(), deleting: false, setSelectedId: jest.fn(), setView: jest.fn(),
  analysing: false, handleAnalyse: jest.fn(), estimatingTyres: false, handleTyreEstimate: jest.fn(), ...over,
}) as any;

const open = (tab: string) => fireEvent.press(screen.getByTestId(`admin-detail-tab-${tab}`));

beforeEach(() => { mockCalls.length = 0; });

describe("the car page", () => {
  test("the submission reference, VIN and prices keep their data fonts", async () => {
    await render(<CarPage screen={vm({ selected: { ...selected, vin: "SAMPLEVIN12345678" } })} />);
    expect(screen.getByText(/\/\s+TA-000026/)).toHaveStyle({ fontFamily: fonts.mono });
    expect(screen.getByText("SAMPLEVIN12345678")).toHaveStyle({ fontFamily: fonts.mono });
    expect(screen.getAllByText(/741\s?500/)[0]).toHaveStyle({ fontFamily: fonts.number, fontVariant: ["tabular-nums"] });
  });

  test("header and values panel: each figure under its own source, nothing on buy-in or profit", async () => {
    await render(<CarPage screen={vm()} />);
    expect(screen.getByTestId("admin-submission-header")).toBeTruthy();
    expect(screen.getAllByText("In progress").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Vehicle unseen").length).toBeGreaterThan(0);
    expect(screen.getByTestId("admin-feed-badge")).toBeTruthy();
    expect(screen.getByTestId("admin-price-panel")).toBeTruthy();
    expect(screen.getByText("M&M code (VIN not on TransUnion's file)")).toBeTruthy();
    expect(screen.getAllByText(/658\s?200/).length).toBeGreaterThan(0);
    expect(screen.getByText("Not TransUnion")).toBeTruthy();
    expect(screen.queryByText(/profit|buy-in|purchase price|margin|binding cover|pricing agent/i)).toBeNull();
    expect(screen.getByText("matches TransUnion")).toBeTruthy();
    expect(mockCalls).toEqual([]);  // nothing but the open read is made on opening
  });

  test("a VIN matched to another variant is named, never called missing from TransUnion's file (#1596)", async () => {
    // As submitted, before any refresh: the reason comes with the accepted lookup and there is no attempt on the car yet.
    const car = { ...selected, tu_values_attempt: undefined, tu_values_vin_match: { vin_vehicle: { mm_code: "35081410", name: "RRS 3.0 V6 HSE" } } };
    await render(<CarPage screen={vm({ selected: car })} />);
    expect(screen.getByText("M&M code (TransUnion matched the VIN to RRS 3.0 V6 HSE)")).toBeTruthy();
    expect(screen.getByText(/^TransUnion matched the VIN to RRS 3\.0 V6 HSE, so/)).toBeTruthy();
    expect(screen.queryByText(/not on TransUnion/)).toBeNull();
  });

  test.each([["no record of it", undefined, undefined], ["a lookup that didn't say", {}, { mm_used: "29035470" }]])(
    "found by M&M code with %s: the VIN is never said to be missing (#1596)", async (_name, vinMatch, attempt) => {
      await render(<CarPage screen={vm({ selected: { ...selected, tu_values_vin_match: vinMatch, tu_values_attempt: attempt } })} />);
      expect(screen.getByText("TransUnion found this car by its M&M code")).toBeTruthy();
      expect(screen.getByText(/What TransUnion said for the VIN was not kept/)).toBeTruthy();
      expect(screen.getAllByText("M&M code").length).toBeGreaterThan(1); // the row's name, and "Found by" with no reason
      expect(screen.queryByText(/not on TransUnion|matched the VIN/)).toBeNull();
    });

  test("no car for the VIN: says so, and sends nobody to a lookup the page doesn't have (#1614)", async () => {
    await render(<CarPage screen={vm({ selected: { ...selected, tu_values_trade: null, tu_values_retail: null, tu_values_found_by: null, tu_values_attempt: { result_code: "MSG039" } } })} />);
    expect(screen.getAllByText("TransUnion has no car for this VIN.")).toHaveLength(2); // the callout and the TransUnion card
    expect(screen.getByTestId("admin-tu-lookup-again")).toBeTruthy();
  });

  test("vehicle, covers and reports tabs read from the car and its covers", async () => {
    await render(<CarPage screen={vm()} />);
    await open("vehicle");
    expect(screen.getByText("Front bumper")).toBeTruthy();
    expect(screen.getByText("Total")).toBeTruthy();
    await open("covers");
    expect(screen.getByText("Ridgeway Auto")).toBeTruthy();
    expect(screen.getByText("Declined by owner")).toBeTruthy();
    expect(screen.getByTestId("admin-cover-whatsapp-c1")).toBeTruthy();
    await open("reports");
    expect(screen.getByTestId("admin-ownership-report")).toBeTruthy();
    expect(screen.getByText("A. Owner")).toBeTruthy();
    expect(mockCalls).toEqual([]);
  });

  test("Documents and History read their data only when opened; Lookups then shows its count", async () => {
    await render(<CarPage screen={vm()} />);
    expect(screen.getByText("Lookups")).toBeTruthy();  // there from the start, without a count until read
    await open("documents");
    await act(async () => {});
    expect(mockCalls).toEqual(["/api/admin/submissions/S1/records"]);
    expect(screen.getAllByText("Trust Report").length).toBeGreaterThan(0);
    expect(screen.getByText("Cover copy")).toBeTruthy();
    expect(screen.getAllByTestId("admin-document-open")).toHaveLength(1);  // a covering dealer's copy has no Open
    expect(screen.getByTestId("admin-tu-lookups")).toBeTruthy();
    await open("history");
    await act(async () => {});
    expect(mockCalls).toHaveLength(2);
    expect(mockCalls[1]).toBe("/api/admin/audit?collection=submissions&entity_id=S1&limit=100");
    expect(screen.getByText(/Cover of R655 000 placed on TA-000026/)).toBeTruthy();
    await open("summary");
    await open("documents");
    expect(mockCalls).toHaveLength(2);  // kept while the car stays open: no second read
  });

  test("Lookups reads the records on its first press, and Documents then reuses that read", async () => {
    await render(<CarPage screen={vm()} />);
    await fireEvent.press(screen.getByTestId("admin-tu-lookups"));
    await act(async () => {});
    expect(mockCalls).toEqual(["/api/admin/submissions/S1/records"]);
    expect(screen.getByText("Lookups (1)")).toBeTruthy();
    expect(screen.getByText("by VIN · System")).toBeTruthy();
    await open("documents");
    expect(screen.getByText("Cover copy")).toBeTruthy();
    expect(mockCalls).toHaveLength(1);
  });

  test("shows both TransUnion prices: the guide's, and the one adjusted for the car (#1595)", async () => {
    const view = await render(<CarPage screen={vm({ selected: { ...vm().selected, tu_values_adjusted: { trade: 701000, retail: 789000 } } })} />);
    const card = () => within(screen.getByTestId("admin-tu-card"));
    expect(card().getByText("Guide price, shown to dealers")).toBeTruthy();
    expect(card().getByText(/658.200/)).toBeTruthy();
    expect(within(screen.getByTestId("admin-tu-adjusted")).getByText(/701.000/)).toBeTruthy();
    expect(within(screen.getByTestId("admin-tu-adjusted")).getByText(/789.000/)).toBeTruthy();
    await view.rerender(<CarPage screen={vm()} />); // looked up before it was kept
    expect(screen.queryByTestId("admin-tu-adjusted")).toBeNull();
    expect(screen.getByTestId("admin-tu-adjusted-none")).toBeTruthy();
  });

  test("Look up again asks first, uses the guarded lookup, and shows the new figures", async () => {
    const patchSelected = jest.fn(), loadList = jest.fn();
    await render(<CarPage screen={vm({ patchSelected, loadList })} />);
    mockConfirm.mockResolvedValueOnce(false);
    await fireEvent.press(screen.getByTestId("admin-tu-lookup-again"));
    await act(async () => {});
    expect(mockCalls).toEqual([]);  // declined: nothing asked, nothing paid
    await fireEvent.press(screen.getByTestId("admin-tu-lookup-again"));
    await act(async () => {});
    expect(mockConfirm).toHaveBeenCalledTimes(2);
    expect(mockCalls).toEqual(["/api/kredo/tu-values"]);  // the car isn't read again: the answer carries the estimate
    expect(patchSelected).toHaveBeenCalledWith("S1", expect.objectContaining({ tu_values_trade: 661000, tu_values_retail: 744000, tu_values_adjusted: { trade: 699000, retail: 780000 } }));
  });

  test.each([
    ["a price, then no car: the server's new estimate", { trade: null, retail: null, list_price: null, mm_code: null, result_code: "MSG039", key: "K", fetched_at: null, last_attempt_at: "2026-12-15T18:00:00Z", value_estimate: { trade: 195000, retail: 221000 } },
      { trade: 195000, retail: 221000 }],
    ["the estimate, then a price: the estimate cleared", PRICED, null],
    ["no car and no current guide: no estimate", { trade: null, retail: null, result_code: "MSG039", key: "K", last_attempt_at: "2026-12-15T18:00:00Z", value_estimate: null }, null],
  ])("Look up again takes the estimate dealers see from the answer: %s", async (_name, answer, estimate) => {
    mockLookup = answer;
    const patchSelected = jest.fn(), loadList = jest.fn();
    await render(<CarPage screen={vm({ patchSelected, loadList, selected: { ...vm().selected, value_estimate: { trade: 1, retail: 1 } } })} />);
    await fireEvent.press(screen.getByTestId("admin-tu-lookup-again"));
    await act(async () => {});
    expect(mockCalls).toEqual(["/api/kredo/tu-values"]);  // one lookup; no other read that could fetch the guide
    expect(patchSelected).toHaveBeenLastCalledWith("S1", expect.objectContaining({ value_estimate: estimate }));
    expect(loadList).toHaveBeenCalledTimes(1);  // the queue shows this value and counts cars without one (#1499)
    mockLookup = PRICED;
  });

  test("covers still loading or failed are never shown as none; a retry reads again", async () => {
    const view = await render(<CarPage screen={vm({ coverBook: book({ status: "loading", rows: [], counts: null }) })} />);
    expect(screen.getAllByText("Loading…").length).toBeGreaterThan(0);
    await open("covers");
    expect(screen.getByText("Loading the covers…")).toBeTruthy();
    expect(screen.queryByText("No covers have been given on this car.")).toBeNull();
    const reload = jest.fn();
    await view.rerender(<CarPage screen={vm({ coverBook: book({ status: "failed", rows: [], counts: null, reload }) })} />);
    await fireEvent.press(screen.getByTestId("admin-covers-tab-retry"));
    expect(reload).toHaveBeenCalled();
    expect(screen.queryByText("No covers have been given on this car.")).toBeNull();
  });

  test("more covers than the list holds: the full count and a note", async () => {
    await render(<CarPage screen={vm({ coverBook: book({ counts: { open: 101, all: 102 } }) })} />);
    expect(screen.getByText("101 open, 1 closed or declined")).toBeTruthy();
    await open("covers");
    expect(screen.getByTestId("admin-covers-truncated")).toBeTruthy();
  });

  test("a closed car shows no days left open for covers", async () => {
    await render(<CarPage screen={vm({ selected: { ...selected, can_place_cover: false, deal: { done: true } } })} />);
    expect(screen.getByText("Closed")).toBeTruthy();
    expect(screen.getAllByText("No longer open for covers").length).toBeGreaterThan(0);
  });

  test("a failed panel-photo read is said so, with a retry, beside the other photos", async () => {
    const car = { ...selected, panel_photo_ids: ["p1"], reconditioning_items: [{ label: "Tyres", category: "Tyres", amount_zar: 8000, photos: ["https://img.test/r.jpg"] }] };
    mockApi.mockRejectedValueOnce(new Error("500"));
    await render(<CarPage screen={vm({ selected: car })} />);
    await open("photos");
    await act(async () => {});
    expect(screen.getByTestId("admin-panel-photos-failed")).toBeTruthy();
    expect(screen.getByTestId("admin-recon-thumb-0-0")).toBeTruthy();
    expect(mockCalls).toEqual([]);  // the rejected read is not recorded by the mock
    await fireEvent.press(screen.getByTestId("admin-panel-photos-retry"));
    await act(async () => {});
    expect(mockCalls).toEqual(["/api/submissions/S1/panel-photos"]);
    expect(screen.queryByTestId("admin-panel-photos-failed")).toBeNull();
  });

  test("a failed records read says it is not available yet", async () => {
    mockApi.mockRejectedValueOnce(new Error("404"));
    await render(<CarPage screen={vm()} />);
    await open("documents");
    await act(async () => {});
    expect(screen.getByText("Not available yet")).toBeTruthy();
  });

  test("earlier valuations open as a card on the page, and closing keeps the car open", async () => {
    const setVinCompareOpen = jest.fn();
    const matches = [{ id: "S0", reference: "TA-000009", created_at: "2026-09-02T10:00:00Z", dealer_name: "Coastline", mileage: 74500 }];
    const view = await render(<CarPage screen={vm({ vinMatches: matches, vinCompareOpen: true, setVinCompareOpen })} />);
    expect(screen.getByTestId("admin-compare-card")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("vin-compare-close"));
    expect(setVinCompareOpen).toHaveBeenCalledWith(false);
    await view.rerender(<CarPage screen={vm({ vinMatches: matches, vinCompareOpen: false, setVinCompareOpen })} />);
    expect(screen.queryByTestId("admin-compare-card")).toBeNull();
    expect(screen.getByTestId("admin-submission-header")).toBeTruthy();
  });
});
