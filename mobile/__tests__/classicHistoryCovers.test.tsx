/** #464 review: the classic History screen shows "Covers I gave" even when the dealer's own history is empty (a dealer
 *  who only gives covers, or a search with no results), and its rows open the car. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApiFetch = jest.fn<(path: string) => Promise<unknown>>();
const mockPush = jest.fn();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "ua", role: "dealer", is_cover_agent: true } }),
}));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), REDESIGN: false }));
jest.mock("@/src/utils/useSafeTabBarHeight", () => ({ useBottomTabBarHeight: () => 0 }));
jest.mock("@/src/components/ScreenBackButton", () => ({ __esModule: true, default: () => null }));
jest.mock("@/src/components/BrandLogo", () => ({ __esModule: true, default: () => null }));
jest.mock("expo-router", () => {
  const R = require("react");
  return {
    useRouter: () => ({ push: mockPush, back: jest.fn() }),
    useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, []),
  };
});

const HistoryEntry = require("../app/(app)/history").default;

describe("classic History with no cars of the dealer's own", () => {
  it("still shows Covers I gave, and a row opens the car", async () => {
    mockApiFetch.mockImplementation(async (path: string) => (path.startsWith("/api/cover/mine")
      ? { submissions: [{ id: "s1", reference: "TA-1", make_name: "VW", model_name: "Polo",
          my_cover: { id: "c1", price_zar: 100000, status: "accepted", created_at: "2026-12-01T10:00:00+00:00" } }],
        has_more: false }
      : { submissions: [] }));
    await render(<HistoryEntry />);
    await act(async () => {});
    expect(screen.getByTestId("history-empty")).toBeTruthy();
    expect(screen.getByText("Covers I gave")).toBeTruthy();
    expect(screen.getByText("Accepted")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("given-s1"));
    expect(mockPush).toHaveBeenLastCalledWith("/cover/s1");
  });
});
