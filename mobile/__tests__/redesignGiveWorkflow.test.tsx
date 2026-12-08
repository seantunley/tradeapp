/**
 * Review on #508: the desktop Give cover workflow, rendered (the table, the car open beside it, the confirmation).
 * Give → the next car; decline (#464: the car leaves this dealer's Waiting) → the next car; reprice after the owner
 * declined (#460); the live-feed cutoff (#454, can_place_cover); a confirmation left open when the car leaves the
 * feed; and a change of acting dealership while a car is open.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

type Pending = { path: string; method: string; body?: string; resolve: (v: unknown) => void };
let mockPending: Pending[] = [];
let mockActing: string | null = null;
let mockG: any;

jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { method?: string; body?: string }) =>
    new Promise((resolve) => { mockPending.push({ path, method: init?.method ?? "GET", body: init?.body, resolve }); }),
}));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => true }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/redesign/give/useGiveCover", () => ({ useGiveCover: () => mockG }));
jest.mock("@/src/redesign/vehicle/useMarket", () => ({ useMarket: () => [] }));
jest.mock("@/src/redesign/give/CarDetailView", () => ({ CarDetailView: () => null })); // its own tests: redesignGiveDetail
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/src/redesign/Page", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  const pass = ({ children }: { children?: React.ReactNode }) => React.createElement(View, null, children);
  return { Page: pass, Columns: pass, Main: pass, Rail: pass, PageHead: () => null };
});
jest.mock("@/src/redesign/Sheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, title, children, actions, testID }: any) =>
    (open ? React.createElement(View, { testID: testID ?? "sheet" }, React.createElement(Text, null, title), typeof children === "string" ? React.createElement(Text, null, children) : children, actions) : null) };
});
jest.mock("@/src/redesign/submit/controls", () => ({ Select: () => null }));

const { GiveRedesign } = require("@/src/redesign/give/GiveRedesign");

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

beforeEach(() => {
  mockPending = [];
  mockActing = null;
  mockG = {
    res: ["a", "b", "c"].map((id) => car(id)), fresh: [], tab: "waiting", counts: { waiting: 3, given: 0, declined: 0 },
    f: { q: "", newOnly: false, prov: null, body: null, mil: [] }, set: jest.fn(), setTab: jest.fn(), sort: "new", setSort: jest.fn(),
    provinces: [], on: 0, clear: jest.fn(), countLine: "3 cars waiting for your cover", loading: false, error: null, hasData: true, cut: null,
    saved: { rows: [], canSave: false, hint: "", isCurrent: () => false, meta: () => "", toggle: jest.fn(), remove: jest.fn(), save: jest.fn(), preview: () => null },
    reload: jest.fn(), flash: jest.fn(), flashText: null, unflash: jest.fn(),
  };
});

describe("Give cover on the desktop: give, decline, reprice (#508 review)", () => {
  it("give: confirm sends one cover, then the next car opens beside the table", async () => {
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
