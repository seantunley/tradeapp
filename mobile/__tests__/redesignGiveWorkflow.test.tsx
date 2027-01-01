/**
 * The Give cover lists, rendered: the phone's feed, and the desktop's table and blocks, where a car opens its own page
 * (#1536). Giving, declining and repricing on that page: redesignCoverCar.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";

import { look } from "./giveList";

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
jest.mock("@/src/redesign/submit/controls", () => ({ Select: ({ options, onChange, testID }: any) => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return options.map((o: string) => React.createElement(Text, { key: o, testID: `${testID}-${o}`, onPress: () => onChange(o) }, ""));
} }));
let mockWidth = 1440; // the browser window: the table's columns follow it (review #618)
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true, default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));

const { GiveRedesign } = require("@/src/redesign/give/GiveRedesign");
const { NO_FILTERS } = require("@/src/redesign/give/filters");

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
beforeEach(async () => {
  await AsyncStorage.removeItem("give.viewMode");
  mockPending = [];
  mockActing = null;
  mockPush.mockClear();
  mockWidth = 1440;
  mockG = {
    res: ["a", "b", "c"].map((id) => car(id)), fresh: [], tab: "waiting", counts: { waiting: 3, given: 0, declined: 0 },
    f: NO_FILTERS, set: jest.fn(), setAll: jest.fn(), total: 3, listedCar: () => undefined, leftLists: () => false, setTab: jest.fn(), sort: { key: "left", dir: 1 }, sortBy: jest.fn(),
    provinces: [], on: 0, clear: jest.fn(), countLine: "3 cars waiting for your cover", loading: false, error: null, hasData: true, cut: null,
    saved: { rows: [], canSave: false, hint: "", isCurrent: () => false, meta: () => "", toggle: jest.fn(), remove: jest.fn(), save: jest.fn(), preview: () => null },
    savedCars: { has: () => false, toggle: jest.fn(), forget: jest.fn() }, savedOnly: false, setSavedOnly: jest.fn(), savedN: 0,
    unavailable: [], forgetUnavailable: jest.fn(),
    reload: jest.fn(), flash: jest.fn(), flashText: null, unflash: jest.fn(),
  };
});

it("gives an installed phone every car in one list, with no pager or Skip of its own (#1673)", async () => {
  mockWidth = 390;
  await render(<GiveRedesign />);
  await look();
  for (const id of ["a", "b", "c"]) expect(screen.getByTestId(`card-${id}`)).toBeTruthy();
  for (const id of ["car-pager", "vehicle-actions"]) expect(screen.queryByTestId(id)).toBeNull();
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
  await look();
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

describe("Give cover on the desktop: the table and the blocks (#615)", () => {
  it("shows the compact list, personal status and source for the two reference values", async () => {
    mockG.res = [car("a", { tu_values_trade: 250000, tu_values_retail: 290000, open_cover_count: 3, my_cover: { price_zar: 245000, status: "active" } }), car("b")];
    await render(<GiveRedesign />);
    for (const h of ["Vehicle", "Your status", "Trade value", "Retail value", "Open for covers"]) expect(screen.getByText(h)).toBeTruthy();
    expect(screen.queryByText("Transmission")).toBeNull();
    expect(screen.getByText("R 250 000")).toBeTruthy();
    expect(screen.getByText("R 290 000")).toBeTruthy();
    expect(screen.getByText("Your cover R 245 000")).toBeTruthy();
    expect(screen.getByText("TransUnion")).toBeTruthy();
    expect(screen.getByText("Cover needed")).toBeTruthy();
  });

  it("a mixed list names TransUnion only on the car it valued, in the table and in the blocks (#1538 review)", async () => {
    mockG.res = [car("a", { tu_values_trade: 250000, tu_values_retail: 290000 }), car("b", { value_estimate: { trade: 190000, retail: 220000 } })];
    await render(<GiveRedesign />);
    expect(within(screen.getByTestId("give-table-row-a")).getByTestId("give-source")).toHaveTextContent("TransUnion");
    expect(within(screen.getByTestId("give-table-row-b")).getByTestId("give-source")).toHaveTextContent("Estimate");
    expect(screen.queryByText("TransUnion trade")).toBeNull();
    await fireEvent.press(screen.getByTestId("vehicle-layout-grid"));
    const [valued, estimated] = ["a", "b"].map(id => within(screen.getByTestId(`give-block-${id}`)));
    for (const label of ["TransUnion trade", "TransUnion retail"]) {
      expect(valued.getByText(label)).toBeTruthy();
      expect(estimated.queryByText(label)).toBeNull();
    }
    for (const label of ["Estimated trade", "Estimated retail"]) expect(estimated.getByText(label)).toBeTruthy();
  });

  it("keeps opened cars in Waiting and labels estimate-only prices", async () => {
    mockG.res = [car("a", { viewed_before: true, value_estimate: { trade: 240000 }, open_until: new Date(Date.now() + 56 * 60000).toISOString() })];
    await render(<GiveRedesign />);
    expect(screen.getByText("Viewed before")).toBeTruthy();
    expect(screen.getByText("56m left")).toBeTruthy();
    expect(screen.getByText("Estimate")).toBeTruthy();
    expect(screen.queryByText("TransUnion")).toBeNull();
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

  it("a row and a block open the car's own page (#1536)", async () => {
    await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("give-table-row-b"));
    expect(mockPush).toHaveBeenLastCalledWith("/cover/b");
    expect(mockPending.map(p => p.path)).toEqual([]); // the page reads the car, not the list
    await fireEvent.press(screen.getByTestId("vehicle-layout-grid"));
    await fireEvent.press(screen.getByTestId("give-block-c"));
    expect(mockPush).toHaveBeenLastCalledWith("/cover/c");
  });

  it("a declined price and a car off the feed say so in the list (#460, #454)", async () => {
    const my_cover = { price_zar: 240000, status: "declined" };
    mockG.res = [car("a", { my_cover }), car("b", { my_cover, can_place_cover: false })];
    await render(<GiveRedesign />);
    expect(screen.getByText("Declined R 240 000 · give another price")).toBeTruthy();
    expect(screen.getByText("Declined R 240 000")).toBeTruthy(); // no other price once it is off the feed
  });

  it("Save for later (#688): the Saved filter, and saved cars that are gone, with Remove", async () => {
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
  });

});

describe("Give cover on the desktop: sorting by the column heads, as the prototype (#622)", () => {
  it("shows the active order in the header and keeps mileage in the sort menu", async () => {
    mockG.res = [car("a", { mileage: 90000 }), car("b", { mileage: 20000 }), car("c", { mileage: 50000 })];
    await render(<GiveRedesign />);
    expect(screen.getByTestId("give-table-head-left").props["aria-sort"]).toBe("ascending");
    await fireEvent.press(screen.getByTestId("give-table-sort-left"));
    expect(mockG.sortBy).toHaveBeenCalledWith("left");
    await fireEvent.press(screen.getByTestId("give-sort-km"));
    expect(mockG.sortBy).toHaveBeenCalledWith("km");
    mockG = { ...mockG, sort: { key: "km", dir: -1 } };
    await screen.rerender(<GiveRedesign />);
    expect(screen.getByTestId("give-sort-direction")).toHaveTextContent("Descending");
    const order = screen.getAllByTestId(/^give-table-row-/).map((r) => r.props.testID);
    expect(order).toEqual(["give-table-row-a", "give-table-row-c", "give-table-row-b"]);
  });

  it("sorts TA numbers and plates numerically with missing registrations last", async () => {
    mockG.res = [car("a", { reference: "TA-10", license_number: "CA 10" }), car("b", { reference: "TA-2", license_number: "ca-2" }), car("c", { reference: "TA-20" })];
    await render(<GiveRedesign />);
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
  it("at 1024 wide the province is under the status and the reference appears once", async () => {
    mockWidth = 1024;
    mockG.res = [car("a", { dealership_province: "Gauteng", body_type: "SUV" })];
    await render(<GiveRedesign />);
    expect(screen.getByTestId("vehicle-row-photo")).toBeTruthy();
    expect(screen.queryByText("Province")).toBeNull();
    expect(screen.getAllByText("TA-a")).toHaveLength(1);
    expect(screen.getByText("Gauteng")).toBeTruthy();
    for (const h of ["Trade value", "Retail value", "Your status", "Open for covers"]) expect(screen.getByText(h)).toBeTruthy();
  });
});
