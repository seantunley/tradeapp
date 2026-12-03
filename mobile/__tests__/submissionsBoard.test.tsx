/**
 * Trade-flow redesign, step 5 (submissions board 1e / 1f): cars sort into the README's stages, the cards read as the
 * design says, and the "Your call" quick buttons accept the top cover or record no deal. The backend is mocked.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { boardStage, contextLine, matches, needLine, topCoverLine } from "@/src/features/board/boardModel";

const SUBS = [
  { id: "a", status: "pending", make_name: "Toyota", model_name: "Hilux", cover_count: 0 },
  { id: "d", status: "priced", price: 330000, make_name: "BMW", model_name: "X3", reference: "TA-1", vin: "WBA123",
    cover_count: 3, highest_cover_zar: 338000, top_cover_id: "c1", top_cover_name: "Sipho Ndlovu" },
  { id: "x", status: "priced", deal: { done: true, final_price_zar: 160000, buyer: { kind: "cover" as const, name: "Thandi Mokoena" } } },
  { id: "n", status: "priced", deal: { done: false, no_deal_reason: "Covers too low" } },
];

describe("rules", () => {
  test("stages and lines", () => {
    expect(SUBS.map(boardStage)).toEqual(["await", "decide", "done", "nodeal"]);
    expect(contextLine(SUBS[0])).toBe("TradeAPP valuing");
    expect(contextLine(SUBS[1]).replace(/\s/g, " ")).toBe("Valuation R 330 000 · 3 covers");
    expect(contextLine(SUBS[2]).replace(/\s/g, " ")).toBe("Sold to Thandi Mokoena · R 160 000");
    expect(contextLine(SUBS[3])).toBe("Covers too low");
    expect(topCoverLine(SUBS[1])).toBe("Top cover: Sipho Ndlovu");
    expect(needLine(SUBS)).toBe("1 vehicle needs your answer");
    expect(matches(SUBS[1], "wba1")).toBe(true);
    expect(matches(SUBS[1], "hilux")).toBe(false);
  });
});

const mockCalls: { path: string; method: string; body?: any }[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    mockCalls.push({ path, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : undefined });
    return path === "/api/submissions/my" ? { submissions: SUBS } : { ok: true };
  }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", is_manager: true } }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

beforeEach(() => { mockCalls.length = 0; });

describe("phone (1f)", () => {
  async function open() {
    const { SubmissionsBoard } = require("@/src/features/board/SubmissionsBoard");
    await render(<SubmissionsBoard />);
    await screen.findByTestId("submissions-board");
  }

  test("Your call lists the car to decide; Deal done accepts its top cover", async () => {
    await open();
    expect(screen.getByText("Your call · 1")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("board-done-d"));
    await waitFor(() => expect(mockCalls.find((c) => c.method === "POST")?.path).toBe("/api/submissions/d/covers/c1/accept"));
  });

  test("No deal records the outcome", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("board-nodeal-d"));
    await waitFor(() => expect(mockCalls.find((c) => c.method === "PATCH")).toEqual(
      { path: "/api/submissions/d/deal", method: "PATCH", body: { done: false } }));
  });

  test("Closed shows the done and no-deal cars", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("board-tab-closed"));
    expect(screen.getByTestId("board-card-x")).toBeTruthy();
    expect(screen.getByTestId("board-card-n")).toBeTruthy();
    expect(screen.queryByTestId("board-card-d")).toBeNull();
  });
});
