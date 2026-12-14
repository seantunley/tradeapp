/**
 * My Covers belongs to the dealership it was opened for (#978, review of #975). The real router, the real app layout
 * (its tabs remount on the dealership) and the real switcher, with the cover history still loading when the group
 * manager picks another dealership: that one must not open the list by itself.
 */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

type Pending = { path: string; acting: string | null; resolve: (v: unknown) => void };
const mockPending: Pending[] = [];
let mockSaved = "all";
const mockUser = {
  id: "u1", role: "dealer", is_cover_agent: true, dealership_id: "DA",
  dealer_group: { id: "g1", name: "North", dealerships: [{ id: "DA", name: "A Motors" }, { id: "DB", name: "B Motors" }] },
};
jest.mock("decode-uri-component", () => ({ __esModule: true, default: decodeURIComponent })); // ES module only
jest.mock("@/src/api", () => {
  const real = jest.requireActual<typeof import("@/src/api")>("@/src/api");
  return { ...real, apiFetch: (path: string) => new Promise(resolve => {
    mockPending.push({ path, acting: real.getActingDealership(), resolve });
  }) };
});
jest.mock("@/src/utils/storage", () => ({ storage: {
  getItem: async (key: string, fallback: unknown) => key === "app.acting_dealership" ? mockSaved : fallback,
  setItem: async () => true, secureGet: async () => "tok",
} }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, loading: false }) }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false, loaded: true }) }));
jest.mock("@/src/redesign/fonts", () => ({ ...jest.requireActual<object>("@/src/redesign/fonts"), useRedesignAssets: () => true }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));

const router = require("expo-router/testing-library"); // its `screen` is set by each render
const { act, fireEvent, renderRouter } = router;
const { getActingDealership, setActingDealership } = require("@/src/api");

const answer = () => act(async () => {
  for (let i = 0; i < 5 && mockPending.length; i++) {
    mockPending.splice(0).forEach(p => p.resolve({ submissions: [] }));
    await jest.advanceTimersByTimeAsync(20);
  }
});
let params: () => Record<string, unknown>;
const open = async (url: string) => {
  const page = renderRouter({ // also switches to fake timers
    "(app)/_layout": require("@/app/(app)/_layout").default,
    "(app)/index": require("@/src/redesign/home/HomeRedesign").HomeRedesign,
  }, { initialUrl: url });
  params = page.getSearchParams;
  await page;
  await act(async () => { await jest.advanceTimersByTimeAsync(20); });
};

beforeEach(() => { mockPending.length = 0; mockSaved = "all"; });
afterEach(() => { setActingDealership(null); jest.useRealTimers(); });

it("another dealership, picked while My Covers loads, opens its plain Home", async () => {
  await open("/?view=covers");
  expect(params()).toEqual({ view: "covers" });
  expect(mockPending.some(p => p.path.includes("all=1"))).toBe(true); // the month of covers, not answered yet
  const before = mockPending.splice(0);
  await act(async () => { fireEvent.press(router.screen.getByTestId("dealership-chip-DB")); });
  expect(getActingDealership()).toBe("DB");
  expect(params()).toEqual({});
  await act(async () => { before.forEach(p => p.resolve({ submissions: [] })); });
  await answer();
  expect(params()).toEqual({});
  expect(router.screen.queryByTestId("dashboard-details")).toBeNull();
});

it("restoring the saved dealership keeps My Covers", async () => {
  mockSaved = "DB";
  await open("/?view=covers");
  expect(getActingDealership()).toBe("DB");
  await answer();
  expect(router.screen.getByTestId("dashboard-details")).toBeTruthy();
});
