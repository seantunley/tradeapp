/**
 * Trade-flow redesign, step 6 (Home 3a / 3c): the three phone buttons with their counts, Give cover only for cover
 * dealers, and a suspended account still stopped from getting or giving cover (the shared guard). Backend mocked.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";

let mockUser: any = { id: "u1", role: "dealer", is_cover_agent: true, dealership: { name: "McCarthy Toyota" } };
const mockPush = jest.fn();
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string) => {
    if (path === "/api/submissions/my") return { submissions: [{ id: "d", status: "priced", cover_count: 2 }, { id: "a", status: "pending" }] };
    if (path === "/api/cover/submissions") return { submissions: [{ id: "w1", my_cover: null }, { id: "w2", my_cover: null }, { id: "w3", my_cover: null }] };
    return {};
  }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));

async function open() {
  const { TradeHome } = require("@/src/features/home/TradeHome");
  await render(<TradeHome />);
  await screen.findByTestId("trade-home-phone");
}

beforeEach(() => { mockPush.mockClear(); mockUser = { id: "u1", role: "dealer", is_cover_agent: true, dealership: { name: "McCarthy Toyota" } }; });

describe("home (3c)", () => {
  test("Get cover, Give cover with the waiting count, My submissions with the outcome count", async () => {
    await open();
    expect(screen.getByText("Get cover. Give cover.")).toBeTruthy();
    expect(screen.getByText("McCarthy Toyota")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("3 waiting for your cover")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("1 needs an outcome")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("home-get"));
    expect(mockPush).toHaveBeenCalledWith("/(app)/submit?intent=cover");
  });

  test("Give cover is only for cover dealers", async () => {
    mockUser = { id: "u1", role: "dealer" };
    await open();
    expect(screen.queryByTestId("home-give")).toBeNull();
  });

  test("a suspended account is told why instead of going on", async () => {
    mockUser = { ...mockUser, active: false };
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await open();
    await fireEvent.press(screen.getByTestId("home-get"));
    expect(mockPush).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith("Account suspended", expect.stringContaining("submit new valuations"), expect.anything(), expect.anything());
  });
});
