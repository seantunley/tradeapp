/**
 * Trade-flow redesign, step 4 (Give cover 1g / 1h): the mileage band and the cover hint follow the README, and on the
 * phone the shown number (starting at the trade value) is the cover given; declining calls the decline endpoint. The
 * backend is mocked.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { coverHint, mileageBand, rangeMarks } from "@/src/features/givecover/giveModel";

describe("rules", () => {
  const now = new Date("2026-12-03");
  test("mileage bands are per year of age: <10k very low ... >25k very high", () => {
    expect(mileageBand(86_000, 2019, now)?.band.label).toBe("Low");          // 7 years: 12 286 km/yr
    expect(mileageBand(30_000, 2023, now)?.band.label).toBe("Low");          // 10 000 km/yr is not under 10k
    expect(mileageBand(20_000, 2023, now)?.band.label).toBe("Very low");     // 6 667 km/yr
    expect(mileageBand(150_000, 2020, now)?.band.label).toBe("Very high");   // 25 000/yr
    expect(mileageBand(null, 2020, now)).toBeNull();
    expect(mileageBand(60_000, 2024, now)?.typical).toMatch(/Typical for a 2-year-old car/);
  });

  test("the hint places the number against TransUnion trade and retail", () => {
    expect(coverHint(null, 300_000, 360_000)).toBe("Enter your cover.");
    expect(coverHint(290_000, 300_000, 360_000)).toBe("Below the trade value.");
    expect(coverHint(320_000, 300_000, 360_000)).toBe("Between trade and retail.");
    expect(coverHint(370_000, 300_000, 360_000)).toBe("Above retail. Double-check.");
    expect(rangeMarks(320_000, 300_000, 360_000)?.value).toBeGreaterThan(0);
  });
});

const mockCalls: { path: string; method: string; body?: any }[] = [];
const car = { id: "g1", reference: "TA-24841", year_of_production: 2019, make_name: "Toyota", model_name: "Hilux", mileage: 86000,
  tu_values_trade: 330000, tu_values_retail: 389000, reconditioning_total_zar: 6800 };
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    mockCalls.push({ path, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : undefined });
    if (path === "/api/cover/submissions") return { submissions: [{ ...car, my_cover: null }] };
    if (path === "/api/cover/mine" || path === "/api/cover/declined-submissions") return { submissions: [] };
    if (path === "/api/cover/submissions/g1") return { submission: car, my_cover: null, cover_cost_zar: 10 };
    return { ok: true };
  }),
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

beforeEach(() => { mockCalls.length = 0; });

describe("phone (1h)", () => {
  async function open() {
    const { GiveCoverScreen } = require("@/src/features/givecover/GiveCoverScreen");
    await render(<GiveCoverScreen />);
    await screen.findByTestId("give-cover-number");
  }

  test("the number starts at the trade value; +1 000 then give sends that number", async () => {
    await open();
    await fireEvent.press(screen.getByLabelText("Plus R1 000"));
    await fireEvent.press(screen.getByTestId("give-cover-give"));
    await waitFor(() => expect(mockCalls.find((c) => c.method === "POST")).toEqual(
      { path: "/api/submissions/g1/covers", method: "POST", body: { price_zar: 331000 } }));
  });

  test("decline calls the decline endpoint", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("give-cover-decline"));
    await waitFor(() => expect(mockCalls.find((c) => c.method === "POST")?.path).toBe("/api/cover/submissions/g1/decline"));
  });
});
