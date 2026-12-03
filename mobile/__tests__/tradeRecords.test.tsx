/**
 * Trade-flow redesign, step 8b: History's statuses, filter counts and CSV, the History screen (filters, rows open
 * the vehicle), and the VIN reports list's status pills. Backend mocked.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { applyFilter, filterPills, historyCsv, historyStatus, type HistoryRow } from "@/src/features/history/historyModel";
import { TradeHistory } from "@/src/features/history/TradeHistory";
import { vinStatus } from "@/src/features/vinreports/TradeVinReports";

const ROWS: HistoryRow[] = [
  { id: "a", reference: "TA-1", year: 2019, make_name: "Toyota", model_name: "Hilux", status: "priced", price: 330000, highest_cover_zar: 338000, created_at: "2026-11-28T10:00:00Z" },
  { id: "b", reference: "TA-2", make_name: "Suzuki", status: "pending", created_at: "2026-12-01T10:00:00Z" },
  { id: "c", reference: "TA-3", make_name: "VW", status: "priced", price: 156000, deal: { done: true }, created_at: "2026-11-24T10:00:00Z" },
  { id: "d", reference: "TA-4", make_name: "Ford", status: "priced", price: 214000, deal: { done: false }, created_at: "2026-11-20T10:00:00Z" },
  { id: "e", reference: "TA-5", make_name: "Merc", status: "declined", created_at: "2026-11-26T10:00:00Z" },
];

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), useFocusEffect: () => {} }));
jest.mock("@/src/api", () => ({ apiFetch: jest.fn(async () => ({ submissions: ROWS })) }));
jest.mock("@/src/utils/useSafeTabBarHeight", () => ({ useBottomTabBarHeight: () => 0 }));
jest.mock("@/app/(app)/vin-reports/new", () => ({ __esModule: true, default: () => null }));

beforeEach(() => { mockPush.mockClear(); });

describe("history model", () => {
  test("statuses: deal outcome first, then TradeAPP's valuation", () => {
    expect(ROWS.map(historyStatus)).toEqual(["Valued", "Pending", "Deal done", "No deal", "No valuation"]);
    expect(historyStatus({ ...ROWS[0], retracted: true })).toBe("Retracted");
  });

  test("filter pills count, and Closed holds both outcomes", () => {
    expect(filterPills(ROWS).map((p) => p.label)).toEqual(["All · 5", "Pending · 1", "Valued · 1", "Closed · 2", "No valuation · 1"]);
    expect(applyFilter(ROWS, "Closed").map((r) => r.id)).toEqual(["c", "d"]);
  });

  test("CSV: a header and one quoted line per car", () => {
    const lines = historyCsv([ROWS[0]]).split("\n");
    expect(lines[0]).toContain('"Reference"');
    expect(lines[1]).toBe('"TA-1","2019 Toyota Hilux","","","2026-11-28","330000","338000","Valued"');
  });
});

describe("history screen (2a)", () => {
  test("filters by pill, and a row opens the vehicle", async () => {
    await render(<TradeHistory />);
    await screen.findByTestId("history-row-a");
    await fireEvent.press(screen.getByTestId("history-pill-Closed"));
    expect(screen.queryByTestId("history-row-a")).toBeNull();
    expect(screen.getByTestId("history-row-c")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("history-row-c"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/(app)/vehicle/[id]", params: { id: "c", from: "/(app)/history" } });
  });
});

describe("VIN reports (2b)", () => {
  test("status pills", () => {
    expect(vinStatus({ id: "1", status: "completed" })).toBe("Ready");
    expect(vinStatus({ id: "2", status: "pending" })).toBe("Processing");
    expect(vinStatus({ id: "3", status: "late_held" })).toBe("On hold");
  });
});
