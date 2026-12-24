/** The next rows of a long list fail to load: the screen's own Retry button brings them (#1525 review). */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { CurrentCovers } from "@/src/redesign/getcover/CurrentCovers";
import { FeedDeadlinesSheet } from "@/src/redesign/give/FeedDeadlinesSheet";
import { DealOutcomesRedesign } from "@/src/redesign/history/DealOutcomes";

const mockFetch = jest.fn<(path: string, init?: { body: string }) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: { body: string }) => mockFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => true }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: jest.fn() }), useLocalSearchParams: () => ({}),
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); },
  };
});

const now = Date.parse("2026-12-10T10:00:00Z");
const none = { count: 0, value: 0 };
const cars = Array.from({ length: 100 }, (_, i) => ({ id: `c${i}`, reference: `TA-${i}`, make_name: "Example", model_name: "Car",
  open_until: "2026-12-12T10:00:00Z", group: "later", my_cover: { id: `o${i}`, price_zar: 100 } }));
let fail = false;

beforeEach(() => {
  fail = false;
  mockFetch.mockReset().mockImplementation(async (_, init) => {
    if (!init) return { submissions: [] };
    const { offset, limit } = JSON.parse(init.body);
    if (fail) throw new Error("offline");
    return { submissions: cars.slice(offset, offset + limit), total: cars.length, change_version: "a.1", changes_at: null,
      next_offset: offset + limit < cars.length ? offset + limit : null,
      counts: { pending: 100, deal_done: 0, no_deal: 0 }, percentages: { deal_done: 0, no_deal: 0 },
      facets: { all: 100, standing: 100, history: 0 }, figures: { standing: none, soon: none, off: none, accepted: none },
      groups: { soon: 0, later: 100, off: 0, unknown: 0, history: 0 } };
  });
});

const end = { nativeEvent: { contentOffset: { y: 5000 }, layoutMeasurement: { height: 500 }, contentSize: { height: 5200 } } };
it.each<[string, React.ReactElement, string, (i: number) => string]>([
  ["Current valuations", <CurrentCovers key="c" />, "current-scroll", i => `current-row-c${i}`],
  ["Cover deadlines", <FeedDeadlinesSheet key="d" open onClose={() => {}} now={now} />, "feed-deadlines-scroll", i => `feed-deadline-row-c${i}`],
  ["Deal outcomes", <DealOutcomesRedesign key="o" />, "outcomes-table-scroll", i => `outcomes-table-row-c${i}`],
])("%s", async (_, screenOf, list, row) => {
  await render(screenOf);
  await act(async () => {});
  expect(screen.getByTestId(row(39))).toBeTruthy();
  fail = true;
  await act(async () => { fireEvent.scroll(screen.getByTestId(list), end); });
  expect(screen.queryByTestId(row(40))).toBeNull();
  fail = false;
  await act(async () => { fireEvent.press(screen.getByText("Retry")); });
  for (const i of [0, 40, 79]) expect(screen.getByTestId(row(i))).toBeTruthy();
  expect(screen.queryByText("Retry")).toBeNull();
});
