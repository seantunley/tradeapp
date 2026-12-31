/** Admin Submissions queue (#1126): tabs by the car's real state, rows from the server's fields, no pricing words. */
import { describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import React from "react";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import type { Submission } from "@/src/features/admin-dashboard/types";
import {
  attentionTasks, coversCell, currentTrade, feedCell, inQueue, matchesSearch, outcomeBadge, readCounts, readReasons,
} from "@/src/features/admin-dashboard/queue";
import { SubmissionsQueue } from "@/src/features/admin-dashboard/sections/SubmissionsQueue";

const car = (extra: Partial<Submission>): Submission => ({
  id: "a", reference: "TA-000026", make_name: "Jaguar", model_name: "E-PACE", derivative_name: "D200 2.0D HSE R-Dynamic",
  year: 2022, mileage: 1, colour: "", condition: 9, status: "priced", price: null, created_at: "2026-12-15T08:00:00Z",
  state: "live", attention: false, submitter_name: "Sipho Dlamini", dealership_name: "Northgate Motors",
  feed_until: "2026-12-29T08:00:00Z", cover_count: 3, top_cover_zar: 655000, tu_values_trade: 658200,
  outcome: { done: null, buyer_kind: null, no_deal_reason: null }, ...extra,
} as Submission);

const NONE = { live: 0, no_outcome: 0, done: 0, nodeal: 0, archived: 0, attention: 0 };

describe("queue model", () => {
  test("the outcome column says where the car stands, never a price", () => {
    expect(outcomeBadge(car({}))).toEqual({ label: "In progress", tone: "neutral" });
    expect(outcomeBadge(car({ state: "no_outcome" }))).toEqual({ label: "Waiting for outcome", tone: "warn" });
    expect(outcomeBadge(car({ state: "done", outcome: { done: true, buyer_kind: "cover" } })).label).toBe("Deal done · cover");
    expect(outcomeBadge(car({ state: "done", outcome: { done: true, buyer_kind: "outside" } })).label).toBe("Deal done · sold elsewhere");
    expect(outcomeBadge(car({ state: "nodeal", outcome: { done: false, no_deal_reason: "price" } }))).toEqual({ label: "No deal · price", tone: "danger" });
    expect(outcomeBadge(car({ state: "archived" })).label).toBe("No outcome recorded");
  });

  test("feed and covers cells follow the server's state and figures", () => {
    expect(feedCell(car({}))).toEqual({ live: true, label: "Until 29 Dec" });
    expect(feedCell(car({ state: "no_outcome" }))).toEqual({ live: false, label: "Covers closed" });
    expect(coversCell(car({}), (n) => "R" + n)).toBe("3 · R655000");
    expect(coversCell(car({ cover_count: 0, top_cover_zar: null }), String)).toBe("0");
  });

  test("attention overlaps the states; search covers reference, VIN, registration, car and dealer", () => {
    expect(inQueue(car({ attention: true }), "attention")).toBe(true);
    expect(inQueue(car({ attention: true }), "live")).toBe(true);
    expect(inQueue(car({}), "no_outcome")).toBe(false);
    expect(matchesSearch(car({ vin: "SADFA2AN1N1Z12345" }), "z12345")).toBe(true);
    expect(matchesSearch(car({ license_number: "CA 123-456" }), "ca123456")).toBe(true);
    expect(matchesSearch(car({}), "northgate")).toBe(true);
    expect(matchesSearch(car({}), "toyota")).toBe(false);
  });

  test("the trade value shown and exported is the one that stands now (#1126 review)", () => {
    // An older R200,000 superseded by a newer answer without a price: the server sends tu_trade_current null.
    expect(currentTrade(car({ tu_values_trade: 200000, tu_trade_current: null }))).toBeNull();
    expect(currentTrade(car({ tu_values_trade: 200000, tu_trade_current: 200000 }))).toBe(200000);
    expect(currentTrade(car({ tu_values_trade: 200000 }))).toBe(200000); // a server from before the field
    // A server from before the field: the app's own rule on the latest answer it still sends (#1126 review).
    const superseded = { tu_values_trade: 200000, tu_values_fetched_at: "2026-12-10T08:00:00Z",
      tu_values_attempt: { at: "2026-12-12T08:00:00Z", trade: null, retail: null, list_price: null } } as Partial<Submission>;
    expect(currentTrade(car(superseded))).toBeNull();
    expect(currentTrade(car({ ...superseded, tu_values_attempt: { at: "2026-12-08T08:00:00Z", trade: null } } as Partial<Submission>))).toBe(200000);
  });

  test("counts read safely and empty attention rows are left out", () => {
    expect(readCounts({ live: 3, attention: "x" })).toEqual({ ...NONE, live: 3 });
    expect(readReasons(undefined)).toBeNull(); // never read as zero (#1126 review)
    expect(readReasons({ no_value: 2 })).toBeNull();
    expect(attentionTasks(null, { ...NONE, attention: 4 }).map((t) => [t.key, t.count, t.tab])).toEqual([["attention", 4, "attention"]]);
    expect(attentionTasks({ no_value: 0, check: 2 }, { ...NONE, no_outcome: 7 }).map((t) => [t.key, t.count, t.tab]))
      .toEqual([["check", 2, "attention"], ["no_outcome", 7, "no_outcome"]]);
    // The car page offers one button, with no choice of VIN or M&M code (#1614).
    expect(attentionTasks({ no_value: 1, check: 0 }, NONE)[0].detail)
      .toBe("TransUnion has no current trade value for the car. Open the car and press Look up again.");
  });
});

function vm(extra = {}) {
  return {
    loading: false, listError: false, setSelectedId: jest.fn(), search: "", setSearch: jest.fn(), queueState: "live",
    setQueueState: jest.fn(), counts: { ...NONE, live: 18, attention: 5 }, countsReady: true, loadList: jest.fn(),
    exportCsv: jest.fn(), pages: { more: undefined, moreLabel: "Load more vehicles", onEnd: undefined },
    filtered: [car({}), car({ id: "b", reference: "TA-000017", tu_values_trade: null, attention: true, cover_count: 0, top_cover_zar: null })],
    ...extra,
  } as unknown as WebAdminDashboardVM;
}

describe("SubmissionsQueue", () => {
  test("shows the state tabs with counts and a row per car, and opens the car", async () => {
    const screenVm = vm();
    await render(<SubmissionsQueue screen={screenVm} />);
    expect(screen.getAllByText("Open for covers").length).toBe(2);  // the state tab and the column heading
    expect(screen.getByText("Needs attention")).toBeTruthy();
    expect(screen.getByText("18")).toBeTruthy();
    const row = within(screen.getByTestId("admin-row-a"));
    expect(row.getByText("Until 29 Dec")).toBeTruthy();
    expect(row.getByText("3 · R\u00a0655\u00a0000")).toBeTruthy();
    expect(row.getByText("R 658 200")).toBeTruthy();
    expect(row.getByText("In progress")).toBeTruthy();
    expect(within(screen.getByTestId("admin-row-b")).getByText("No TransUnion value")).toBeTruthy();
    expect(screen.getByTestId("admin-queue-showing").props.children).toBe("Showing 2 of 18");
    expect(screen.queryByText(/waiting for a price|price now|priced/i)).toBeNull();
    await fireEvent.press(screen.getByTestId("admin-row-a"));
    expect(screenVm.setSelectedId).toHaveBeenCalledWith("a");
    await fireEvent.press(screen.getByTestId("admin-filter-attention"));
    expect(screenVm.setQueueState).toHaveBeenCalledWith("attention");
  });

  test("a superseded trade value shows as no value, and partial counts are said to be partial", async () => {
    await render(<SubmissionsQueue screen={vm({ countsTruncated: true,
      filtered: [car({ tu_values_trade: 200000, tu_trade_current: null, attention: true })] })} />);
    const row = within(screen.getByTestId("admin-row-a"));
    expect(row.getByText("No TransUnion value")).toBeTruthy();
    expect(row.queryByText("R 200 000")).toBeNull();
    expect(screen.getByTestId("admin-queue-showing").props.children).toBe("Showing 1 of 18. Counts cover the newest 4,000 cars only.");
  });

  test("with older cars left out, an empty tab or search is never an all-clear (#1126 review)", async () => {
    await render(<SubmissionsQueue screen={vm({ filtered: [], queueState: "attention", countsTruncated: true })} />);
    expect(screen.getByTestId("admin-queue-empty").props.children)
      .toBe("Nothing needs attention. This covers the newest 4,000 cars only; older cars are not checked here.");
    await render(<SubmissionsQueue screen={vm({ filtered: [], search: "SADFA2AN1N1Z12345", countsTruncated: true })} />);
    expect(screen.getByTestId("admin-queue-empty").props.children)
      .toBe("No submissions match “SADFA2AN1N1Z12345” among the newest 4,000 cars; older cars are not searched.");
  });

  test("an empty tab says so in its own words, and a failed read offers a retry", async () => {
    await render(<SubmissionsQueue screen={vm({ filtered: [], queueState: "no_outcome" })} />);
    expect(screen.getByTestId("admin-queue-empty").props.children).toBe("Every car closed for covers has an outcome.");
    const failed = vm({ listError: true });
    await render(<SubmissionsQueue screen={failed} />);
    await fireEvent.press(screen.getByTestId("admin-queue-retry"));
    expect(failed.loadList).toHaveBeenCalled();
  });
});
