/** #464 review: History's "Covers I gave" lists every cover the dealer gave with what became of it (accepted,
 *  closed, expired, declined), opens each car straight from the list (no push needed), and loads further pages. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApiFetch = jest.fn<(path: string) => Promise<unknown>>();
const mockPush = jest.fn();
let mockUser: Record<string, unknown> = { id: "ua", is_cover_agent: true };
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));

const { CoversGiven, givenOutcome } = require("@/src/redesign/history/CoversGiven");

const row = (id: string, status: string) => ({
  id, reference: `TA-${id}`, make_name: "VW", model_name: "Polo", year_registered: 2020,
  my_cover: { price_zar: 100000, status, created_at: "2026-12-01T10:00:00+00:00" },
});

describe("Covers I gave", () => {
  it("names each outcome", () => {
    expect(["accepted", "closed", "expired", "declined", "active", undefined].map(givenOutcome))
      .toEqual(["Accepted", "Closed", "Expired", "Declined by the dealer", "Open", "Open"]);
  });

  it("lists past covers, opens each car, and loads the next page", async () => {
    mockApiFetch.mockReset();
    mockApiFetch
      .mockResolvedValueOnce({ submissions: [row("a", "accepted"), row("c", "closed")], has_more: true })
      .mockResolvedValueOnce({ submissions: [row("e", "expired"), row("d", "declined")], has_more: false });
    await render(<CoversGiven />);
    await act(async () => {});
    expect(mockApiFetch).toHaveBeenLastCalledWith("/api/cover/mine?all=1&page=0&limit=50");
    expect(screen.getByText("Accepted")).toBeTruthy();
    expect(screen.getByText("Closed")).toBeTruthy();

    await act(async () => { fireEvent.press(screen.getByTestId("covers-given-more")); });
    expect(mockApiFetch).toHaveBeenLastCalledWith("/api/cover/mine?all=1&page=1&limit=50");
    expect(screen.getByText("Expired")).toBeTruthy();
    expect(screen.getByText("Declined by the dealer")).toBeTruthy();
    expect(screen.queryByTestId("covers-given-more")).toBeNull(); // the last page

    for (const id of ["a", "c", "e", "d"]) {
      fireEvent.press(screen.getByTestId(`given-${id}`));
      expect(mockPush).toHaveBeenLastCalledWith(`/cover/${id}`);
    }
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
