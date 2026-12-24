/**
 * #1520 review: a live update never swaps the car a dealer is reading or pricing. The whole Give cover screen, phone and
 * desktop, against a small server that pages, reorders and looks one car up by its id (`car`). Pages hold three cars.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";

const PAGE = 3;
let mockWidth = 1440;
/** Everything on screen that watches for changes: the list, and the car being priced. */
const mockWatchers = new Set<(version: string | null) => void>();
/** The Waiting list as the server has it now. */
let mockQueue: string[] = [];
let mockVersion = "aa.01";
let mockSent: { path: string; method: string; body: any }[] = [];
/** Holds the answer to a look-up by id until it is called. */
let mockHold: Promise<void> | null = null;

const mockCar = (id: string) => ({ id, make_name: "VW", model_name: id, reference: `TA-${id}`, can_place_cover: true });
async function mockServer(path: string, init?: { method?: string; body?: string }) {
  const url = new URL("https://app.test" + path);
  const method = init?.method ?? "GET";
  mockSent.push({ path, method, body: init?.body ? JSON.parse(init.body) : undefined });
  const list = (queue: string[]) => {
    const one = url.searchParams.get("car");
    const matches = one ? queue.filter(id => id === one) : queue;
    const start = Number(url.searchParams.get("start") ?? 0);
    const size = Math.min(PAGE, Number(url.searchParams.get("window")));
    return { submissions: matches.slice(start, start + size).map(mockCar), total: matches.length, unfiltered_total: queue.length,
      fresh_total: 0, next_start: start + size < matches.length ? start + size : null, change_version: mockVersion,
      last_visit_at: "2026-12-01T10:00:00+00:00", provinces: [], years: [], makes: [], picks: {}, saved_ids: [] };
  };
  if (url.pathname === "/api/cover/submissions") {
    if (url.searchParams.has("car") && mockHold) await mockHold;
    return list(mockQueue);
  }
  if (url.pathname === "/api/cover/mine" || url.pathname === "/api/cover/declined-submissions") return list([]);
  if (url.pathname === "/api/cover/thumbnails") return { submissions: [] };
  const id = /^\/api\/cover\/submissions\/([^/]+)$/.exec(url.pathname)?.[1];
  if (id) return { submission: { ...mockCar(id), tu_values_trade: 250000, tu_values_retail: 290000 }, my_cover: null, can_place_cover: true };
  return {};
}

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockServer(path, init) }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockWidth >= 960 }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn() }, subscribeToasts: () => () => {} }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/give/useSaved", () => ({ useSaved: () => ({ rows: [], canSave: false, hint: "", isCurrent: () => false }) }));
jest.mock("@/src/redesign/vehicle/useMarket", () => ({ useMarket: () => [] }));
jest.mock("@/src/redesign/give/CarDetailView", () => ({ CarDetailView: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: (fn: (version: string | null) => void) =>
  jest.requireActual<typeof React>("react").useEffect(() => { mockWatchers.add(fn); return () => { mockWatchers.delete(fn); }; }) }));
jest.mock("expo-router", () => ({ useIsFocused: () => true, useFocusEffect: (fn: React.EffectCallback) =>
  jest.requireActual<typeof React>("react").useEffect(fn, [fn]),
  useRouter: () => ({ push: jest.fn() }), Link: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/src/redesign/Page", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  const pass = ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children);
  return { Page: pass, PageControls: pass, Columns: pass, Main: pass, Rail: pass, PageHead: () => null };
});
jest.mock("@/src/redesign/Sheet", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, children, actions, testID }: any) =>
    (open ? React.createElement(View, { testID: testID ?? "sheet" }, typeof children === "string" ? null : children, actions) : null) };
});
jest.mock("@/src/redesign/submit/controls", () => ({ Select: () => null }));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true, default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));

const { GiveRedesign } = require("@/src/redesign/give/GiveRedesign");

const lookups = () => mockSent.filter(r => r.path.includes("&car=")).map(r => new URL("https://app.test" + r.path).searchParams.get("car"));
const covers = () => mockSent.filter(r => r.method === "POST" && r.path.endsWith("/covers"));
/** Another dealer's change: the list as it is from now on. */
async function change(queue: string[], version: string) {
  mockQueue = queue;
  mockVersion = version;
  await act(async () => { [...mockWatchers].forEach(watch => watch(version)); });
}
let release: () => void = () => {};
const hold = () => { mockHold = new Promise(resolve => { release = () => { mockHold = null; resolve(); }; }); };

beforeEach(async () => {
  await AsyncStorage.removeItem("give.viewMode");
  mockQueue = ["a", "b", "c", "d", "e", "f", "g"];
  mockVersion = "aa.01";
  mockSent = [];
  mockHold = null;
});

describe("the phone's feed", () => {
  /** Six of seven cars read, the dealer at the sixth. */
  async function atF() {
    mockWidth = 390;
    await render(<GiveRedesign />);
    await waitFor(() => expect(screen.getByTestId("card-a")).toBeTruthy());
    for (const id of ["b", "c", "d", "e", "f"]) {
      await fireEvent.press(screen.getByTestId("cover-next"));
      await waitFor(() => expect(screen.getByTestId(`card-${id}`)).toBeTruthy());
    }
    expect(lookups()).toEqual([]);
  }

  it("keeps the card when one car came in and another left", async () => {
    await atF();
    hold();
    await change(["new", "a", "b", "c", "d", "e", "f"], "aa.02");
    await waitFor(() => expect(lookups()).toEqual(["f"]));
    expect(screen.getByTestId("card-f")).toBeTruthy();
    await act(async () => release());
    expect(screen.getByTestId("card-f")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("cover-prev"));
    expect(screen.getByTestId("card-e")).toBeTruthy();
    expect(lookups()).toEqual(["f"]);
  });

  it("moves on only when the car really left", async () => {
    await atF();
    hold();
    await change(["new", "a", "b", "c", "d", "e", "g"], "aa.02");
    await waitFor(() => expect(lookups()).toEqual(["f"]));
    expect(screen.getByTestId("card-f")).toBeTruthy(); // not swapped before it is known
    await act(async () => release());
    await waitFor(() => expect(screen.queryByTestId("card-f")).toBeNull());
    expect(screen.getByTestId("card-e")).toBeTruthy();
  });

  it("keeps a typed price with its own car", async () => {
    await atF();
    await fireEvent.press(screen.getByTestId("place-f"));
    await waitFor(() => expect(screen.getByTestId("cover-value")).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId("cover-value"), "231000");
    await change(["new", "a", "b", "c", "d", "e", "f"], "aa.02");
    await waitFor(() => expect(lookups()).toEqual(["f"]));
    expect(screen.getByTestId("cover-value").props.value).toBe("231 000");
    await fireEvent.press(screen.getByTestId("cover-give"));
    await fireEvent.press(await screen.findByTestId("confirm-cover"));
    await waitFor(() => expect(covers()).toHaveLength(1));
    expect(covers()[0].path).toBe("/api/submissions/f/covers");
    expect(covers()[0].body.price_zar).toBe(231000);
  });
});

describe("the desktop's list", () => {
  /** Six of seven cars read, the sixth open under its row with a price typed. */
  async function pricingF() {
    mockWidth = 1440;
    await render(<GiveRedesign />);
    await waitFor(() => expect(screen.getByTestId("give-table-row-a")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("give-more"));
    await waitFor(() => expect(screen.getByTestId("give-table-row-f")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("give-table-row-f"));
    await waitFor(() => expect(screen.getByTestId("cover-value")).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId("cover-value"), "231000");
  }

  it("keeps the open row and its typed price when one car came in and another left", async () => {
    await pricingF();
    hold();
    await change(["new", "a", "b", "c", "d", "e", "f"], "aa.02");
    await waitFor(() => expect(lookups()).toEqual(["f"]));
    expect(screen.getByTestId("cover-value").props.value).toBe("231 000");
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId("give-table-row-new")).toBeTruthy());
    expect(screen.getByTestId("give-table-row-f")).toBeTruthy();
    expect(screen.getByTestId("cover-value").props.value).toBe("231 000");
    await fireEvent.press(screen.getByTestId("cover-give"));
    await fireEvent.press(screen.getByTestId("confirm-cover"));
    await waitFor(() => expect(covers()).toHaveLength(1));
    expect(covers()[0].path).toBe("/api/submissions/f/covers");
    expect(covers()[0].body.price_zar).toBe(231000);
  });

  it("shuts the row when its car really left, and opens no other car with that price", async () => {
    await pricingF();
    await change(["new", "a", "b", "c", "d", "e", "g"], "aa.02");
    await waitFor(() => expect(screen.getByTestId("give-table-row-new")).toBeTruthy());
    expect(lookups()).toEqual(["f"]);
    expect(screen.queryByTestId("give-table-row-f")).toBeNull();
    expect(screen.queryByTestId("cover-value")).toBeNull();
  });
});
