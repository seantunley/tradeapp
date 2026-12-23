import React from "react";
import { StyleSheet } from "react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, within } from "@testing-library/react-native";

import { CoverDeadline, submittedTime } from "@/src/redesign/CoverList";
import { SubmissionsRedesign } from "@/src/redesign/submissions/SubmissionsRedesign";
import { card } from "@/src/redesign/submissions/board";

const mockPush = jest.fn();
const mockNext = jest.fn();
let mockDesk = false;
let mockLoading = false;
const mockCards = [
  card({ id: "open", reference: "TA-1", year_registered: 2022, make_name: "Ford", model_name: "Ranger 2016 ON",
    derivative_name: "Ranger 2.0 Auto", mileage: 0, created_at: "2026-12-12T07:14:00Z", feed_until: "2026-12-12T09:48:00Z",
    can_place_cover: true, cover_count: 1, top_cover_zar: 250000, value_estimate: { trade: 244000 } }),
  card({ id: "sold", reference: "TA-2", deal: { done: true, sale_price_zar: 215000 }, highest_cover_zar: 220000,
    created_at: "2026-12-11T07:14:00Z", cover_count: 2, feed_until: "2026-12-12T10:00:00Z" }),
];
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk, nativeApp: () => false }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("@/src/utils/useScreenPerformance", () => ({ useScreenPerformance: () => {} }));
jest.mock("@/src/redesign/useScopeKey", () => ({ useScopeKey: () => "u" }));
jest.mock("@/src/redesign/submissions/useBoard", () => ({
  useBoard: (filter: string, sort?: { key: string; dir: number }) => {
    if (mockLoading) return { cards: [], hasData: false, loading: true, q: "" };
    const cards = mockCards.filter(c => filter === "all" || c.status === filter);
    if (sort?.key === "top") cards.sort((a, b) => ((a.topValue ?? 0) - (b.topValue ?? 0)) * sort.dir);
    if (sort?.key === "covers") cards.sort((a, b) => (a.covers - b.covers) * sort.dir);
    return { cards, hasData: true, q: "", total: 100, offset: 0, limit: 40, more: mockNext };
  },
}));

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-12T08:00:00Z"));
  mockPush.mockClear();
  mockLoading = false;
});
afterEach(() => { jest.useRealTimers(); });

describe("Dealer vehicle lists", () => {
  it("reserves the desktop count slots before data, including for empty filters", async () => {
    mockDesk = true;
    mockLoading = true;
    const view = await render(<SubmissionsRedesign />);
    const slots = () => ["all", "progress", "done", "nodeal"].map(key => {
      const chip = within(screen.getByTestId("subs-f-" + key));
      const texts = chip.getAllByText(/.*/);
      return texts.map(t => [t.props.children, StyleSheet.flatten(t.props.style).minWidth]);
    });
    const before = slots();
    expect(before.map(row => row[1])).toEqual(Array(4).fill(["", 54]));
    mockLoading = false;
    await view.rerender(<SubmissionsRedesign />);
    const after = slots();
    expect(after.map(row => row[0])).toEqual(before.map(row => row[0]));
    expect(after.map(row => row[1])).toEqual([["· 1", 54], ["· 1", 54], ["· 0", 54], ["· 0", 54]]);
  });

  it("keeps phone filter labels and the first card in place while totals arrive", async () => {
    mockDesk = false;
    mockLoading = true;
    const view = await render(<SubmissionsRedesign />);
    const alignment = () => ["all", "progress", "done", "nodeal"].map(key =>
      StyleSheet.flatten(screen.getByTestId("subs-f-" + key).props.style).justifyContent);
    expect(alignment()).toEqual(Array(4).fill("space-between"));
    expect(screen.getByTestId("subs-pending")).toBeTruthy();
    expect(screen.queryByText("Loading your valuations…")).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
    mockLoading = false;
    await view.rerender(<SubmissionsRedesign />);
    expect(alignment()).toEqual(Array(4).fill("space-between"));
    expect(screen.queryByTestId("subs-pending")).toBeNull();
    expect(within(screen.getByTestId("subs-f-progress")).getByText("1")).toBeTruthy();
    expect(screen.getByTestId("subs-row-open")).toBeTruthy();
  });

  it.each([true, false])("shows page controls on either layout (desktop: %s)", async desk => {
    mockDesk = desk;
    mockNext.mockClear();
    await render(<SubmissionsRedesign />);
    expect(screen.getByText("1–40 of 100")).toBeTruthy();
    expect(screen.getByTestId("subs-previous")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("subs-more"));
    expect(mockNext).toHaveBeenCalledTimes(1);
  });

  it("keeps the vehicle, source, covers, deadline and status in sortable desktop columns", async () => {
    mockDesk = true;
    await render(<SubmissionsRedesign />);
    await fireEvent.press(screen.getByTestId("subs-f-all"));
    expect(screen.queryByTestId("subs-sort-direction")).toBeNull();
    expect(StyleSheet.flatten(screen.getByTestId("subs-table-head-top").props.style).alignItems).toBe("flex-end");
    const highest = within(screen.getByTestId("subs-table-sort-top")).getByText("Highest cover");
    expect(StyleSheet.flatten(highest.props.style).textAlign).toBe("right");
    const open = within(screen.getByTestId("subs-table-row-open"));
    for (const label of ["2022 Ford Ranger", "2.0 Auto", "0 km · TA-1", "12 Dec 09:14", "Estimate", "1h 48m left", "In Progress"]) {
      expect(open.getByText(label)).toBeTruthy();
    }
    expect(screen.getByTestId("subs-table-head-submitted").props["aria-sort"]).toBe("descending");
    await fireEvent.press(screen.getByTestId("subs-table-sort-top"));
    expect(screen.getByTestId("subs-table-head-top").props["aria-sort"]).toBe("ascending");
    expect(screen.getAllByTestId(/^subs-table-row-/)[0].props.testID).toBe("subs-table-row-sold");
    expect(screen.getByText("R 220 000")).toBeTruthy();
    await fireEvent.press(open.getByText("Open"));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/vehicle/open");
  });

  it("offers Edit beside Open only on a car still in progress, opening it in Submit to save as a new version (#1117)", async () => {
    mockDesk = true;
    await render(<SubmissionsRedesign />);
    await fireEvent.press(screen.getByTestId("subs-f-all"));
    expect(screen.queryByTestId("subs-edit-sold")).toBeNull();
    const edit = screen.getByTestId("subs-edit-open");
    expect(edit.props.accessibilityLabel).toBe("Edit 2022 Ford Ranger 2.0 Auto");
    await fireEvent.press(edit);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/submit?resubmit_from=open");
  });

  it("shows a sort indicator on every data heading and reverses the row order on a second press", async () => {
    mockDesk = true;
    await render(<SubmissionsRedesign />);
    for (const key of ["car", "submitted", "source", "covers", "top", "feed", "status"]) {
      const button = screen.getByTestId(`subs-table-sort-${key}`);
      expect(within(button).getByTestId(`subs-table-head-${key}-indicator`, { includeHiddenElements: true })).toBeTruthy();
    }
    expect(screen.queryByTestId("subs-table-sort-open")).toBeNull();
    await fireEvent.press(screen.getByTestId("subs-f-all"));
    const sort = screen.getByTestId("subs-table-sort-covers");
    const order = () => screen.getAllByTestId(/^subs-table-row-/).map(row => row.props.testID);
    await fireEvent.press(sort);
    expect(screen.getByTestId("subs-table-head-submitted").props["aria-sort"]).toBe("none");
    expect(screen.getByTestId("subs-table-head-covers").props["aria-sort"]).toBe("ascending");
    expect(order()).toEqual(["subs-table-row-open", "subs-table-row-sold"]);
    await fireEvent.press(sort);
    expect(screen.getByTestId("subs-table-head-covers").props["aria-sort"]).toBe("descending");
    expect(order()).toEqual(["subs-table-row-sold", "subs-table-row-open"]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("shares extra desktop width across the data columns without stretching the vehicle or action", async () => {
    mockDesk = true;
    await render(<SubmissionsRedesign />);
    const heading = (key: string) => StyleSheet.flatten(screen.getByTestId(`subs-table-head-${key}`).props.style);
    for (const key of ["car", "open"]) {
      expect(heading(key).width).toBeGreaterThan(0);
      expect(heading(key).flex).toBeUndefined();
    }
    for (const key of ["submitted", "source", "covers", "top", "feed", "status"]) {
      expect(heading(key).flex).toBeGreaterThan(0);
      expect(heading(key).minWidth).toBeGreaterThan(0);
    }
  });

  it.each([true, false])("opens on In Progress and keeps decided cars one chip away (desktop: %s)", async (desk) => {
    mockDesk = desk;
    await render(<SubmissionsRedesign />);
    const rows = () => screen.queryAllByTestId(desk ? /^subs-table-row-/ : /^subs-row-/).map(row => row.props.testID);
    expect(rows()).toEqual([desk ? "subs-table-row-open" : "subs-row-open"]);
    await fireEvent.press(screen.getByTestId("subs-f-done"));
    expect(rows()).toEqual([desk ? "subs-table-row-sold" : "subs-row-sold"]);
    await fireEvent.press(screen.getByTestId("subs-f-all"));
    expect(rows()).toHaveLength(2);
  });

  it("retains the phone sale figure, fallback reference and off-feed state on a closed deal", async () => {
    mockDesk = false;
    await render(<SubmissionsRedesign />);
    await fireEvent.press(screen.getByTestId("subs-f-all"));
    const sold = within(screen.getByTestId("subs-row-sold"));
    for (const label of ["TA-2", "Deal Done", "Covers closed", "R 215 000", "2 covers"]) expect(sold.getByText(label)).toBeTruthy();
    expect(sold.getByText("Sold for")).toBeTruthy();
    expect(sold.getByLabelText("Sold for R 215 000")).toBeTruthy();
    const open = within(screen.getByTestId("subs-row-open"));
    expect(open.getByText("Estimate · 1 cover")).toBeTruthy();
    expect(open.getByText("Highest cover")).toBeTruthy();
    expect(open.getByLabelText("Highest cover R 250 000")).toBeTruthy();
    expect(open.getByLabelText("Open for covers, 1h 48m left")).toBeTruthy();
    expect(card({ deal: { done: true }, highest_cover_zar: 225000 }).amountLabel).toBe("Highest cover");
    expect(card({ status: "priced", open_cover_count: 0, cover_count: 3 }).covers).toBe(0);
    expect(card({ status: "priced", open_cover_count: 1, cover_count: 3 }).covers).toBe(1);
    expect(card({ deal: { done: false }, open_cover_count: 0, cover_count: 3 }).covers).toBe(3);
    await fireEvent.press(sold.getByText("Open"));
    expect(mockPush).toHaveBeenCalledWith("/vehicle/sold");
  });

  it("uses SAST across year boundaries and honours an early feed closure", async () => {
    expect(submittedTime("2025-12-31T23:30:00Z")).toBe("1 Jan 01:30");
    expect(submittedTime("2025-12-31T21:30:00Z")).toBe("31 Dec 2025");
    expect(submittedTime(null)).toBe("—");
    const props = { now: Date.now(), until: Date.now() + 6 * 3600000 };
    const view = await render(<CoverDeadline {...props} />);
    expect(screen.getByText("6h left")).toBeTruthy();
    await view.rerender(<CoverDeadline {...props} ended />);
    expect(screen.getByText("Covers closed")).toBeTruthy();
  });
});
