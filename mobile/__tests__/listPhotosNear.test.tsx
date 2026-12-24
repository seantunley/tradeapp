/** On a phone build, a list that draws rows beyond the screen asks only for the photos near it (#1523's review). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Dimensions, Platform } from "react-native";
import { bumpAuthGeneration } from "@/src/context/authGeneration";

const mockFetch = jest.fn<(path: string) => Promise<any>>();
const mockRouter = { push: jest.fn(), setParams: jest.fn() };
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer", is_cover_agent: true } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));
jest.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useRouter: () => mockRouter, useLocalSearchParams: () => ({ tab: "given", view: "worklist" }), useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); } };
});
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => false }));

const { HistoryRedesign } = require("@/src/redesign/history/HistoryRedesign");
const { FeedDeadlinesSheet } = require("@/src/redesign/give/FeedDeadlinesSheet");
const { RegionalCars } = require("@/src/redesign/regional/RegionalCars");
const { HomeRedesign } = require("@/src/redesign/home/HomeRedesign");

const ROW = 100;
const FIRST = 200; // where the first row starts, under the page's head
let scrolled = 0;

/** The shared fake behind every native view. It answers with the row's place on the screen. */
const native = require("@react-native/jest-preset/jest/MockNativeMethods").default as { measureInWindow: jest.Mock };
const cars = Array.from({ length: 50 }, (_, i) => ({
  id: `c${i}`, reference: `TA-${i}`, make_name: "VW", model_name: "Polo", year_of_production: 2020, covers: 0, outcome: null,
  thumbnail: null, thumbnail_pending: true, thumbnail_rev: "1", created_at: new Date().toISOString(), can_place_cover: true,
  open_until: new Date(Date.now() + 5 * 86_400_000 + i * 60_000).toISOString(),
  my_cover: { id: `v${i}`, price_zar: 100000, status: "active", created_at: new Date().toISOString() }, group: "later",
}));
const none = { count: 0, value: 0 };
const deadlines = { submissions: cars, total: 50, next_offset: null, changes_at: null, groups: { later: 50 },
  facets: { all: 50, standing: 50, history: 0 }, figures: { standing: none, soon: none, off: none, accepted: none } };

const asked = () => mockFetch.mock.calls.flatMap(([path]) => [...path.matchAll(/ids=c(\d+)/g)].map(m => Number(m[1])));
const drawn = () => screen.getAllByTestId(/^list-photo-c/, { includeHiddenElements: true }).length;
const upTo = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
async function scrollTo(y: number, id: string) {
  scrolled = y;
  const nativeEvent = { contentOffset: { y }, layoutMeasurement: { height: 700 }, contentSize: { height: FIRST + drawn() * ROW } };
  await act(async () => { fireEvent.scroll(screen.getByTestId(id), { nativeEvent }); });
}

beforeEach(() => {
  bumpAuthGeneration();
  scrolled = 0;
  native.measureInWindow.mockImplementation(function (this: any, answer: any) {
    const row = /^list-photo-c(\d+)$/.exec(this.props.testID ?? "");
    if (row) answer(0, FIRST + Number(row[1]) * ROW - scrolled, 90, 60);
  });
  mockFetch.mockReset();
  mockFetch.mockImplementation(async path => path.includes("ids=")
    ? { submissions: [...path.matchAll(/ids=(c\d+)/g)].map(m => ({ id: m[1], thumbnail: `data:image/jpeg;base64,${m[1]}` })) }
    : path === "/api/cover/deadlines" ? deadlines
    : path.includes("worklist=1") ? { submissions: cars.map(({ my_cover, ...car }) => car) } // Home: waiting for this dealer's cover
    : { submissions: /vehicle-page|submissions.my|window=40/.test(path) ? [] : cars, cars, has_more: false, next_offset: null });
});

const site = { id: "d1", name: "Cape Town", submissions: 50, deals_done: 0, no_deal: 0, unanswered: 50, priced: 0, conversion_pct: null };
test.each([
  ["Covers given", 50, "history-page", <HistoryRedesign key="h" />],
  ["Home", 18, "home-page", <HomeRedesign key="w" />],
  ["Cover deadlines", 50, "feed-deadlines-scroll", <FeedDeadlinesSheet key="d" open onClose={() => {}} now={Date.now()} />],
  ["A regional manager's cars", 50, "regional-cars", <RegionalCars key="r" site={site} days={30} onBack={() => {}} />],
])("%s: photos near the screen first, the rest as the person scrolls, none twice", async (_name, rows, page, list) => {
  expect(Platform.OS).toBe("ios");
  const screenful = Dimensions.get("window").height;
  await render(list);
  await act(async () => {});
  expect(drawn()).toBe(rows);

  const first = Math.ceil((screenful * 1.5 - FIRST) / ROW); // the screen and half a screen below it
  expect(first).toBeLessThan(25);
  expect(asked()).toEqual(upTo(0, Math.min(rows, first)));

  await scrollTo(1000, page);
  await act(async () => {});
  const second = Math.ceil((screenful * 1.5 - FIRST + 1000) / ROW);
  expect(asked().sort((a, b) => a - b)).toEqual(upTo(0, Math.min(50, second)));

  await scrollTo(0, page); // back to rows whose photos are here
  await act(async () => {});
  expect(asked()).toHaveLength(Math.min(50, second));
  expect(mockFetch.mock.calls.every(([path]) => (path.match(/ids=/g) ?? []).length <= 12)).toBe(true);
});

test("Home asks again for a photo that changed, and only for that one", async () => {
  const row = (id: string, rev: string) => ({ ...cars[0], id, reference: id, thumbnail_rev: rev });
  const lists = (rev: string) => mockFetch.mockImplementation(async path => {
    if (path.includes("ids=")) return { submissions: [...path.matchAll(/ids=(c\d+)/g)].map(m => ({ id: m[1], thumbnail: `data:image/jpeg;base64,${m[1]}${rev}` })) };
    if (path.startsWith("/api/cover/submissions")) return { submissions: [row("c1", rev), row("c2", "1")].map(({ my_cover, ...car }) => car) };
    return { submissions: path.startsWith("/api/cover/mine?window") ? [row("c3", rev), row("c4", "1")] : [], has_more: false };
  });
  const open = async () => { const view = await render(<HomeRedesign />); await act(async () => {}); await act(async () => {}); return view; };
  lists("1");
  await (await open()).unmount();
  expect(asked().sort()).toEqual([1, 2, 3, 4]);
  mockFetch.mockClear();
  await (await open()).unmount(); // nothing changed: every photo is here
  expect(asked()).toEqual([]);
  lists("2");
  await open();
  expect(asked().sort()).toEqual([1, 3]);
});
