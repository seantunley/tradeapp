import React from "react";
import { StyleSheet } from "react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import { CoverDeadline, submittedTime } from "@/src/redesign/CoverList";
import { SubmissionsRedesign } from "@/src/redesign/submissions/SubmissionsRedesign";
import { card } from "@/src/redesign/submissions/board";

const mockPush = jest.fn();
const mockNext = jest.fn();
let mockDesk = false;
let mockLoading = false;
let mockEmpty = false;
const mockCards = [
  card({ id: "open", reference: "TA-1", year_registered: 2022, make_name: "Ford", model_name: "Ranger 2016 ON",
    derivative_name: "Ranger 2.0 Auto", mileage: 0, dealer_offer_zar: 231500, created_at: "2026-12-12T07:14:00Z", feed_until: "2026-12-12T09:48:00Z",
    can_place_cover: true, cover_count: 1, top_cover_zar: 250000, value_estimate: { trade: 244000 } }),
  card({ id: "busy", reference: "TA-2", top_cover_zar: 220000, can_place_cover: true,
    created_at: "2026-12-11T07:14:00Z", cover_count: 2, feed_until: "2026-12-12T10:00:00Z" }),
  card({ id: "sold", reference: "TA-3", created_at: "2026-12-10T07:14:00Z", deal: { done: true, sale_price_zar: 225000 } }),
  card({ id: "lost", reference: "TA-4", created_at: "2026-12-09T07:14:00Z", deal: { done: false } }),
];
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk, nativeApp: () => false }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("@/src/utils/useScreenPerformance", () => ({ useScreenPerformance: () => {} }));
const mockSelects: Record<string, any> = {};
jest.mock("@/src/redesign/give/SelectBox", () => ({ SelectBox: (props: any) => { mockSelects[props.testID] = props; return null; } }));
jest.mock("@/src/redesign/useScopeKey", () => ({ useScopeKey: () => "u" }));
jest.mock("@/src/redesign/submissions/useBoard", () => ({
  useBoard: (filter: string, sort?: { key: string; dir: number }) => {
    if (mockLoading) return { cards: [], hasData: false, loading: true, q: "" };
    if (mockEmpty) return { cards: [], hasData: true, q: "", total: 0, offset: 0, limit: 40, facets: { all: 5, progress: 0, done: 0, nodeal: 0, check: 0 } };
    const cards = mockCards.filter(c => filter === "all" || c.status === filter);
    if (sort?.key === "top") cards.sort((a, b) => ((a.topValue ?? 0) - (b.topValue ?? 0)) * sort.dir);
    if (sort?.key === "covers") cards.sort((a, b) => (a.covers - b.covers) * sort.dir);
    return { cards, hasData: true, q: "", facets: { all: 4, progress: 2, done: 1, nodeal: 1, check: 0 }, total: 100, offset: 0, limit: 40, more: mockNext };
  },
}));

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-12T08:00:00Z"));
  mockPush.mockClear();
  mockLoading = false;
  mockEmpty = false;
});
afterEach(() => { jest.useRealTimers(); });

/** The dropdown is a browser select on the web, which this renderer cannot draw: read and use it by its props. */
const status = () => mockSelects["subs-status"];
const statusChoices = () => [status().label, ...status().options.map((o: { label: string }) => o.label)];
const choose = (key: string | null) => act(async () => { status().onChange(key); });

describe("Dealer vehicle lists", () => {
  it("counts the cars once they are here", async () => {
    mockDesk = true;
    mockLoading = true;
    const view = await render(<SubmissionsRedesign />);
    expect(statusChoices()).toEqual(["In progress", "Deal done", "No deal"]);
    mockLoading = false;
    await view.rerender(<SubmissionsRedesign />);
    expect(statusChoices()).toEqual(["In progress · 2", "Deal done · 1", "No deal · 1"]);
  });

  it("keeps the phone dropdown and the first card in place while totals arrive", async () => {
    mockDesk = false;
    mockLoading = true;
    const view = await render(<SubmissionsRedesign />);
    expect(status()).toMatchObject({ label: "In progress", value: null });
    expect(screen.getByTestId("subs-pending")).toBeTruthy();
    expect(screen.queryByText("Loading your valuations…")).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
    mockLoading = false;
    await view.rerender(<SubmissionsRedesign />);
    expect(screen.queryByTestId("subs-pending")).toBeNull();
    expect(status().label).toBe("In progress · 2");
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
    expect(screen.getByTestId("subs-sort-direction")).toHaveTextContent("Descending"); // newest first, said beside the one sort control
    expect(StyleSheet.flatten(screen.getByTestId("subs-table-head-top").props.style).alignItems).toBe("flex-end");
    const highest = within(screen.getByTestId("subs-table-sort-top")).getByText("Highest cover");
    expect(StyleSheet.flatten(highest.props.style).textAlign).toBe("right");
    const open = within(screen.getByTestId("subs-table-row-open"));
    for (const label of ["2022 Ford Ranger", "2.0 Auto", "0 km · TA-1", "12 Dec 09:14", "Estimate", "1h 48m left"]) {
      expect(open.getByText(label)).toBeTruthy();
    }
    expect(screen.getByTestId("subs-table-head-submitted").props["aria-sort"]).toBe("descending");
    await fireEvent.press(screen.getByTestId("subs-table-sort-top"));
    expect(screen.getByTestId("subs-table-head-top").props["aria-sort"]).toBe("ascending");
    expect(screen.getAllByTestId(/^subs-table-row-/)[0].props.testID).toBe("subs-table-row-busy");
    expect(screen.getByText("R 220 000")).toBeTruthy();
    await fireEvent.press(open.getByText("Open"));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/vehicle/open");
  });

  it("offers Edit beside Open on a car still in progress, opening it in Submit to save as a new version (#1117)", async () => {
    mockDesk = true;
    await render(<SubmissionsRedesign />);
    expect(screen.getByTestId("subs-edit-busy")).toBeTruthy();
    const edit = screen.getByTestId("subs-edit-open");
    expect(edit.props.accessibilityLabel).toBe("Edit 2022 Ford Ranger 2.0 Auto");
    await fireEvent.press(edit);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/submit?resubmit_from=open");
  });

  it("offers the same Edit on the grid's cards, beside the card's own button (#1616)", async () => {
    mockDesk = true;
    await render(<SubmissionsRedesign />);
    await fireEvent.press(screen.getByTestId("vehicle-layout-grid"));
    expect(within(screen.getByTestId("subs-block-open")).queryByTestId("subs-edit-open")).toBeNull(); // never a button in a button
    await fireEvent.press(screen.getByTestId("subs-edit-open"));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/submit?resubmit_from=open");
    await fireEvent.press(screen.getByTestId("vehicle-layout-list")); // the layout is remembered
  });

  it("shows a sort indicator on every data heading and reverses the row order on a second press", async () => {
    mockDesk = true;
    await render(<SubmissionsRedesign />);
    for (const key of ["car", "submitted", "source", "covers", "top", "feed"]) {
      const button = screen.getByTestId(`subs-table-sort-${key}`);
      expect(within(button).getByTestId(`subs-table-head-${key}-indicator`, { includeHiddenElements: true })).toBeTruthy();
    }
    expect(screen.queryByTestId("subs-table-sort-open")).toBeNull();
    const sort = screen.getByTestId("subs-table-sort-covers");
    const order = () => screen.getAllByTestId(/^subs-table-row-/).map(row => row.props.testID);
    await fireEvent.press(sort);
    expect(screen.getByTestId("subs-table-head-submitted").props["aria-sort"]).toBe("none");
    expect(screen.getByTestId("subs-table-head-covers").props["aria-sort"]).toBe("ascending");
    expect(order()).toEqual(["subs-table-row-open", "subs-table-row-busy"]);
    await fireEvent.press(sort);
    expect(screen.getByTestId("subs-table-head-covers").props["aria-sort"]).toBe("descending");
    expect(order()).toEqual(["subs-table-row-busy", "subs-table-row-open"]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("shares extra desktop width across the columns without stretching the action", async () => {
    mockDesk = true;
    await render(<SubmissionsRedesign />);
    const heading = (key: string) => StyleSheet.flatten(screen.getByTestId(`subs-table-head-${key}`).props.style);
    expect(heading("open").width).toBeGreaterThan(0);
    expect(heading("open").flex).toBeUndefined();
    for (const key of ["car", "submitted", "source", "covers", "top", "feed"]) {
      expect(heading(key).flex).toBeGreaterThan(0);
      expect(heading(key).minWidth).toBeGreaterThan(0);
    }
  });

  it.each([true, false])("opens on the cars in progress, with Deal done and No deal a choice away (desktop: %s, #1606)", async (desk) => {
    mockDesk = desk;
    await render(<SubmissionsRedesign />);
    const shown = () => screen.getAllByTestId(desk ? /^subs-table-row-/ : /^subs-row-/).map(r => r.props.testID.replace(/^subs-(table-)?row-/, "")).sort();
    expect(shown()).toEqual(["busy", "open"]);
    await choose("done");
    expect(shown()).toEqual(["sold"]);
    if (desk) expect(screen.getByText("Cars you’ve sent for cover with a deal done.")).toBeTruthy();
    await choose("nodeal");
    expect(shown()).toEqual(["lost"]);
    await choose(null);
    expect(shown()).toEqual(["busy", "open"]);
  });

  it("says where older finished cars are when a choice is empty", async () => {
    mockDesk = true;
    mockEmpty = true;
    await render(<SubmissionsRedesign />);
    expect(screen.getByText(/No valuations in progress/)).toBeTruthy();
    await choose("done");
    expect(screen.getByText("No recent deals done. Older ones are in Valuation History.")).toBeTruthy();
  });

  it("the phone card names the figure, the reference and the time left", async () => {
    mockDesk = false;
    await render(<SubmissionsRedesign />);
    const open = within(screen.getByTestId("subs-row-open"));
    // The owner's layout (#1590): My offer at the top, Highest cover below it, and no word for where the value came from.
    expect(open.getByLabelText("My offer R 231 500")).toBeTruthy();
    expect(open.getByText("Highest cover R 250 000 · 1 cover")).toBeTruthy();
    expect(open.queryByText(/Estimate|TransUnion/)).toBeNull();
    expect(open.getByLabelText("Open for covers, 1h 48m left")).toBeTruthy();
    expect(card({ deal: { dealer_offer_zar: 180000 } }).amount).toBe("R 180 000");
    expect(card({ deal: { done: true, sale_price_zar: 225000 } })).toMatchObject({ amountLabel: "Sold for", amount: "R 225 000" });
    expect(card({ status: "priced", open_cover_count: 0, cover_count: 3 }).covers).toBe(0);
    expect(card({ status: "priced", open_cover_count: 1, cover_count: 3 }).covers).toBe(1);
    expect(card({ deal: { done: false }, open_cover_count: 0, cover_count: 3 }).covers).toBe(3);
    const busy = within(screen.getByTestId("subs-row-busy"));
    expect(busy.getByText("TA-2")).toBeTruthy();
    expect(busy.getByLabelText("My offer —")).toBeTruthy();
    await fireEvent.press(busy.getByText("Open"));
    expect(mockPush).toHaveBeenCalledWith("/vehicle/busy");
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
