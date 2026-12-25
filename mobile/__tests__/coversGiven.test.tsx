/** #464 review: History's "Covers I gave" lists every cover the dealer gave with what became of it (accepted,
 *  closed, expired, declined), opens each car straight from the list (no push needed), and loads further pages. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApiFetch = jest.fn<(path: string) => Promise<unknown>>();
const mockPush = jest.fn();
let mockUser: Record<string, unknown> = { id: "ua", is_cover_agent: true };
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (fn: React.EffectCallback) => jest.requireActual<typeof React>("react").useEffect(fn, [fn]),
}));
let mockChange: (version: string) => void;
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: (cb: typeof mockChange) => { mockChange = cb; } }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));

const { CoversGiven, givenOutcome } = require("@/src/redesign/history/CoversGiven");

const row = (id: string, status: string) => ({
  id, reference: `TA-${id}`, make_name: "VW", model_name: "Polo", year_registered: 2020,
  my_cover: { price_zar: 100000, status, created_at: "2026-12-01T10:00:00+00:00" },
});

describe("Covers I gave", () => {
  it("names each outcome", () => {
    expect(givenOutcome("cancelled")).toBe("Cancelled · vehicle changed");
    expect(["accepted", "closed", "expired", "declined", "active", undefined].map(givenOutcome))
      .toEqual(["Accepted", "Closed", "Expired", "Declined by the dealer", "Active", "Active"]);
  });

  it("replaces a standing price when another device cancels the cover", async () => {
    mockApiFetch.mockReset()
      .mockResolvedValueOnce({ submissions: [row("a", "active")], change_version: "a.11" })
      .mockResolvedValueOnce({ submissions: [row("a", "cancelled")], change_version: "a.22" });
    await render(<CoversGiven />);
    await act(async () => { mockChange("a.11"); });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    await act(async () => { mockChange("a.22"); });
    expect(screen.getByText("Cancelled · vehicle changed")).toBeTruthy();
    expect(screen.queryByText("Open")).toBeNull();
  });

  it("lists past covers, opens each car, and loads the next page", async () => {
    mockApiFetch.mockReset();
    mockApiFetch
      .mockResolvedValueOnce({ submissions: [row("a", "accepted"), row("c", "closed")], has_more: true })
      .mockResolvedValueOnce({ submissions: [row("e", "expired"), row("d", "declined")], has_more: false });
    await render(<CoversGiven />);
    await act(async () => {});
    expect(mockApiFetch).toHaveBeenLastCalledWith("/api/cover/mine?all=1&page=0&limit=50&pictures=0");
    expect(screen.getByText("Accepted")).toBeTruthy();
    expect(screen.getByText("Closed")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("covers-given-more"));
    expect(mockApiFetch).toHaveBeenLastCalledWith("/api/cover/mine?all=1&page=1&limit=50&pictures=0");
    expect(screen.getByText("Expired")).toBeTruthy();
    expect(screen.getByText("Declined by the dealer")).toBeTruthy();
    expect(screen.queryByTestId("covers-given-more")).toBeNull(); // the last page

    for (const id of ["a", "c", "e", "d"]) {
      await fireEvent.press(screen.getByTestId(`given-${id}`));
      expect(mockPush).toHaveBeenLastCalledWith(`/cover/${id}`);
    }
  });

  it("retries the page that failed, drops a cover already held, and starts afresh for another user", async () => {
    mockApiFetch.mockReset();
    mockApiFetch
      .mockResolvedValueOnce({ submissions: [row("a", "accepted")], has_more: true })
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValueOnce({ submissions: [row("a", "accepted"), row("e", "expired")], has_more: false });
    const view = await render(<CoversGiven />);
    await act(async () => {});
    await fireEvent.press(screen.getByTestId("covers-given-more"));
    expect(screen.getByText("Network down")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("covers-given-retry"));
    expect(mockApiFetch.mock.calls.map((c) => c[0])).toEqual([
      "/api/cover/mine?all=1&page=0&limit=50&pictures=0", "/api/cover/mine?all=1&page=1&limit=50&pictures=0",
      "/api/cover/mine?all=1&page=1&limit=50&pictures=0"]); // the failed page again, not one worked out from the rows
    expect(screen.getAllByTestId("given-a").length).toBe(1); // repeated on the next page: held once
    expect(screen.getByText("Expired")).toBeTruthy();

    mockUser = { id: "uz", is_cover_agent: true };
    mockApiFetch.mockResolvedValueOnce({ submissions: [row("z", "closed")], has_more: false });
    await view.rerender(<CoversGiven />);
    await act(async () => {});
    expect(screen.queryByTestId("given-a")).toBeNull(); // nothing of the previous user's list
    expect(screen.getByTestId("given-z")).toBeTruthy();
    mockUser = { id: "ua", is_cover_agent: true };
  });

  it("isn't shown to a dealer who doesn't give covers", async () => {
    mockUser = { id: "ub", is_cover_agent: false };
    mockApiFetch.mockReset();
    await render(<CoversGiven />);
    expect(screen.queryByTestId("covers-given")).toBeNull();
    expect(mockApiFetch).not.toHaveBeenCalled();
    mockUser = { id: "ua", is_cover_agent: true };
  });
});
