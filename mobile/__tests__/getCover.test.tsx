/**
 * Trade-flow redesign, step 3 (Get cover 4b / 4c): choose a cover, confirm, and the server is asked to accept that one;
 * Decline all and Undo call theirs; the accepted car shows the dealer with Undo; dealers who aren't managers can't
 * accept. No expiry is shown (covers don't expire). The backend is mocked.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

let mockDeal: any = null;
let mockManager = true;
const mockCalls: { path: string; method: string }[] = [];
const covers = [
  { id: "c2", price_zar: 331500, created_at: "2026-12-03T05:00:00Z", agent_name: "Annelie van Wyk", agent_dealership_name: "CMH Toyota", agent_phone: "0835550198" },
  { id: "c1", price_zar: 338000, created_at: "2026-12-03T08:00:00Z", agent_name: "Sipho Ndlovu", agent_dealership_name: "McCarthy Toyota", agent_phone: "0825550142" },
];

jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string } = {}) => {
    mockCalls.push({ path, method: opts.method || "GET" });
    if (path.endsWith("/covers")) return { covers };
    if (path.includes("/covers/")) return { deal: {} };
    return { submission: { id: "s1", reference: "TA-1", status: "priced", price: 330000, make_name: "Toyota", model_name: "Hilux",
      year_of_production: 2019, deal: mockDeal } };
  }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", is_manager: mockManager } }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: jest.fn(), push: jest.fn() }) }));

async function open() {
  const { useCoversReceived } = require("@/src/features/getcover/useCoversReceived");
  const { CoversReceivedScreen } = require("@/src/features/getcover/CoversReceivedScreen");
  function Screen() { return <CoversReceivedScreen g={useCoversReceived("s1")} id="s1" />; }
  await render(<Screen />);
  await screen.findByTestId("get-cover-received");
}

beforeEach(() => { mockCalls.length = 0; mockDeal = null; mockManager = true; });

describe("covers received", () => {
  test("highest first; the chosen cover is the one accepted, after confirming", async () => {
    await open();
    expect(await screen.findByText("2 covers from dealers, highest first")).toBeTruthy();
    expect(screen.queryByText(/72 hours|Expires/)).toBeNull();                   // covers don't expire
    await fireEvent.press(screen.getByTestId("get-cover-row-c2"));
    await fireEvent.press(screen.getByTestId("get-cover-accept"));
    expect(await screen.findByText("Accept this cover?")).toBeTruthy();
    expect(mockCalls.some((c) => c.method === "POST")).toBe(false);            // nothing sent before confirming
    await fireEvent.press(screen.getByTestId("get-cover-confirm-btn"));
    await waitFor(() => expect(mockCalls.find((c) => c.method === "POST")?.path).toBe("/api/submissions/s1/covers/c2/accept"));
  });

  test("decline all", async () => {
    await open();
    await screen.findByTestId("get-cover-decline");
    await fireEvent.press(screen.getByTestId("get-cover-decline"));
    await waitFor(() => expect(mockCalls.find((c) => c.method === "POST")?.path).toBe("/api/submissions/s1/covers/decline-all"));
  });

  test("an accepted cover shows the dealer, Call and Undo", async () => {
    mockDeal = { done: true, final_price_zar: 338000, buyer: { kind: "cover", cover_id: "c1", name: "Sipho Ndlovu", dealership: "McCarthy Toyota" } };
    await open();
    expect(await screen.findByTestId("get-cover-accepted")).toBeTruthy();
    expect(screen.getByText("Sipho Ndlovu · McCarthy Toyota")).toBeTruthy();
    expect(screen.getByText("Call 0825550142")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("get-cover-undo"));
    await waitFor(() => expect(mockCalls.find((c) => c.method === "POST")?.path).toBe("/api/submissions/s1/covers/undo"));
  });

  test("a dealer who isn't a manager sees the covers but can't accept", async () => {
    mockManager = false;
    await open();
    await screen.findByText(/A manager on your dealership accepts covers/);
    expect(screen.queryByTestId("get-cover-accept")).toBeNull();
    expect(screen.queryByTestId("get-cover-decline")).toBeNull();
  });
});
