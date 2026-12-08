/** History's Covers given tab (#481 with #464): main's paged list in both layouts, the timeframe across pages, opening a
 *  car, and no Export CSV of the dealer's own cars on that tab. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApiFetch = jest.fn<(path: string) => Promise<unknown>>();
const mockPush = jest.fn();
let mockDesk = false;
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer", is_cover_agent: true } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useRouter: () => ({ push: mockPush }), useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); } };
});
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));

const { HistoryRedesign } = require("@/src/redesign/history/HistoryRedesign");

const DAY = 86_400_000;
const cover = (id: string, daysAgo: number, status = "active") => ({ id, reference: `TA-${id}`, make_name: "VW", model_name: "Polo",
  my_cover: { id: `cv-${id}`, price_zar: 100000, status, created_at: new Date(Date.now() - daysAgo * DAY).toISOString() } });

beforeEach(() => {
  mockPush.mockClear();
  mockApiFetch.mockReset();
  mockApiFetch.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/history")) return { submissions: [] }; // this month on (#556)
    if (path.endsWith("page=0&limit=50")) return { submissions: [cover("a", 0), cover("b", 400, "expired")], has_more: true };
    if (path.endsWith("page=1&limit=50")) return { submissions: [cover("c", 500, "accepted")], has_more: false };
    throw new Error(`unexpected ${path}`);
  });
});

async function openGiven() {
  await render(<HistoryRedesign />);
  await act(async () => {});
  expect(screen.getByTestId("history-export")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("history-tab-given"));
  await act(async () => {});
  expect(screen.queryByTestId("history-export")).toBeNull(); // the CSV is of the dealer's own cars: not on this tab
}

describe("History: Covers given", () => {
  it("phone: this month's covers, then all time across pages, each car opens", async () => {
    mockDesk = false;
    await openGiven();
    expect(mockApiFetch).toHaveBeenCalledWith("/api/cover/mine?all=1&page=0&limit=50");
    expect(screen.getByTestId("given-a")).toBeTruthy();
    expect(screen.queryByTestId("given-b")).toBeNull(); // placed 400 days ago: not this month
    await fireEvent.press(screen.getByTestId("history-tf-all"));
    expect(screen.getByTestId("given-b")).toBeTruthy();
    expect(screen.getByText("Expired")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("covers-given-more"));
    await act(async () => {});
    expect(mockApiFetch).toHaveBeenLastCalledWith("/api/cover/mine?all=1&page=1&limit=50");
    expect(screen.getByText("Accepted")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("given-c"));
    expect(mockPush).toHaveBeenLastCalledWith("/cover/c");
  });

  it("desktop: the same list as a table, filtered by the timeframe", async () => {
    mockDesk = true;
    await openGiven();
    expect(screen.getByTestId("history-given-row-cv-a")).toBeTruthy();
    expect(screen.queryByTestId("history-given-row-cv-b")).toBeNull();
    await fireEvent.press(screen.getByTestId("history-given-row-cv-a"));
    expect(mockPush).toHaveBeenLastCalledWith("/cover/a");
    await fireEvent.press(screen.getByTestId("history-tf-all"));
    expect(screen.getByTestId("history-given-row-cv-b")).toBeTruthy();
  });
});
