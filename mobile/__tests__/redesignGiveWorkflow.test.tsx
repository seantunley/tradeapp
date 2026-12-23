/**
 * Review on #508: the desktop Give cover workflow, rendered (the table, the car open under its row (#615), the confirmation).
 * Give → the next car; decline (#464: the car leaves this dealer's Waiting) → the next car; reprice after the owner
 * declined (#460); the live-feed cutoff (#454, can_place_cover); a confirmation left open when the car leaves the
 * feed; and a change of acting dealership while a car is open.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";

type Pending = { path: string; method: string; body?: string; resolve: (v: unknown) => void };
let mockPending: Pending[] = [];
let mockActing: string | null = null;
let mockG: any;

jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { method?: string; body?: string }) =>
    new Promise((resolve) => { mockPending.push({ path, method: init?.method ?? "GET", body: init?.body, resolve }); }),
}));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockWidth >= 960 }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn() }, subscribeToasts: () => () => {} }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/redesign/give/useGiveCover", () => ({ useGiveCover: () => mockG }));
jest.mock("@/src/redesign/vehicle/useMarket", () => ({ useMarket: () => [] }));
jest.mock("@/src/redesign/give/CarDetailView", () => ({ CarDetailView: () => null })); // its own tests: redesignGiveDetail
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useIsFocused: () => true, useFocusEffect: (fn: React.EffectCallback) =>
  jest.requireActual<typeof React>("react").useEffect(fn, [fn]),
  useRouter: () => ({ push: mockPush }), Link: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/src/redesign/Page", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  const pass = ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children);
  return { Page: pass, PageControls: pass, Columns: pass, Main: pass, Rail: pass, PageHead: () => null };
});
jest.mock("@/src/redesign/Sheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, title, children, actions, testID }: any) =>
    (open ? React.createElement(View, { testID: testID ?? "sheet" }, React.createElement(Text, null, title), typeof children === "string" ? React.createElement(Text, null, children) : children, actions) : null) };
});
jest.mock("@/src/redesign/submit/controls", () => ({ Select: () => null }));
let mockWidth = 1440; // the browser window: the table's columns follow it (review #618)
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true, default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));

const { GiveRedesign } = require("@/src/redesign/give/GiveRedesign");
const { layoutFor } = require("@/src/redesign/give/OpenCar");

const car = (id: string, extra: object = {}) => ({ id, make_name: "VW", model_name: id, reference: `TA-${id}`, can_place_cover: true, ...extra });
const detail = (id: string, extra: object = {}) => ({ submission: { id, make_name: "VW", model_name: id, tu_values_trade: 250000, tu_values_retail: 290000 },
  my_cover: null, can_place_cover: true, ...extra });
const posts = () => mockPending.filter((p) => p.method === "POST");

async function answer(path: string, body: unknown = {}, method = "GET") {
  const i = mockPending.findIndex((p) => p.path === path && p.method === method);
  expect(i).toBeGreaterThanOrEqual(0);
  const [p] = mockPending.splice(i, 1);
  await act(async () => { p.resolve(body); });
}
async function openRow(id: string, body = detail(id)) {
  await fireEvent.press(screen.getByTestId(`give-table-row-${id}`));
  await answer(`/api/cover/submissions/${id}`, body);
}
async function typeAndConfirm(amount: string) {
  await fireEvent.changeText(screen.getByTestId("cover-value"), amount);
  await fireEvent.press(screen.getByTestId("cover-give"));
  expect(screen.getByTestId("confirm-cover")).toBeTruthy();
}

beforeEach(async () => {
  await AsyncStorage.removeItem("give.viewMode");
  mockPending = [];
  mockActing = null;
  mockPush.mockClear();
  mockWidth = 1440;
  mockG = {
    res: ["a", "b", "c"].map((id) => car(id)), fresh: [], tab: "waiting", counts: { waiting: 3, given: 0, declined: 0 },
    f: { q: "", newOnly: false, prov: null, body: null, mil: [] }, set: jest.fn(), setTab: jest.fn(), sort: { key: "left", dir: 1 }, sortBy: jest.fn(),
    provinces: [], on: 0, clear: jest.fn(), countLine: "3 cars waiting for your cover", loading: false, error: null, hasData: true, cut: null,
    saved: { rows: [], canSave: false, hint: "", isCurrent: () => false, meta: () => "", toggle: jest.fn(), remove: jest.fn(), save: jest.fn(), preview: () => null },
    savedCars: { has: () => false, toggle: jest.fn(), forget: jest.fn() }, savedOnly: false, setSavedOnly: jest.fn(), savedN: 0,
    unavailable: [], forgetUnavailable: jest.fn(),
    reload: jest.fn(), flash: jest.fn(), flashText: null, unflash: jest.fn(),
  };
});

it("routes an installed phone through the swipe feed with Skip separate from both directions", async () => {
  mockWidth = 390;
  await render(<GiveRedesign />);
  const pager = within(screen.getByTestId("car-pager"));
  expect(pager.queryByText("Skip car")).toBeNull();
  await fireEvent.press(pager.getByTestId("cover-next"));
  expect(screen.getByTestId("card-b")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("cover-prev"));
  expect(screen.getByTestId("card-a")).toBeTruthy();
  expect(posts()).toHaveLength(0);
});

it("identifies the live feed as the countdown next to a standing cover on the phone", async () => {
  mockWidth = 390;
  mockG.tab = "given";
  mockG.res = [car("a", { my_cover: { price_zar: 245000 }, open_until: new Date(Date.now() + 56 * 60000).toISOString() })];
  await render(<GiveRedesign />);
  const given = within(screen.getByTestId("car-a"));
  expect(given.getByText("Your cover R 245 000")).toBeTruthy();
  expect(given.getByText("Open for covers")).toBeTruthy();
  expect(given.getByLabelText("Open for covers, 56m left")).toBeTruthy();
});

it("an open car on the phone that the loaded rows no longer hold keeps its price box while the car takes covers (#1499)", async () => {
  mockWidth = 390;
  mockG.tab = "given";
  mockG.listedCar = (id: string) => mockG.res.find((c: { id: string }) => c.id === id);
  mockG.leftLists = () => false; // there are more pages than the ones loaded
  const view = await render(<GiveRedesign />);
  await fireEvent.press(screen.getByTestId("car-c"));
  await answer("/api/cover/submissions/c", detail("c"));
  await fireEvent.changeText(screen.getByTestId("cover-value"), "250000");
  mockG = { ...mockG, res: [car("a")] }; // a refresh brought back only the first page
  await view.rerender(<GiveRedesign />);
  expect(screen.queryByTestId("open-off-feed")).toBeNull();
  expect(screen.getByTestId("cover-value").props.value).toBe("250 000");
  expect(screen.getByTestId("bar-place-cover")).toBeTruthy();
  mockG = { ...mockG, res: [car("a"), car("c", { can_place_cover: false })] }; // the list says it closed
  await view.rerender(<GiveRedesign />);
  expect(screen.getByTestId("open-off-feed")).toBeTruthy();
  expect(screen.queryByTestId("bar-place-cover")).toBeNull();
});

describe("Give cover on the desktop: the table and a car opened in place (#615)", () => {
  it("shows the compact list, personal status and source for the two reference values", async () => {
    mockG.res = [car("a", { tu_values_trade: 250000, tu_values_retail: 290000, open_cover_count: 3, my_cover: { price_zar: 245000, status: "active" } }), car("b")];
    await render(<GiveRedesign />);
    for (const h of ["Vehicle", "Your status", "Trade reference", "Retail", "Cover deadline"]) expect(screen.getByText(h)).toBeTruthy();
    expect(screen.queryByText("Transmission")).toBeNull();
    expect(screen.getByText("R 250 000")).toBeTruthy();
    expect(screen.getByText("R 290 000")).toBeTruthy();
    expect(screen.getByText("Your cover R 245 000")).toBeTruthy();
    expect(screen.getByText("TransUnion")).toBeTruthy();
    expect(screen.getByText("Cover needed")).toBeTruthy();
  });

  it("keeps opened cars in Waiting and labels estimate-only prices", async () => {
    mockG.res = [car("a", { viewed_before: true, value_estimate: { trade: 240000 }, open_until: new Date(Date.now() + 56 * 60000).toISOString() })];
    await render(<GiveRedesign />);
    expect(screen.getByText("Viewed before")).toBeTruthy();
    expect(screen.getByText("56m left")).toBeTruthy();
    expect(screen.getByText("Estimate")).toBeTruthy();
    expect(screen.queryByText("TransUnion")).toBeNull();
  });

  it("keeps the open vehicle and draft amount when switching layouts without placing a cover", async () => {
    await render(<GiveRedesign />);
    await openRow("a");
    await fireEvent.changeText(screen.getByTestId("cover-value"), "315000");
    for (const layout of ["grid", "list"]) {
      await fireEvent.press(screen.getByTestId(`vehicle-layout-${layout}`));
      await answer("/api/cover/submissions/a", detail("a"));
      expect(screen.getByTestId("cover-value").props.value).toBe("315 000");
      expect(posts()).toEqual([]);
    }
  });

  it("groups make and model in the list and keeps the branded block heading", async () => {
    mockG.res = [
      car("a", { year_registered: 2022, make_name: "Toyota", model_name: "Fortuner", derivative_name: "Fortuner 2.8 GD-6 4x4", license_number: "PRIVATE", mileage: 44200 }),
      { id: "b", reference: "TA-legacy", can_place_cover: true },
    ];
    await render(<GiveRedesign />);
    const heading = (id: string) => within(screen.getByTestId(id));
    const logo = "vehicle-list-make-logo";
    expect(heading("give-table-row-a").getByText("2022 Toyota Fortuner")).toBeTruthy();
    expect(heading("give-table-row-a").getByText("2.8 GD-6 4x4")).toBeTruthy();

    expect(heading("give-table-row-a").getByText(/44 200 km/)).toBeTruthy();
    expect(heading("give-table-row-a").queryByText(/PRIVATE/)).toBeNull();
    await fireEvent.press(screen.getByTestId("vehicle-layout-grid"));
    const block = heading("give-block-a");
    expect(block.getByText("2022 Toyota")).toBeTruthy();
    expect(block.getByText("Fortuner 2.8 GD-6 4x4")).toBeTruthy();
    expect(block.getByTestId(logo, { includeHiddenElements: true })).toBeTruthy();

    const older = within(heading("give-block-b").getByTestId("vehicle-list-name"));
    expect(older.getByText("TA-legacy")).toBeTruthy();
    expect(older.queryByTestId(logo, { includeHiddenElements: true })).toBeNull();
  });

  it("clicking a row opens the car under it, in place; clicking it again shuts it", async () => {
    await render(<GiveRedesign />);
    const row = () => screen.getByTestId("give-table-row-b");
    expect(row().props.accessibilityState?.expanded).toBe(false);
    await openRow("b", detail("b", { submission: { ...detail("b").submission, reconditioning_total_zar: 3200 } }));
    expect(row().props.accessibilityState?.expanded).toBe(true);
    const open = screen.getByTestId("give-table-open-b");
    expect(within(open).getByTestId("open-car")).toBeTruthy();
    for (const k of ["Year", "Fuel", "Transmission", "Body type", "Colour", "Mileage", "Service history", "Recon estimate"]) {
      expect(within(open).getByText(k)).toBeTruthy();
    }
    expect(within(open).getByText("R 3 200")).toBeTruthy();
    expect(within(open).getByTestId("cover-value")).toBeTruthy();
    await fireEvent.press(within(open).getByLabelText("Add R 1 000"));
    expect(within(open).getByTestId("cover-value").props.value).toBe("251 000");
    expect(within(open).getByText("+0.4%")).toBeTruthy();
    await fireEvent.press(within(open).getByLabelText("Take off R 1 000"));
    expect(within(open).getByTestId("cover-value").props.value).toBe("250 000");
    expect(within(open).getByText(/other dealers never do/)).toBeTruthy();
    expect(within(open).getByTestId("cover-decline")).toBeTruthy();
    expect(within(open).getByTestId("cover-give")).toBeTruthy();
    expect(screen.queryByTestId("give-table-open-a")).toBeNull(); // only that row opens
    await fireEvent.press(row());
    expect(screen.queryByTestId("open-car")).toBeNull();
    expect(row().props.accessibilityState?.expanded).toBe(false);
  });

  it("Save for later (#688): the Saved filter, the open car's toggle, and saved cars that are gone, with Remove", async () => {
    mockG.savedN = 2;
    mockG.savedCars = { has: (id: string) => id === "b", toggle: jest.fn(), forget: jest.fn() };
    mockG.unavailable = ["zz", "yy"];
    await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("give-tab-saved")); // the Saved filter, with its count
    expect(screen.getByText("Saved 2")).toBeTruthy();
    expect(mockG.setSavedOnly).toHaveBeenCalledWith(true);
    expect(screen.getByText("2 saved cars are no longer available.")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("give-saved-forget"));
    expect(mockG.forgetUnavailable).toHaveBeenCalled();
    expect(within(screen.getByTestId("give-table-row-b")).getByText("Saved")).toBeTruthy();
    await openRow("b", detail("b"));
    const open = screen.getByTestId("give-table-open-b");
    expect(within(open).getByText("Saved for later · Remove")).toBeTruthy(); // the open car's toggle shows its state
    await fireEvent.press(within(open).getByTestId("open-save"));
    expect(mockG.savedCars.toggle).toHaveBeenCalledWith("b");
  });

  it("opens the full car page and lets the dealer go directly to reports", async () => {
    await render(<GiveRedesign />);
    await openRow("a");
    await fireEvent.press(screen.getByTestId("open-details"));
    expect(mockPush).toHaveBeenCalledWith("/cover/a");
    await fireEvent.press(screen.getByTestId("give-open-reports"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/cover/[id]", params: { id: "a", tab: "reports" } });
  });
});

describe("Give cover on the desktop: sorting by the column heads, as the prototype (#622)", () => {
  it("shows the active order in the header and keeps mileage in the sort menu", async () => {
    mockG.res = [car("a", { mileage: 90000 }), car("b", { mileage: 20000 }), car("c", { mileage: 50000 })];
    await render(<GiveRedesign />);
    expect(screen.getByTestId("give-table-head-left").props["aria-sort"]).toBe("ascending");
    await fireEvent.press(screen.getByTestId("give-table-sort-left"));
    expect(mockG.sortBy).toHaveBeenCalledWith("left");
    await fireEvent.press(screen.getByTestId("give-sort"));
    await fireEvent.press(screen.getByTestId("give-sort-km"));
    expect(mockG.sortBy).toHaveBeenCalledWith("km");
    mockG = { ...mockG, sort: { key: "km", dir: -1 } };
    await screen.rerender(<GiveRedesign />);
    expect(screen.getByText("Mileage ↓")).toBeTruthy();
    const order = screen.getAllByTestId(/^give-table-row-/).map((r) => r.props.testID);
    expect(order).toEqual(["give-table-row-a", "give-table-row-c", "give-table-row-b"]);
  });

  it("sorts TA numbers and plates numerically with missing registrations last", async () => {
    mockG.res = [car("a", { reference: "TA-10", license_number: "CA 10" }), car("b", { reference: "TA-2", license_number: "ca-2" }), car("c", { reference: "TA-20" })];
    await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("give-sort"));
    await fireEvent.press(screen.getByTestId("give-sort-ref"));
    expect(mockG.sortBy).toHaveBeenCalledWith("ref");
    mockG = { ...mockG, sort: { key: "ref", dir: 1 } };
    await screen.rerender(<GiveRedesign />);
    expect(screen.getAllByTestId(/^give-table-row-/).map(row => row.props.testID)).toEqual(["give-table-row-b", "give-table-row-a", "give-table-row-c"]);
    await fireEvent.press(screen.getByTestId("give-sort-plate"));
    expect(mockG.sortBy).toHaveBeenCalledWith("plate");
    mockG = { ...mockG, sort: { key: "plate", dir: -1 } };
    await screen.rerender(<GiveRedesign />);
    expect(screen.getAllByTestId(/^give-table-row-/).map(row => row.props.testID)).toEqual(["give-table-row-a", "give-table-row-b", "give-table-row-c"]);
  });
});

describe("Give cover at every desktop width (review #618)", () => {
  it("opens a car in three columns when wide, two from the narrowest desktop window, stacked below", () => {
    expect(layoutFor(874).cols).toBe(3);
    expect(layoutFor(873).cols).toBe(2);
    expect(layoutFor(620).cols).toBe(2);
    expect(layoutFor(619).cols).toBe(1);
  });

  it("at 1024 wide the province is under the status and the reference appears once", async () => {
    mockWidth = 1024;
    mockG.res = [car("a", { dealership_province: "Gauteng", body_type: "SUV" })];
    await render(<GiveRedesign />);
    expect(screen.getByTestId("vehicle-row-photo")).toBeTruthy();
    expect(screen.queryByText("Province")).toBeNull();
    expect(screen.getAllByText("TA-a")).toHaveLength(1);
    expect(screen.getByText("Gauteng")).toBeTruthy();
    for (const h of ["Trade reference", "Retail", "Your status", "Cover deadline"]) expect(screen.getByText(h)).toBeTruthy();
  });
});

describe("Give cover on the desktop: give, decline, reprice (#508 review)", () => {
  it("give: confirm sends one cover, then the next car opens under its row", async () => {
    await render(<GiveRedesign />);
    await openRow("a");
    await typeAndConfirm("250 000");
    expect(posts()).toEqual([]); // nothing is sent before Confirm
    await fireEvent.press(screen.getByTestId("confirm-cover"));
    expect(posts().map((p) => [p.path, JSON.parse(p.body!)])).toEqual([["/api/submissions/a/covers", { price_zar: 250000 }]]);
    await answer("/api/submissions/a/covers", {}, "POST");
    expect(mockG.reload).toHaveBeenCalled();
    expect(mockG.flash).toHaveBeenCalledWith(expect.stringContaining("Cover given"));
    expect(mockPending.at(-1)?.path).toBe("/api/cover/submissions/b"); // b opens next
  });

  it("an amount pasted with cents is confirmed and sent as that many rands (#1499)", async () => {
    await render(<GiveRedesign />);
    await openRow("a");
    await typeAndConfirm("R 250 000,00");
    await fireEvent.press(screen.getByTestId("confirm-cover"));
    expect(JSON.parse(posts()[0].body!)).toMatchObject({ price_zar: 250000 });
  });

  it("decline (#464): the car is declined for this dealer and the next one opens", async () => {
    await render(<GiveRedesign />);
    await openRow("b");
    await fireEvent.press(screen.getByTestId("cover-decline"));
    expect(posts().map((p) => p.path)).toEqual(["/api/cover/submissions/b/decline"]);
    await answer("/api/cover/submissions/b/decline", {}, "POST");
    expect(mockG.flash).toHaveBeenCalledWith(expect.stringContaining("Declined"));
    expect(mockPending.at(-1)?.path).toBe("/api/cover/submissions/c");
  });

  it("reprice: after the owner declined my cover, another price can be given", async () => {
    mockG.res = [car("a", { my_cover: { price_zar: 240000, status: "declined" } }), car("b")];
    await render(<GiveRedesign />);
    expect(screen.getByText("Declined R 240 000 · give another price")).toBeTruthy();
    await openRow("a", detail("a", { my_cover: { price_zar: 240000, status: "declined" } }));
    expect(screen.getByText(/The dealer declined your cover of R 240 000/)).toBeTruthy();
    expect(screen.getByText("Give another price")).toBeTruthy();
    await typeAndConfirm("245 000");
    await fireEvent.press(screen.getByTestId("confirm-cover"));
    expect(JSON.parse(posts()[0].body!)).toEqual({ price_zar: 245000 });
  });

  it("the live-feed cutoff: a car that no longer takes covers offers no cover form", async () => {
    mockG.res = [car("a", { can_place_cover: false, my_cover: { price_zar: 240000, status: "declined" } })];
    await render(<GiveRedesign />);
    expect(screen.getByText("Declined R 240 000")).toBeTruthy(); // no "give another price" once it's off the feed
    await openRow("a", detail("a", { can_place_cover: false, my_cover: { price_zar: 240000, status: "declined" } }));
    expect(screen.getByTestId("open-off-feed")).toBeTruthy();
    expect(screen.queryByTestId("cover-give")).toBeNull();
    expect(screen.queryByTestId("cover-decline")).toBeNull();
  });

  it("a stale confirmation: the car leaves the feed while it is open, so Confirm is disabled and sends nothing", async () => {
    const view = await render(<GiveRedesign />);
    await openRow("a");
    await typeAndConfirm("250 000");
    mockG = { ...mockG, res: [car("a", { can_place_cover: false }), car("b"), car("c")] }; // a list refresh
    await view.rerender(<GiveRedesign />);
    expect(screen.getByTestId("confirm-cover")).toBeDisabled();
    expect(screen.getByTestId("confirm-off-feed")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("confirm-cover"));
    expect(posts()).toEqual([]);
  });

  it("a change of acting dealership closes the open car and its confirmation; the late answer is ignored", async () => {
    const view = await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("give-table-row-a"));
    mockActing = "D2";
    await view.rerender(<GiveRedesign />);
    expect(screen.queryByTestId("open-car")).toBeNull();
    await answer("/api/cover/submissions/a", detail("a"));
    expect(screen.queryByTestId("open-car")).toBeNull();
    expect(screen.queryByTestId("confirm-cover")).toBeNull();
    expect(posts()).toEqual([]);
  });
});

describe("a write that answers after its row was shut or switched (review #618)", () => {
  async function giveOn(id: string) {
    await openRow(id);
    await typeAndConfirm("250 000");
    await fireEvent.press(screen.getByTestId("confirm-cover"));
    expect(posts().map((p) => p.path)).toEqual([`/api/submissions/${id}/covers`]);
  }
  const movedNothing = () => {
    expect(mockG.flash).not.toHaveBeenCalled();
    expect(mockG.reload).not.toHaveBeenCalled();
  };
  const gets = () => mockPending.filter((p) => p.method === "GET").map((p) => p.path);

  it("the row shut while giving: the late success opens nothing and says nothing", async () => {
    await render(<GiveRedesign />);
    await giveOn("a");
    await fireEvent.press(screen.getByTestId("give-table-row-a")); // shut
    await answer("/api/submissions/a/covers", {}, "POST");
    movedNothing();
    expect(screen.queryByTestId("open-car")).toBeNull();
    expect(gets()).toEqual([]); // b, the car after a, does not open
  });

  it("switched to another row while giving: that row stays open", async () => {
    await render(<GiveRedesign />);
    await giveOn("a");
    await openRow("c");
    await answer("/api/submissions/a/covers", {}, "POST");
    movedNothing();
    expect(screen.getByTestId("give-table-open-c")).toBeTruthy();
    expect(screen.queryByTestId("give-table-open-b")).toBeNull();
    expect(gets()).toEqual([]);
  });

  it("A, then B, then A again: the first opening's late success leaves A's new opening alone", async () => {
    await render(<GiveRedesign />);
    await giveOn("a");
    await openRow("b");
    await openRow("a");
    await answer("/api/submissions/a/covers", {}, "POST");
    movedNothing();
    expect(screen.getByTestId("give-table-open-a")).toBeTruthy();
    expect(gets()).toEqual([]);
    await typeAndConfirm("251 000"); // the new opening still works, and moves on when it answers
    await fireEvent.press(screen.getByTestId("confirm-cover"));
    await answer("/api/submissions/a/covers", {}, "POST");
    expect(mockG.flash).toHaveBeenCalledTimes(1);
    expect(gets()).toEqual(["/api/cover/submissions/b"]);
  });

  it("a decline that answers after the acting dealership changed moves nothing on", async () => {
    const view = await render(<GiveRedesign />);
    await openRow("a");
    await fireEvent.press(screen.getByTestId("cover-decline"));
    mockActing = "D2";
    await view.rerender(<GiveRedesign />);
    await answer("/api/cover/submissions/a/decline", {}, "POST");
    movedNothing();
    expect(screen.queryByTestId("open-car")).toBeNull();
    expect(gets()).toEqual([]);
  });
});
