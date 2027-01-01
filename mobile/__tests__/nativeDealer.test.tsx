import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import React from "react";
import { Alert, Image, Linking, Platform } from "react-native";
import { Gallery } from "@/src/redesign/give/OpenCar";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import * as economy from "@/src/features/operations/economy";
import { requestDiscPhoto, takeDiscPhotoRequest, wantsDiscPhoto } from "@/src/redesign/scan/galleryRequest";
import { TabBar } from "@/src/redesign/TabBar";
import More from "@/app/(app)/more";
import GetCover from "@/app/(app)/get-cover";
import { SavedDrafts } from "@/src/redesign/getcover/SavedDrafts";
import { GiveMobile } from "@/src/redesign/give/GiveMobile";
import { loadGive, useGiveCover } from "@/src/redesign/give/useGiveCover";
import { VehicleMobile } from "@/src/redesign/vehicle/VehicleMobile";
import { CoverItem } from "@/src/redesign/vehicle/ReceivedApp";
import { look, ROOM } from "./giveList";

const mockChoose = jest.fn<() => Promise<any>>();
jest.mock("expo-image-picker", () => ({
  MediaTypeOptions: { Images: "Images" },
  launchImageLibraryAsync: () => mockChoose(),
}));

const mockRouter = { push: jest.fn(), replace: jest.fn(), canGoBack: () => true, back: jest.fn() };
const mockFetch = jest.fn<(path: string, init?: any) => Promise<any>>();
const mockReload = jest.fn();
let mockPath = "/get-cover";
let mockDealer = "A";
let mockFocused = true;
let mockRewards = false;
let mockCars: any;
const demo = (id: string) => ({
  id,
  make_name: "Toyota",
  model_name: "Hilux",
  year_registered: 2022,
  reference: "TA-" + id,
  can_place_cover: true,
  tu_values_trade: 220000,
  tu_values_retail: 260000,
  has_trust_report: id === "two",
  mileage: 65000,
});
jest.mock("@/src/api", () => ({ apiFetch: (...args: [string, any]) => mockFetch(...args) }));
jest.mock("expo-router", () => ({
  useFocusEffect: () => {},
  usePathname: () => mockPath,
  useRouter: () => mockRouter,
  useIsFocused: () => mockFocused,
  Link: ({ children }: any) => children,
  Redirect: ({ href }: any) => {
    const { Text } = require("react-native");
    return <Text>{href}</Text>;
  },
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user", role: "dealer", name: "Jamie Daniels", dealership: { name: "Cape Auto" } },
  }),
}));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockDealer }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: mockRewards }) }));
jest.mock("@/src/redesign/trading-desk/access", () => ({ useTradingDeskAccess: () => ({ receiving: true }) }));
jest.mock("@/src/redesign/vehicle/useMarket", () => ({ useMarket: () => [] }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("@/src/redesign/useScopedLoad", () => ({
  useScopedLoad: (fn: Function, options?: { requestKey?: string }) => ({
    // Get cover uses loadDrafts directly. Saved drafts supplies an anonymous loader keyed by its cursor.
    data: fn.name === "loadDrafts" || options?.requestKey === ""
      ? { rows: [{ id: "draft", label: "Hilux", data: { wizard_step: 3 } }], cursor: "", next: null }
      : mockCars,
    reload: mockReload,
  }),
}));
jest.mock("@/src/redesign/submissions/useBoard", () => ({
  useBoard: () => ({
    hasData: true,
    cards: [
      { id: "done", status: "done" },
      {
        id: "one",
        status: "progress",
        title: "Hilux",
        raw: { open_cover_count: 2 },
        topValue: 220000,
        top: "R 220 000",
      },
    ],
  }),
}));
jest.mock("@/src/components/feedback/ToastHost", () => ({ ToastHost: () => null }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/src/redesign/Sheet", () => ({
  Sheet: ({ open, children, actions, onClose, testID }: any) => {
    const { View, Pressable } = require("react-native");
    return open ? (
      <View testID={testID}>
        {children}
        {actions}
        <Pressable testID={testID + "-x"} onPress={onClose} />
      </View>
    ) : null;
  },
}));

beforeEach(() => {
  mockFocused = true;
  mockPath = "/get-cover";
  mockRewards = false;
  mockDealer = "A";
  mockRouter.push.mockClear();
  mockChoose.mockReset();
  mockFetch
    .mockReset()
    .mockImplementation(async (path) =>
      path === "/api/cover/submissions/one"
        ? { submission: demo("one"), cover_revision: 7, can_place_cover: true }
        : {},
    );
  const lists = {
    waiting: [demo("one"), demo("two")],
    given: [{ ...demo("given"), my_cover: { price_zar: 240000 } }],
    declined: [],
  };
  mockCars = {
    lists,
    results: Object.fromEntries(Object.entries(lists).map(([tab, submissions]) => [tab, { submissions }])),
    failed: [],
    windows: {},
    saved: ["two", "given"],
    cut: {},
    started: 0,
  };
});
function Feed() {
  const g = useGiveCover();
  return <GiveMobile g={g} open={jest.fn()} />;
}
const press = (id: string) => fireEvent.press(screen.getByTestId(id));

it("uses the same tabs in the installed apps, PWA and phone browser", async () => {
  const os = Platform.OS;
  try {
    for (const device of ["ios", "android", "web"] as const) {
      Platform.OS = device;
      mockPath = "/get-cover";
      const v = await render(<TabBar />);
      expect(screen.queryByTestId("tab-history")).toBeNull();
      const expectCurrent = (id: string) => {
        const { props } = screen.getByTestId(id);
        if (device === "web") {
          expect(props.accessibilityRole).toBe("link");
          expect(props["aria-current"]).toBe("page");
        } else expect(props.accessibilityState.selected).toBe(true);
      };
      expectCurrent("tab-getCover");
      mockPath = "/history";
      await v.rerender(<TabBar />);
      expectCurrent("tab-more");
      mockPath = "/cover/one";
      await v.rerender(<TabBar />);
      expect(screen.queryByTestId("tab-home")).toBeNull();
      await v.rerender(<GetCover />);
      expect(screen.getByTestId("start-camera")).toBeTruthy();
      await v.rerender(<SavedDrafts />);
      expect(screen.getByTestId("resume-draft")).toBeTruthy();
      await v.rerender(<More />);
      expect(screen.getByTestId("more-history")).toBeTruthy();
      expect(screen.queryByTestId("more-trading-desk")).toBeNull();
      await v.unmount();
    }
  } finally {
    Platform.OS = os;
  }
});

it("chooses a disc on the browser tap and only carries the one-use key through the router", async () => {
  const os = Platform.OS;
  try {
    Platform.OS = "web";
    const photo = { canceled: false, assets: [{ base64: "AAAA" }] };
    mockChoose.mockResolvedValueOnce({ canceled: true }).mockImplementationOnce(async () => {
      bumpAuthGeneration();
      return photo;
    }).mockResolvedValueOnce(photo);
    await render(<GetCover />);
    await press("upload-disc");
    await press("upload-disc");
    expect(mockRouter.push).not.toHaveBeenCalled();
    await press("upload-disc");
    expect(mockChoose).toHaveBeenCalledTimes(3);
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    const route = mockRouter.push.mock.calls[0][0] as { params: { gallery: string } };
    expect(route).toEqual({ pathname: "/scan", params: { gallery: expect.stringMatching(/^\d+$/) } });
    expect(takeDiscPhotoRequest(route.params.gallery)?.photo).toBe(photo);
    expect(wantsDiscPhoto(route.params.gallery)).toBe(false);
  } finally {
    Platform.OS = os;
  }
});

it("discards unclaimed browser photos on a dealership switch or expiry", () => {
  const photo = { canceled: false as const, assets: [{ uri: "data:image/jpeg;base64,AAAA", width: 1, height: 1 }] };
  jest.useFakeTimers();
  try {
    const first = requestDiscPhoto(photo);
    bumpAuthGeneration();
    expect(takeDiscPhotoRequest(first)).toBeNull();
    const second = requestDiscPhoto(photo);
    jest.advanceTimersByTime(30000);
    expect(takeDiscPhotoRequest(second)).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it("shows the web cover detail above the feed and keeps the chosen car when closed", async () => {
  const os = Platform.OS;
  try {
    Platform.OS = "web";
    await render(<Feed />);
    await press("details-one");
    expect(await screen.findByTestId("cover-panel")).toBeTruthy();
    await press("feed-detail-x");
    expect(screen.queryByTestId("cover-car")).toBeNull();
    expect(screen.getByTestId("card-one")).toBeTruthy();
    expect(mockFetch.mock.calls.filter(([, args]) => args?.method === "POST")).toHaveLength(0);
  } finally {
    Platform.OS = os;
  }
});

it("keeps support on the existing route, gates rewards and moves History alongside dealer tools", async () => {
  const v = await render(<More />);
  expect(screen.queryByTestId("more-trading-desk")).toBeNull();
  expect(screen.queryByTestId("more-rewards")).toBeNull();
  expect(screen.getByText("Jamie Daniels")).toBeTruthy();
  expect(screen.getByText("JD")).toBeTruthy();
  for (const r of ["history", "support", "profile", "suppliers", "vin-reports"]) {
    await press("more-" + r);
    expect(mockRouter.push).toHaveBeenLastCalledWith("/" + r);
  }
  mockRewards = true;
  await v.rerender(<More />);
  expect(screen.getByTestId("more-rewards")).toBeTruthy();
});
it("starts each real capture path, resumes the draft and opens only active valuations", async () => {
  const v = await render(<GetCover />);
  await press("start-camera");
  expect(mockRouter.push).toHaveBeenLastCalledWith("/scan");
  await press("upload-disc");
  expect(mockRouter.push).toHaveBeenLastCalledWith({ pathname: "/scan", params: { gallery: expect.any(String) } });
  await press("manual-vehicle");
  expect(mockRouter.push).toHaveBeenLastCalledWith(expect.stringMatching(/^\/submit\?new=\w+$/)); // a clean form (#1499)
  expect(screen.queryByTestId("received-done")).toBeNull();
  await press("received-one");
  expect(mockRouter.push).toHaveBeenLastCalledWith("/vehicle/one");
  await press("saved-drafts-link");
  expect(mockRouter.push).toHaveBeenLastCalledWith("/saved-drafts");
  await v.rerender(<SavedDrafts />);
  await press("resume-draft");
  expect(mockRouter.push).toHaveBeenLastCalledWith({ pathname: "/submit", params: { draft: "draft" } });
});
it("gives each car its own card, with a way to its reports only when it has a Trust Report", async () => {
  const [first, second] = mockCars.lists.waiting;
  Object.assign(first, { make_name: "Audi", model_name: "A3", derivative_name: "S3 STRONIC", open_cover_count: 1 });
  Object.assign(second, { make_name: "Mercedes-Benz", model_name: "C Class C200 AMG LINE A/T" });
  await render(<Feed />);
  await look();
  const [one, two] = ["card-one", "card-two"].map(id => within(screen.getByTestId(id)));
  expect(one.getByText("2022 Audi A3")).toBeTruthy();
  expect(one.getByText("S3 STRONIC")).toBeTruthy();
  expect(one.getByText("R 220 000")).toBeTruthy();
  expect(one.getByText("1 cover")).toBeTruthy();
  expect(one.queryByTestId("feed-report")).toBeNull();
  expect(two.getByText(/C200 AMG LINE/)).toBeTruthy();
  expect(two.queryByText(/^\d+ covers?$/)).toBeNull(); // the server didn't say how many
  await fireEvent.press(two.getByTestId("feed-report"));
  expect(mockFetch.mock.calls.some(([path]) => path === "/api/cover/submissions/two")).toBe(true);
});
it("says on the card what became of a price and asks for another, and counts the whole list beside the search", async () => {
  const cars = [demo("one"),
    { ...demo("two"), my_cover: { status: "declined", price_zar: 215000 } },
    { ...demo("three"), my_cover: { status: "cancelled", price_zar: 210000 } }];
  mockCars.windows.waiting = {
    submissions: cars, total: 52, unfiltered_total: 52, next_start: 3, years: [], makes: [], provinces: [],
  };
  mockCars.lastVisit = null;
  await render(<Feed />);
  await look();
  expect(screen.getByTestId("give-count")).toHaveTextContent("52 cars");
  expect(screen.getByTestId("give-more")).toBeTruthy();
  expect(screen.queryByText(/Showing 3 of 52/)).toBeNull();
  expect(screen.getByTestId("place-one")).toHaveTextContent("Place cover");
  for (const [id, status] of [["two", "Declined R 215 000 · give another price"], ["three", "Cancelled · vehicle changed"]]) {
    expect(within(screen.getByTestId("card-" + id)).getByText(status)).toBeTruthy();
    expect(screen.getByTestId("place-" + id)).toHaveTextContent("Give another price");
  }
});
it("offers Refresh above the cars in every list while automatic refresh is off", async () => {
  const manual = jest.spyOn(economy, "manualMonitoring").mockReturnValue(true);
  try {
    const view = await render(<Feed />);
    expect(screen.queryByText(/Automatic refresh is off/)).toBeNull();
    mockReload.mockClear();
    await press("give-refresh");
    expect(mockReload).toHaveBeenCalledTimes(1);
    await press("give-tab-given");
    expect(screen.getByTestId("give-refresh")).toBeTruthy();
    manual.mockReturnValue(false);
    await view.rerender(<Feed />);
    await press("give-tab-waiting");
    expect(screen.queryByTestId("give-refresh")).toBeNull();
  } finally {
    manual.mockRestore();
  }
});
it("keeps Skip apart from Previous and Next on a car's page, is bounded, and writes nothing while browsing", async () => {
  mockFetch.mockImplementation(async path => {
    const id = /^\/api\/cover\/submissions\/(one|two)$/.exec(path)?.[1];
    return id ? { submission: demo(id), can_place_cover: true } : {};
  });
  const disabled = (id: string) => screen.getByTestId(id).props.accessibilityState.disabled;
  await render(<Feed />);
  await look();
  expect(screen.queryByText("Skip car")).toBeNull();
  for (const id of ["car-pager", "vehicle-actions"]) expect(screen.queryByTestId(id)).toBeNull(); // the list is scrolled
  expect(mockFetch.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
  await press("details-one");
  const car = () => within(screen.getByTestId("cover-car"));
  expect(car().getByText("Car 1 of 2")).toBeTruthy();
  expect(disabled("cover-prev")).toBe(true);
  expect(within(screen.getByTestId("car-pager")).queryByText("Skip car")).toBeNull();
  await press("vehicle-actions");
  await press("skip-car");
  expect(car().getByText("TA-two")).toBeTruthy();
  expect(disabled("cover-next")).toBe(true);
  await press("vehicle-actions");
  await press("skip-car"); // the last one goes round to the first
  expect(car().getByText("TA-one")).toBeTruthy();
  expect(mockFetch.mock.calls.filter(([path, init]) => init?.method && !path.startsWith("/api/cover/views/"))).toHaveLength(0);
});
it("puts a new listing in its place without replacing the car being read, and drops one that left", async () => {
  const v = await render(<Feed />);
  const shown = () => screen.getAllByTestId(/^card-/).map(card => card.props.testID);
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: [demo("new"), demo("one")] } };
  await v.rerender(<Feed />);
  await look();
  expect(shown()).toEqual(["card-new", "card-one"]);
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: [demo("new")] } };
  await v.rerender(<Feed />);
  expect(shown()).toEqual(["card-new"]);
});
it("keeps the open car's pager after that car leaves the list", async () => {
  const waiting = ["a", "b", "c", "one", "two"].map(demo);
  mockCars.lists.waiting = waiting;
  const view = await render(<Feed />);
  await look();
  await press("details-one");
  await screen.findByTestId("cover-car");
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: waiting.filter(c => c.id !== "one") } };
  await view.rerender(<Feed />);
  const car = within(screen.getByTestId("cover-car"));
  expect(car.getByText("TA-one")).toBeTruthy();
  expect(car.getByText("Car 4 of 5")).toBeTruthy();
  expect(car.getByTestId("vehicle-actions")).toBeTruthy();
  expect(car.getByTestId("cover-prev").props.accessibilityState.disabled).toBe(false);
  expect(car.getByTestId("cover-next").props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(car.getByTestId("bar-back")); // the bottom bar's Back (#1399)
  expect(screen.getByTestId("card-two")).toBeTruthy();
  expect(screen.queryByTestId("card-one")).toBeNull();
});
it.each([
  ["details-one", "cover-car"],
  ["open-filters", "give-filters"],
])("dismisses %s on blur and keeps the dealer's place in the list", async (button, overlay) => {
  mockCars.lists.waiting = [demo("two"), demo("one")];
  const view = await render(<Feed />);
  await look();
  const list = screen.getByTestId("give-list"), card = screen.getByTestId("card-one");
  await press(button);
  await screen.findByTestId(overlay);
  for (const focused of [false, true]) {
    mockFocused = focused;
    await view.rerender(<Feed />);
    expect(screen.queryByTestId(overlay)).toBeNull();
  }
  expect(screen.getByTestId("give-list")).toBe(list); // the same list, where it was
  expect(screen.getByTestId("card-one")).toBe(card);
});
it.each(["012", "021", "102", "120", "201", "210"])("protects the front of Waiting across busy lists in order %s", async order => {
  bumpAuthGeneration();
  const signal = new AbortController().signal;
  const counts = [150, 300, 600];
  const image = "data:image/jpeg;base64," + "A".repeat(32768);
  const key = (tab: number, row: number) => (1000 * tab + row).toString(16).padStart(32, "0");
  const refresh = async () => {
    const finish: (() => void)[] = [];
    const hits = [0, 0, 0];
    let headerBytes = 0;
    counts.forEach((count, tab) => mockFetch.mockImplementationOnce((_, init) => new Promise(resolve => {
      const accept: string = init.headers.Accept;
      headerBytes += accept.length;
      const offered = new Set(accept.split(".").slice(1));
      finish.push(() => resolve({ submissions: Array.from({ length: count }, (_, i) => {
        const id = tab + "-" + i;
        if (i >= 96) return { id, thumbnail: image };
        const token = key(tab, i);
        const match = offered.has(token);
        if (match) hits[tab]++;
        return { id, thumbnail_key: token, thumbnail: match ? null : image };
      }) }));
    })));
    const result = loadGive(signal, false);
    for (const tab of order) finish[Number(tab)]();
    const { lists } = await result;
    expect(lists.waiting[0].thumbnail).toBe(image);
    return { hits, headerBytes };
  };
  await refresh();
  const repeat = await refresh();
  expect(repeat).toEqual({ hits: [64, 16, 16], headerBytes: 3249 });
  expect(mockFetch.mock.calls[3][1].headers.Accept.split(".").slice(1))
    .toEqual(Array.from({ length: 64 }, (_, i) => key(0, i)));
});

it("restores confirmed thumbnails across all three fresh Give lists", async () => {
  bumpAuthGeneration();
  const signal = new AbortController().signal;
  const ids = ["two", "given", "declined"];
  const keys = ids.map((_, index) => String(index + 1).repeat(32));
  const images = ["AAAA", "BBBB", "CCCC"].map(value => "data:image/jpeg;base64," + value);
  const mode = "application/json; thumbs=v1";
  const load = async (first: boolean) => {
    ids.forEach((id, i) => mockFetch.mockResolvedValueOnce({
      submissions: [...(i === 0 ? [demo("one")] : []), {
        ...demo(id), thumbnail: first ? images[i] : null, thumbnail_key: keys[i], mileage: first ? 100 : 200,
      }],
      change_version: first ? "old" : "new",
    }));
    const result = await loadGive(signal, first);
    expect(mockFetch.mock.calls.slice(-3).map(([path]) => path)).toEqual([
      "/api/cover/submissions?worklist=1&personal=1" + (first ? "&visit=1" : "") + "&window=40",
      "/api/cover/mine?window=40&sort_key=created&sort_dir=-1",
      "/api/cover/declined-submissions?window=40&sort_key=created&sort_dir=-1",
    ]);
    mockFetch.mock.calls.slice(-3).forEach(([, init], i) => {
      expect(init.headers.Accept).toBe(first ? mode : mode + "." + keys[i]);
    });
    return result;
  };
  await load(true);
  mockCars = await load(false);
  expect(mockCars.version).toBe("new");
  ["waiting", "given", "declined"].forEach((tab, i) => {
    expect(mockCars.lists[tab].at(-1)).toEqual({ ...demo(ids[i]), thumbnail: images[i], mileage: 200 });
  });
  expect(mockFetch).toHaveBeenCalledTimes(6);
  await render(<Feed />);
  await look();
  expect(within(screen.getByTestId("card-two")).getByTestId("feed-photo").props.source.uri).toBe(images[0]);
  await act(async () => { bumpAuthGeneration(); });
  await load(true);
});

it("prepares the next car from the photo the list already has, never from a link", async () => {
  const thumbnail = "data:image/jpeg;base64,AAAA";
  const hidden = { includeHiddenElements: true };
  mockCars.lists.waiting = [demo("one"), { ...demo("two"), thumbnail }];
  const view = await render(<Feed />);
  await press("details-one");
  await screen.findByTestId("next-car-preview", hidden);
  expect(screen.getByTestId("opening-thumbnail", hidden).props.source.uri).toBe(thumbnail);
  expect(screen.queryByTestId("opening-thumbnail")).toBeNull();
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: [demo("one"), { ...demo("two"), thumbnail: "https://example.test/content.jpg" }] } };
  await view.rerender(<Feed />);
  expect(screen.getByTestId("next-car-preview", hidden)).toBeTruthy();
  expect(screen.queryByTestId("opening-thumbnail", hidden)).toBeNull();
  expect(mockFetch.mock.calls.map(([path]) => path))
    .toEqual(["/api/cover/saved-searches", "/api/cover/submissions/one", "/api/cover/views/one"]);
});

function waitingThumbnails(count: number) {
  const reads: string[] = [];
  const waiting = Array.from({ length: count }, (_, i) => ({ ...demo("v" + i), thumbnail_pending: true }));
  mockCars.lists.waiting = waiting;
  mockFetch.mockImplementation(async path => {
    if (!path.startsWith("/api/cover/thumbnails?")) return {};
    const ids = new URLSearchParams(path.split("?")[1]).getAll("ids");
    reads.push(...ids);
    return { submissions: ids.map(id => ({ id, thumbnail: "data:image/jpeg;base64," + id })) };
  });
  return { waiting, reads };
}

it("reads each photo once, near the screen, however far the dealer scrolls down and back", async () => {
  const { waiting, reads } = waitingThumbnails(30);
  mockCars.windows.waiting = { submissions: waiting, total: 20000, unfiltered_total: 20000, next_start: 40 };
  mockCars.lastVisit = null;
  await render(<Feed />);
  await look(0, 800);
  const near = reads.length;
  expect(near).toBeGreaterThanOrEqual(2); // both cars on screen
  expect(near).toBeLessThanOrEqual(7);
  expect(reads).toEqual(waiting.slice(0, near).map(c => c.id));
  for (let at = 2; at <= 20; at += 2) await look(at * ROOM, 800);
  const down = reads.length;
  expect(down).toBeLessThanOrEqual(20 + near);
  for (let at = 18; at >= 0; at -= 2) await look(at * ROOM, 800);
  expect(within(screen.getByTestId("card-v0")).getByTestId("feed-photo").props.source.uri).toContain("v0");
  expect(reads).toHaveLength(down);
  expect(new Set(reads).size).toBe(down);
  expect(mockFetch.mock.calls.some(([path]) => path.includes("start=40"))).toBe(false);
});

it("reads fewer photos ahead on data saver and still shows the earlier ones on the way back", async () => {
  const os = Platform.OS;
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const first = async (saveData: boolean) => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { connection: { saveData } } });
    const { reads } = waitingThumbnails(12);
    const page = await render(<Feed />);
    await look(0, 800);
    return { page, reads, n: reads.length };
  };
  try {
    Platform.OS = "web";
    const usual = await first(false);
    await usual.page.unmount();
    const { reads, n } = await first(true);
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThan(usual.n);
    await look(5 * ROOM, 800);
    const down = reads.length;
    await look(0, 800);
    expect(within(screen.getByTestId("card-v0")).getByTestId("feed-photo").props.source.uri).toContain("v0");
    expect(reads).toHaveLength(down);
  } finally {
    Platform.OS = os;
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

it("does not carry a remembered photo into a changed row, dealer or session", async () => {
  const { waiting } = waitingThumbnails(5);
  const page = await render(<Feed />);
  const current = () => screen.getByTestId("feed-photo").props.source.uri;
  expect(current()).toContain("v0");
  const replace = (value: string) => mockFetch.mockImplementation(async () => ({
    submissions: [{ id: "v0", thumbnail: "data:image/png;base64," + value }],
  }));
  replace("updated");
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: waiting.map(c => ({ ...c })) } };
  await page.rerender(<Feed />);
  expect(current()).toContain("updated");
  replace("other");
  mockDealer = "B";
  await page.rerender(<Feed />);
  expect(current()).toContain("other");
  replace("signedin");
  await act(async () => { bumpAuthGeneration(); });
  expect(current()).toContain("signedin");
});

it("defers preparation and cancels it if Next is tapped before idle", async () => {
  const request = globalThis.requestIdleCallback;
  const cancel = globalThis.cancelIdleCallback;
  const cancelled = jest.fn();
  try {
    globalThis.requestIdleCallback = () => 123;
    globalThis.cancelIdleCallback = cancelled;
    await render(<Feed />);
    await press("details-one");
    const detail = within(await screen.findByTestId("cover-car"));
    expect(screen.queryByTestId("next-car-preview", { includeHiddenElements: true })).toBeNull();
    mockFetch.mockImplementation(() => new Promise(() => {}));
    await fireEvent.press(detail.getByTestId("cover-next"));
    expect(cancelled).toHaveBeenCalledWith(123);
    expect(screen.getByTestId("cover-car-loading")).toBeTruthy();
    expect(screen.queryByTestId("opening-thumbnail")).toBeNull();
  } finally {
    globalThis.requestIdleCallback = request;
    globalThis.cancelIdleCallback = cancel;
  }
});

it("keeps just one inactive car from the frozen order and evicts removed listings", async () => {
  const thumb = "data:image/jpeg;base64,AAAA";
  const two = { ...demo("two"), thumbnail: thumb, colour: "Lime", overall_condition: "Excellent", vin: "private-vin" };
  const three = { ...demo("three"), thumbnail: "data:image/jpeg;base64,BBBB" };
  mockCars.lists.waiting = [demo("one"), two, three];
  const view = await render(<Feed />);
  await press("details-one");
  await screen.findByTestId("cover-car");
  const hidden = { includeHiddenElements: true };
  const preview = () => within(screen.getByTestId("next-car-preview", hidden));
  await screen.findByTestId("next-car-preview", hidden);
  expect(screen.queryByTestId("next-car-preview")).toBeNull();
  const photo = () => preview().getByTestId("opening-thumbnail", hidden).props.source.uri;
  expect(photo()).toBe(thumb);
  expect(preview().queryByText(/./, hidden)).toBeNull(); // a photo and no words
  expect(preview().queryByTestId("cover-panel", hidden)).toBeNull();
  expect(preview().queryAllByRole("button", hidden)).toHaveLength(0);
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: [demo("one"), three, two] } };
  await view.rerender(<Feed />);
  expect(photo()).toBe(thumb);
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: [demo("one"), three] } };
  await view.rerender(<Feed />);
  expect(screen.queryByTestId("next-car-preview", hidden)).toBeNull();
  expect(mockFetch.mock.calls.some(([path]) => /two|three/.test(path))).toBe(false);
});

it.each(["revisioned", "legacy", "existing"])("opens %s Details without a photo-first intermediate page", async mode => {
  const thumbnail = "data:image/jpeg;base64,AAAA";
  const card = { ...demo("one"), thumbnail, overall_condition: "Excellent",
    ...(mode === "legacy" ? {} : { opening_revision: 7, unseen: false }),
    ...(mode === "existing" ? { my_cover: { price_zar: 250000, status: "active" } } : {}) };
  mockCars.lists.waiting = [card];
  let finish!: () => void;
  mockFetch.mockImplementation(async path => path === "/api/cover/submissions/one"
    ? new Promise(resolve => { finish = () => resolve({
        submission: { ...card, unseen: true, photos: { front_quarter: "https://example.test/first.jpg" } },
        my_cover: card.my_cover, can_place_cover: true, cover_revision: 7,
      }); })
    : {});
  const paths = () => mockFetch.mock.calls.map(([path]) => path).filter(path => path.endsWith("/one"));
  await render(<Feed />);
  const photo = screen.getByTestId("feed-photo");
  expect(paths()).toEqual([]);
  await press("details-one");
  const pending = within(screen.getByTestId("cover-car-loading"));
  expect(screen.getByTestId("feed-photo")).toBe(photo);
  expect(screen.getByText("Opening…")).toBeTruthy();
  expect(pending.queryByText("Opening details…")).toBeNull();
  expect(pending.queryByText(/TA-one|Hilux|Excellent|Condition|220 000|260 000/)).toBeNull();
  for (const testID of ["opening-thumbnail", "gallery-opening-thumbnail", "cover-card-draft", "cover-car",
    "cover-panel", "open-trust-report", "cover-value"]) expect(screen.queryByTestId(testID)).toBeNull();
  expect(paths()).toEqual(["/api/cover/submissions/one"]);
  await act(async () => { finish(); });
  expect(screen.queryByTestId("cover-car-loading")).toBeNull();
  const detail = within(screen.getByTestId("cover-car"));
  expect(detail.getByTestId("car-recon")).toHaveTextContent(/Condition & recon\s*Subject to View/);
  expect(detail.getByLabelText("Condition: Subject to View")).toBeTruthy();
  expect(detail.queryByText(/Excellent/)).toBeNull();
  expect(detail.getByTestId("gallery-opening-thumbnail").props.source.uri).toBe(thumbnail);
  expect(detail.getByTestId("cover-panel")).toBeTruthy();
  expect(detail.getByTestId("open-trust-report")).toBeTruthy();
  expect(paths()).toEqual(["/api/cover/submissions/one", "/api/cover/views/one"]);
});

it.each(["same", "revision", "price", "closed", "refused", "condition"])("drafts locally during verification and handles %s", async outcome => {
  const card = { ...demo("one"), opening_revision: 7, unseen: true, overall_condition: "Excellent" };
  mockCars.lists.waiting = [card];
  let finish!: () => void;
  mockFetch.mockImplementation(async path => path === "/api/cover/submissions/one"
    ? new Promise((resolve, reject) => {
      finish = () => outcome === "refused" ? reject({ status: 403, message: "Unavailable" }) : resolve({
        submission: { ...card, unseen: outcome !== "condition", tu_values_trade: outcome === "price" ? 200000 : 220000 },
        cover_revision: outcome === "revision" ? 8 : 7, can_place_cover: outcome !== "closed",
      });
    }) : {});
  await render(<Feed />);
  await press("place-one");
  const opening = within(screen.getByTestId("cover-card-draft"));
  expect(opening.getByLabelText("Condition: Subject to View")).toBeTruthy();
  expect(opening.queryByText(/Excellent/)).toBeNull();
  const field = opening.getByTestId("cover-value");
  await fireEvent.changeText(field, "235000");
  expect(opening.getByTestId("cover-give").props.accessibilityState.disabled).toBe(true);
  expect(screen.queryByTestId("open-trust-report")).toBeNull();
  expect(screen.queryByTestId("cover-decline")).toBeNull();
  expect(screen.queryByTestId("confirm-cover")).toBeNull();
  expect(mockFetch.mock.calls.filter(([path]) => path.endsWith("/one")).map(([path]) => path))
    .toEqual(["/api/cover/submissions/one"]);
  await act(async () => { finish(); });
  expect(screen.queryByTestId("cover-card-draft")).toBeNull();
  expect(mockFetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  if (outcome === "refused") {
    expect(screen.getByTestId("cover-car-error")).toBeTruthy();
    expect(screen.queryByTestId("cover-value")).toBeNull();
    expect(mockFetch.mock.calls.some(([path]) => path.includes("/views/"))).toBe(false);
  } else if (outcome === "closed") {
    expect(screen.getByTestId("open-off-feed")).toBeTruthy();
    expect(screen.queryByTestId("cover-value")).toBeNull();
  } else {
    expect(screen.getByTestId("cover-value")).toBe(field);
    expect(field.props.value.replace(/\D/g, "")).toBe(outcome === "same" ? "235000" : "");
    expect(screen.getByTestId("cover-give").props.accessibilityState.disabled).toBe(outcome !== "same");
    expect(mockFetch.mock.calls.filter(([path]) => path.includes("/views/"))).toHaveLength(1);
  }
});

it("aborts a dismissed opening and ignores its late answer on a fresh tap", async () => {
  const pending: { signal: AbortSignal; finish: (result: unknown) => void }[] = [];
  mockFetch.mockImplementation(async (path, init) => path === "/api/cover/submissions/one"
    ? new Promise(resolve => { pending.push({ signal: init.signal, finish: resolve }); }) : {});
  await render(<Feed />);
  await press("details-one");
  await fireEvent.press(await screen.findByLabelText("Cancel opening details"));
  expect(pending[0].signal.aborted).toBe(true);
  await press("details-one");
  expect(pending).toHaveLength(2);
  await act(async () => { pending[0].finish({ submission: demo("one") }); });
  expect(screen.queryByTestId("cover-car")).toBeNull();
  expect(mockFetch.mock.calls.some(([path]) => path.includes("/views/"))).toBe(false);
  await act(async () => { pending[1].finish({ submission: { ...demo("one"), reference: "Fresh" } }); });
  expect(within(screen.getByTestId("cover-car")).getByText("Fresh")).toBeTruthy();
});

it("refuses a mismatched response and retries with a new read", async () => {
  await render(<Feed />);
  mockFetch.mockResolvedValueOnce({ submission: demo("two"), can_place_cover: true });
  await press("details-one");
  expect(screen.getByTestId("cover-car-error")).toBeTruthy();
  expect(screen.queryByTestId("cover-panel")).toBeNull();
  expect(mockFetch.mock.calls.some(([path]) => path.includes("/views/"))).toBe(false);
  await fireEvent.press(screen.getByText("Retry"));
  expect(within(screen.getByTestId("cover-car")).getByText("TA-one")).toBeTruthy();
  expect(mockFetch.mock.calls.filter(([path]) => path.endsWith("/one")).map(([path]) => path))
    .toEqual(["/api/cover/submissions/one", "/api/cover/submissions/one", "/api/cover/views/one"]);
});

it("opens each detail afresh on phone web and never records a prepared car as viewed", async () => {
  const os = Platform.OS;
  try {
    Platform.OS = "web";
    mockFetch.mockImplementation(async path => {
      const match = /^\/api\/cover\/submissions\/(one|two)$/.exec(path);
      return match ? { submission: demo(match[1]), can_place_cover: true } : {};
    });
    const paths = () => mockFetch.mock.calls.map(([path]) => path).filter(path => /\/(one|two)$/.test(path));
    await render(<Feed />);
    await press("details-one");
    const detail = () => within(screen.getByTestId("cover-car"));
    const opened = (id: string) => ["/api/cover/submissions/" + id, "/api/cover/views/" + id];
    expect(paths()).toEqual(opened("one"));
    await fireEvent.press(detail().getByTestId("cover-next"));
    expect(detail().getByText("TA-two")).toBeTruthy();
    expect(paths()).toEqual([...opened("one"), ...opened("two")]);
    await fireEvent.press(detail().getByTestId("cover-prev"));
    expect(detail().getByText("TA-one")).toBeTruthy();
    expect(paths()).toEqual([...opened("one"), ...opened("two"), ...opened("one")]);
    await act(async () => { bumpAuthGeneration(); });
    expect(screen.queryByTestId("cover-car")).toBeNull();
    expect(screen.queryByTestId("next-car-preview", { includeHiddenElements: true })).toBeNull();
  } finally {
    Platform.OS = os;
  }
});

it.each(["inline", "lazy"])("Next keeps the %s preview off screen during verification and drops it on denial", async mode => {
  const thumbnail = "data:image/jpeg;base64,AAAA";
  const second = { ...demo("two"), model_name: "Corolla", ...(mode === "inline" ? { thumbnail } : { thumbnail_pending: true }) };
  mockCars.lists.waiting = [demo("one"), second];
  let fail!: () => void;
  mockFetch.mockImplementation(async path => {
    if (path === "/api/cover/thumbnails?ids=two") return { submissions: [{ id: "two", thumbnail }] };
    if (path === "/api/cover/submissions/one") return { submission: demo("one"), can_place_cover: true };
    if (path === "/api/cover/submissions/two") return new Promise((_, reject) => {
      fail = () => reject({ status: 403, message: "No longer available" });
    });
    return {};
  });
  await render(<Feed />);
  await look();
  await press("details-one");
  const first = within(await screen.findByTestId("cover-car"));
  expect(mockFetch.mock.calls.some(([path]) => path.endsWith("/two"))).toBe(false);
  const warmed = await screen.findByTestId("opening-thumbnail", { includeHiddenElements: true });
  await fireEvent(warmed, "load");
  await fireEvent.press(first.getByTestId("cover-next"));
  const pending = within(screen.getByTestId("cover-car-loading"));
  expect(pending.queryByText(/TA-two|Corolla/)).toBeNull();
  expect(screen.queryByTestId("opening-thumbnail")).toBeNull();
  expect(screen.queryByTestId("gallery-opening-thumbnail")).toBeNull();
  expect(mockFetch.mock.calls.filter(([path]) => path.startsWith("/api/cover/thumbnails?"))).toHaveLength(mode === "inline" ? 0 : 1);
  expect(screen.queryByText("Loading the car…")).toBeNull();
  expect(screen.queryByTestId("cover-car")).toBeNull();
  expect(screen.queryByTestId("open-reports")).toBeNull();
  expect(mockFetch.mock.calls.filter(([path]) => path.endsWith("/two")).map(([path]) => path))
    .toEqual(["/api/cover/submissions/two"]);
  await act(async () => { fail(); });
  expect(screen.getByTestId("cover-car-error")).toBeTruthy();
  expect(screen.queryByTestId("opening-thumbnail")).toBeNull();
});

it("keeps the vehicle hidden when the listing leaves and closes on a dealership change", async () => {
  mockFetch.mockImplementation(() => new Promise(() => {}));
  const view = await render(<Feed />);
  await press("details-one");
  expect(within(screen.getByTestId("cover-car-loading")).queryByText(/TA-/)).toBeNull();
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: [demo("two")] } };
  await view.rerender(<Feed />);
  expect(within(screen.getByTestId("cover-car-loading")).queryByText(/TA-/)).toBeNull();
  mockDealer = "B";
  await view.rerender(<Feed />);
  expect(screen.queryByTestId("cover-car-loading")).toBeNull();
});

it.each([false, true])("phone photo two starts with photo one unless data saver is on (%s)", async saveData => {
  const os = Platform.OS;
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const size = jest.spyOn(Image, "getSize").mockImplementation(() => undefined as never);
  try {
    Platform.OS = "web";
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { connection: { saveData } } });
    const photos = ["one", "two", "three"].map(n => "https://example.test/" + n + ".jpg");
    const layers = () => screen.container.queryAll((n: any) => !!n.props.source?.uri);
    const uris = () => layers().map((n: any) => n.props.source.uri);
    await render(<Gallery warmNext title="Car" thumbs={false} height={190}
      photos={photos.map((uri, i) => ({ uri, label: "View " + i }))}
      preview={{ open: false, setOpen: () => {}, arrowsOnPhoto: true }} />);
    expect(uris()).toEqual(photos.slice(0, saveData ? 1 : 2));
    await fireEvent(layers()[0], "load");
    expect(size).not.toHaveBeenCalled();
    expect(uris()).toEqual(photos.slice(0, saveData ? 1 : 2));
    if (!saveData) {
      await fireEvent(layers()[1], "load");
      expect(uris()).toEqual(photos.slice(0, 2));
      await fireEvent.press(screen.getByLabelText("Next photo"));
      expect(screen.queryByText(/Loading View/)).toBeNull();
      expect(screen.getByText("2 / 3")).toBeTruthy();
      expect(uris()).toEqual(photos);
      await fireEvent.press(screen.getByLabelText("Next photo"));
      expect(screen.getByText("2 / 3")).toBeTruthy();
      expect(screen.queryByText(/Loading View/)).toBeNull();
      await fireEvent.press(screen.getByLabelText("Previous photo"));
      expect(screen.getByText("2 / 3")).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("Next photo"));
      expect(screen.getByText("2 / 3").props.accessibilityState.busy).toBe(true);
      await fireEvent(layers()[2], "load");
      expect(screen.getByText("3 / 3")).toBeTruthy();
      expect(screen.queryByText(/Loading View/)).toBeNull();
    }
  } finally {
    size.mockRestore();
    Platform.OS = os;
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

it.each([false, true])("shows a delayed cue without changing the displayed photo number (enlarged %s)", async enlarged => {
  jest.useFakeTimers();
  try {
    const photos = ["Front", "Rear", "Side"].map(label => ({ label, uri: "https://example.test/" + label }));
    const page = await render(<Gallery warmNext title="Car" thumbs={false} height={190} photos={photos}
      preview={{ open: enlarged, setOpen: () => {}, arrowsOnPhoto: true }} />);
    const ui = enlarged ? within(screen.getByTestId("give-photos-sheet")) : screen;
    const image = (i: number) => screen.container.queryAll((n: any) => n.props.source?.uri === photos[i].uri)[0];
    const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    const next = () => fireEvent.press(ui.getByLabelText("Next photo"));
    await fireEvent(image(0), "load");
    await next();
    await advance(699);
    expect(ui.queryByTestId("photo-pending")).toBeNull();
    await advance(1);
    expect(ui.getByTestId("photo-pending")).toBeTruthy();
    expect(ui.getByText(enlarged ? "1 of 3 · Front" : "1 / 3")).toBeTruthy();
    await next();
    expect(ui.queryByTestId("photo-pending")).toBeNull();
    await advance(700);
    expect(ui.getByTestId("photo-pending")).toBeTruthy();
    await fireEvent(image(2), "load");
    expect(ui.queryByTestId("photo-pending")).toBeNull();
    expect(ui.getByText(enlarged ? "3 of 3 · Side" : "3 / 3")).toBeTruthy();
    await fireEvent.press(ui.getByLabelText("Previous photo"));
    await advance(700);
    expect(ui.getByTestId("photo-pending")).toBeTruthy();
    await fireEvent(image(1), "error");
    expect(ui.queryByTestId("photo-pending")).toBeNull();
    expect(ui.getByTestId("photo-retry")).toBeTruthy();
    await page.unmount();
  } finally { jest.useRealTimers(); }
});

it("removes the thumbnail even if the first photo loads after Next", async () => {
  const first = "https://example.test/first.jpg", second = "https://example.test/second.jpg";
  const images = (uri: string) => screen.container.queryAll((n: any) => n.props.source?.uri === uri);
  await render(<Gallery title="Car" thumbnail="thumbnail" thumbs={false}
    photos={[{ uri: first, label: "Front" }, { uri: second, label: "Rear" }]} />);
  expect(images("thumbnail")).toHaveLength(1);
  expect(images("thumbnail")[0].props.accessibilityLabel).toBe("Car, Front");
  await fireEvent.press(screen.getByLabelText("Next photo"));
  expect(images("thumbnail")).toHaveLength(1);
  await fireEvent(images(first)[0], "load");
  expect(images("thumbnail")).toHaveLength(1);
  await fireEvent(images(second)[0], "load");
  expect(images("thumbnail")).toHaveLength(0);
  await fireEvent.press(screen.getByLabelText("Previous photo"));
  expect(images("thumbnail")).toHaveLength(0);
  expect(screen.getByLabelText("Car, Front")).toBeTruthy();
});

it("offers Cancel on a slow opening and Back after a failed read", async () => {
  let fail!: () => void;
  mockFetch.mockImplementation(async path => path === "/api/cover/submissions/one"
    ? new Promise((_, reject) => { fail = () => reject(new Error("Unavailable")); })
    : {});
  await render(<Feed />);
  await press("details-one");
  expect(screen.getByTestId("cover-car-loading")).toBeTruthy();
  expect(await screen.findByLabelText("Cancel opening details")).toBeTruthy();
  fail();
  await screen.findByTestId("cover-car-error");
  await fireEvent.press(screen.getByLabelText("Back"));
  expect(screen.getByTestId("card-one")).toBeTruthy();
  expect(screen.queryByTestId("cover-car-error")).toBeNull();
});
it.each([
  ["declined", "Declined"],
  ["expired", "Expired"],
  ["cancelled", "Cancelled · vehicle changed"],
  ["closed", "Closed"],
])("labels a %s cover", async (status, label) => {
  await render(<CoverItem c={{ id: "A", status, price_zar: 100000 }} best={false} deal={undefined} valuation={null} now={0} />);
  expect(screen.getByText(label)).toBeTruthy();
});
it("applies and removes a filter on the list itself, and changes nothing on Cancel", async () => {
  mockCars.lists.waiting = ["a", "b", "c", "d", "e", "f"].map(id => ({
    ...demo(id), has_trust_report: !["a", "d"].includes(id),
  }));
  const shown = () => screen.getAllByTestId(/^card-/).map(card => card.props.testID.slice(5)).join("");
  await render(<Feed />);
  await look(0, 6000);
  expect(shown()).toBe("abcdef");
  await press("open-filters");
  await press("give-reports-with");
  await press("give-filters-x");
  expect(shown()).toBe("abcdef");
  await press("open-filters");
  await press("give-reports-with");
  await press("apply-filters");
  await look(0, 6000);
  expect(shown()).toBe("bcef");
  expect(screen.getByTestId("give-count")).toHaveTextContent("4 cars");
  expect(screen.getByText("Filters · 1")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Remove With Trust Report"));
  await look(0, 6000);
  expect(shown()).toBe("abcdef");
});

it("searches and picks a body type from above the list, and Reset in Filters keeps the search", async () => {
  mockCars.lists.waiting = [{ ...demo("one"), body_type: "Bakkie" }, { ...demo("two"), model_name: "Corolla", body_type: "Sedan" }];
  await render(<Feed />);
  await look();
  await press("body-Sedan");
  await look();
  expect(screen.queryByTestId("card-one")).toBeNull();
  expect(screen.getByTestId("card-two")).toBeTruthy();
  expect(screen.getByTestId("body-Sedan").props.accessibilityState.selected).toBe(true);
  expect(screen.queryByLabelText("Remove Sedan")).toBeNull(); // its own button shows it
  await press("body-Sedan"); // pressed again, it is off
  await fireEvent.changeText(screen.getByTestId("give-search"), "hilux");
  await waitFor(() => expect(screen.queryByTestId("card-two")).toBeNull());
  expect(screen.getByTestId("card-one")).toBeTruthy();
  expect(screen.getByTestId("give-search").props.value).toBe("hilux");
  expect(screen.getByText("Filters")).toBeTruthy(); // the search isn't counted there
  await press("open-filters");
  await press("give-reports-with");
  await press("reset-filters");
  await press("apply-filters");
  expect(screen.getByTestId("give-search").props.value).toBe("hilux");
  await fireEvent.press(screen.getByLabelText("Clear search"));
  await look();
  expect(screen.getByTestId("card-two")).toBeTruthy();
});
it("previews and cancels filters, applies them together and combines saved vehicles across queues", async () => {
  await render(<Feed />);
  await press("open-filters");
  await press("give-reports-with");
  expect(screen.getByText("Show 1 car")).toBeTruthy();
  await press("give-filters-x");
  expect(screen.getByTestId("card-one")).toBeTruthy();
  await press("open-filters");
  await press("give-reports-with");
  await press("apply-filters");
  await look();
  expect(screen.getByTestId("card-two")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Remove With Trust Report"));
  await press("give-saved");
  await look();
  expect(screen.getByTestId("card-two")).toBeTruthy();
  const given = within(screen.getByTestId("card-given"));
  expect(given.getByText("Your cover R 240 000")).toBeTruthy();
  expect(given.queryByTestId("place-given")).toBeNull(); // a standing cover is changed on the car's page
  expect(screen.queryByTestId("card-one")).toBeNull();
});
it("submits the reviewed price and current vehicle revision once, then refreshes the feed", async () => {
  await render(<Feed />);
  await press("place-one");
  const field = await screen.findByTestId("cover-value");
  await fireEvent.changeText(field, "");
  expect(screen.getByTestId("cover-give").props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(field, "221000");
  await fireEvent.press(screen.getByLabelText("Add R 1 000"));
  await press("cover-give");
  expect(mockFetch.mock.calls.filter(([, args]) => args?.method === "POST")).toHaveLength(0);
  expect(screen.getByTestId("confirm-cover-comparison")).toHaveTextContent("0.9% above TransUnion trade");
  mockReload.mockClear();
  await press("confirm-cover");
  const writes = mockFetch.mock.calls.filter(([, args]) => args?.method === "POST");
  expect(writes).toHaveLength(1);
  expect(writes[0][0]).toBe("/api/submissions/one/covers");
  expect(JSON.parse(writes[0][1].body)).toEqual({ price_zar: 222000, cover_revision: 7 });
  expect(mockReload).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("cover-confirmation")).toBeNull();
});

it("keeps the bar's More on the car page while a cover is being placed (#1400 review)", async () => {
  let done!: () => void;
  const base = mockFetch.getMockImplementation()!;
  mockFetch.mockImplementation((path, init) => init?.method === "POST" ? new Promise(resolve => { done = () => resolve({}); }) : base(path, init));
  await render(<Feed />);
  await press("details-one");
  const car = within(await screen.findByTestId("cover-car"));
  await fireEvent.changeText(car.getByTestId("cover-value"), "150000");
  await fireEvent.press(car.getByTestId("cover-give"));
  await press("confirm-cover");
  await fireEvent.press(car.getByTestId("bar-more"));
  await fireEvent.press(screen.getByTestId("more-history"));
  expect(mockRouter.push).not.toHaveBeenCalledWith("/history");
  await act(async () => { done(); });
  await fireEvent.press(screen.getByTestId("more-history"));
  expect(mockRouter.push).toHaveBeenCalledWith("/history");
});
it("does not post before review and invalidates the confirmation when the car leaves the feed", async () => {
  const view = await render(<Feed />);
  await press("place-one");
  await fireEvent.changeText(await screen.findByTestId("cover-value"), "221000");
  await press("cover-give");
  expect(screen.getByTestId("confirm-cover")).toBeTruthy();
  mockCars = { ...mockCars, lists: { ...mockCars.lists, waiting: [demo("two")] } };
  await view.rerender(<Feed />);
  expect(screen.getByTestId("confirm-off-feed")).toBeTruthy();
  expect(screen.getByTestId("confirm-cover").props.accessibilityState.disabled).toBe(true);
  expect(mockFetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  mockDealer = "B";
  await view.rerender(<Feed />);
  expect(screen.queryByTestId("cover-confirmation")).toBeNull();
});
it("shows only the highest open amount and gates the outcome workflow by editing rights", async () => {
  const record = jest.fn();
  const x: any = {
    sub: { id: "v" },
    v: { carouselIdx: null },
    coverCount: 1,
    external: { items: [], open: false },
    highest: 200000,
    coverActivity: null,
    stage: "decide",
    meta: "68 400 km",
    title: "Toyota Hilux",
    reference: "TA-123",
    statusBadge: { label: "In progress" },
    specs: [],
    track: [],
    offer: { saved: 190000, text: "190 000" },
    tu: {},
    outcome: { draft: {}, options: [] },
    sheet: { record },
    reportRows: [],
    covers: [
      { id: "a", agent_name: "Declined", price_zar: 300000, status: "declined" },
      { id: "b", agent_name: "Jamie", agent_phone: "1234", price_zar: 200000, status: "active" },
    ],
  };
  const view = await render(<VehicleMobile s={x} />);
  expect(screen.queryByTestId("record-sale")).toBeNull();
  expect(screen.queryByText("R 300 000")).toBeNull();
  expect(screen.getByText("1 cover received")).toBeTruthy();
  await fireEvent.press(screen.getByText("Jamie"));
  expect(screen.getByLabelText("WhatsApp Jamie")).toBeTruthy();
  // Call asks how: an ordinary phone call or WhatsApp (owner, 16 Dec 2026)
  const ask = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  await fireEvent.press(screen.getByLabelText("Call Jamie on 1234"));
  const options = ask.mock.calls[0][2] as { text: string; onPress?: () => void }[];
  expect(options.map(o => o.text)).toEqual(["Phone call", "WhatsApp", "Cancel"]);
  options[0].onPress!();
  options[1].onPress!();
  expect(open.mock.calls.map(c => c[0])).toEqual(["tel:1234", "https://wa.me/1234"]);
  // A browser has no system choice, so the same two open in a small sheet.
  const os = Platform.OS;
  Platform.OS = "web";
  try {
    open.mockClear();
    await fireEvent.press(screen.getByLabelText("Call Jamie on 1234"));
    expect(ask).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId("call-choice-whatsapp"));
    expect(screen.queryByTestId("call-choice")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Call Jamie on 1234"));
    await fireEvent.press(screen.getByTestId("call-choice-phone"));
    expect(open.mock.calls.map(c => c[0])).toEqual(["https://wa.me/1234", "tel:1234"]);
  } finally {
    Platform.OS = os;
  }
  ask.mockRestore();
  open.mockRestore();
  await view.rerender(<VehicleMobile s={{ ...x, canEdit: true }} />);
  await press("record-sale");
  expect(record).toHaveBeenCalledTimes(1);
});
