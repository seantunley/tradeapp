/**
 * What a listing says about its car, on its card (#1529, #1540): AutoTrader's owners, service history and last updated load
 * a few adverts ahead of the scroll, each shown as soon as it is in; WeBuyCars' condition comes with the search. Only the
 * seller's note and the roadworthy issues open in a popup, from a button that is never inside the link to the advert.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { Platform } from "react-native";

type Options = { signal: AbortSignal };
const mockApiFetch = jest.fn<(path: string, options: Options) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options: Options) => mockApiFetch(path, options) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const { LiveListingsResults } = require("@/src/components/vehicle/LiveListingsResults");
const props = { make: "FORD", model: "RANGER", derivative: "3.0 Raptor", year: 2023, colors: {} };
const link = (n: number) => `https://www.autotrader.co.za/car-for-sale/ford/ranger/raptor/${n}`;
const row = (n: number, extra = {}) => ({
  year: 2023, variant: `Raptor ${n}`, price: 700000 + n, mileage_km: 40000, colour: null, location: "Durban", url: link(n), exact: true,
  photo: null, transmission: "Automatic", fuel: "Petrol", body: null, seller: "A Motors", note: null, match: "exact", unconfirmed: [], ...extra,
});
const search = (listings: unknown[]) => ({ status: "ok", site: "x", search_url: "", total_on_site: listings.length, listings });
const told = { owners: 1, service: "Full franchise", updated: "2026-12-09", note: "Stolen and recovered.\nCash only", warnings: ["Stolen and recovered"] };
const detailCalls = () => mockApiFetch.mock.calls.map(([p]) => p).filter((p) => p.startsWith("/api/live-listings/details?"));
/** The adverts asked for in a details request, in order. */
const asked = (path: string) => new URLSearchParams(path.split("?")[1]).getAll("advert");

let answer: (path: string) => unknown;
beforeEach(() => {
  mockApiFetch.mockReset();
  require("expo-web-browser").openBrowserAsync.mockClear();
});
const serve = (listings: unknown[]) =>
  mockApiFetch.mockImplementation(async (p) => (p.startsWith("/api/live-listings/details?") ? answer(p) : search(listings)));

const all = (p: string, d: unknown = told) => ({ status: "ok", adverts: Object.fromEntries(asked(p).map((u) => [u, d])) });
const similar = { match: null, similar: true };
const os = Platform.OS;
afterEach(() => { Platform.OS = os; delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver; });

test("every card shows its details without a press, similar trims too, and only the note opens in a popup", async () => {
  let release!: (v: unknown) => void;
  answer = () => new Promise((r) => { release = r; });
  serve([row(1), row(2), row(3, similar)]);
  await render(<LiveListingsResults site="autotrader" {...props} />);
  expect(await screen.findAllByTestId("live-listings-row")).toHaveLength(2); // on screen while the details load
  await waitFor(() => expect(detailCalls()).toHaveLength(1));
  expect(asked(detailCalls()[0])).toEqual([link(1), link(2), link(3)]);
  expect(screen.queryByTestId("advert-note-open")).toBeNull();

  await act(async () => release({ status: "ok", adverts: { [link(1)]: told, [link(2)]: { ...told, owners: null, service: null, note: null, warnings: [] }, [link(3)]: told } }));
  const [first, second] = screen.getAllByTestId("live-listings-row");
  for (const text of ["1", "Full franchise", "9 Dec 2026"]) {
    expect(within(first).getByText(text)).toBeTruthy();
    expect(within(screen.getByTestId("live-listings-similar-row")).getByText(text)).toBeTruthy();
  }
  expect(within(first).getByTestId("advert-warning")).toHaveTextContent("Stolen and recovered");
  expect(within(second).getAllByText("Not stated")).toHaveLength(2);
  expect(within(second).queryByTestId("advert-note-open")).toBeNull(); // no note, no button
  expect(within(second).queryByTestId("advert-warning")).toBeNull();
  expect(within(within(first).getByRole("link")).queryByTestId("advert-note-open")).toBeNull();

  await fireEvent.press(within(first).getByTestId("advert-note-open"));
  const popup = await screen.findByTestId("advert-sheet");
  expect(within(popup).getByText(told.note)).toBeTruthy();
  expect(within(popup).queryByText("Previous owners")).toBeNull(); // on the card, not here again
  const browser = require("expo-web-browser");
  expect(browser.openBrowserAsync).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId("advert-sheet-open"));
  expect(browser.openBrowserAsync).toHaveBeenCalledWith(link(1));
  expect(detailCalls()).toHaveLength(1);
});

test("a Cars.co.za card shows its condition and roadworthy from the list itself, and the note behind a tap", async () => {
  const cars = (n: number, advert: object) => ({ ...row(n), url: `https://www.cars.co.za/for-sale/used/2023-Ford-Ranger/${n}/`, advert });
  serve([cars(1, { condition: "Excellent", roadworthy: true, note: "Stolen and recovered, drives well", warnings: ["Stolen and recovered"] }),
    cars(2, { condition: null, roadworthy: false, note: null, warnings: [] })]);
  await render(<LiveListingsResults site="carscoza" {...props} />);
  const [first, second] = await screen.findAllByTestId("live-listings-row");
  for (const text of ["Condition", "Excellent", "Roadworthy", "Yes"]) expect(within(first).getByText(text)).toBeTruthy();
  expect(within(first).getByTestId("advert-warning")).toHaveTextContent("Stolen and recovered");
  expect(within(second).getByText("Not stated")).toBeTruthy();
  expect(within(second).getByText("No")).toBeTruthy();
  expect(within(second).queryByTestId("advert-note-open")).toBeNull();
  await fireEvent.press(within(first).getByTestId("advert-note-open"));
  const popup = await screen.findByTestId("advert-sheet");
  expect(within(popup).getByText("Stolen and recovered, drives well")).toBeTruthy();
  expect(within(popup).getByText(/Written by the seller on Cars.co.za/)).toBeTruthy();
  expect(detailCalls()).toHaveLength(0); // the list already carries it
});

test("an advert shows as soon as it is in, and only the others are asked for again", async () => {
  let release!: (v: unknown) => void;
  answer = (p) => (p.endsWith("&poll=1") ? new Promise((r) => { release = r; })
    : { status: "pending", retry_after_ms: 0, adverts: { [link(2)]: told } });
  serve([row(1), row(2), row(3)]);
  await render(<LiveListingsResults site="autotrader" {...props} />);
  await waitFor(() => expect(screen.getAllByText("Full franchise")).toHaveLength(1));
  await waitFor(() => expect(detailCalls()).toHaveLength(2)); // at once, not after the wait for a search
  expect(asked(detailCalls()[1])).toEqual([link(1), link(3)]);
  await act(async () => release(all(detailCalls()[1])));
  expect(screen.getAllByText("Full franchise")).toHaveLength(3);
  expect(detailCalls()).toHaveLength(2);
});

test("a few adverts load ahead of the scroll, and the rest wait for it", async () => {
  Platform.OS = "web";
  const seen: ((on: boolean) => void)[] = [];
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    constructor(call: (entries: { isIntersecting: boolean }[]) => void) { seen.push((on) => call([{ isIntersecting: on }])); }
    observe() {}
    disconnect() {}
  };
  jest.useFakeTimers();
  try {
    answer = (p) => all(p);
    serve(Array.from({ length: 14 }, (_, i) => row(i + 1)));
    await render(<LiveListingsResults site="autotrader" {...props} />);
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    const scrollTo = async (n: number) => { await act(async () => seen[n - 1](true)); await pass(300); };
    const cards = (p: string) => asked(p).map((u) => Number(u.split("/").pop()));
    await pass(1000);
    expect(detailCalls().map(cards)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8]]);
    await scrollTo(5); // the next three are in hand
    expect(detailCalls()).toHaveLength(1);
    await act(async () => seen[12](true)); // flicked past
    await pass(100);
    await act(async () => seen[12](false));
    await pass(1000);
    expect(detailCalls()).toHaveLength(1);
    await scrollTo(6);
    expect(detailCalls().slice(1).map(cards)).toEqual([[9, 10, 11, 12, 13]]);
  } finally {
    jest.useRealTimers();
  }
});

test("without IntersectionObserver a list left alone stays at its first eight, and scrolling loads further cards", async () => {
  Platform.OS = "web";
  const { Scroller } = require("@/src/redesign/ScrollRegion");
  const native = require("@react-native/jest-preset/jest/MockNativeMethods").default as { measureInWindow: jest.Mock };
  const ROW = 420; // in the test window, as tall as a card is on a phone
  const views: unknown[] = []; // the cards' details, in the order they are drawn
  let scrolled = 0;
  native.measureInWindow.mockImplementation(function (this: unknown, answer: any) {
    if (!views.includes(this)) views.push(this);
    answer(0, views.indexOf(this) * ROW - scrolled, 100, 60);
  });
  jest.useFakeTimers();
  try {
    answer = (p) => all(p);
    serve(Array.from({ length: 75 }, (_, i) => row(i + 1)));
    await render(<Scroller testID="list"><LiveListingsResults site="autotrader" {...props} /></Scroller>);
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    const cards = () => detailCalls().flatMap((p) => asked(p).map((u) => Number(u.split("/").pop())));
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    await pass(5000);
    expect(screen.getAllByTestId("live-listings-row")).toHaveLength(75);
    expect(cards()).toEqual(upTo(8));
    scrolled = 4 * ROW;
    await act(async () => { fireEvent.scroll(screen.getByTestId("list"), { nativeEvent: { contentOffset: { y: scrolled }, layoutMeasurement: { height: 700 }, contentSize: { height: 75 * ROW } } }); });
    await pass(5000);
    expect(cards().length).toBeGreaterThan(8);
    expect(cards()).toEqual(upTo(cards().length)); // the next ones down, none twice
    expect(cards().length).toBeLessThanOrEqual(24);
  } finally {
    jest.useRealTimers();
    native.measureInWindow.mockReset();
  }
});

test("adverts that couldn't be read say so, and one press tries them all again", async () => {
  answer = (p) => all(p, null);
  serve([row(1, similar), row(2, similar)]);
  await render(<LiveListingsResults site="autotrader" {...props} />);
  await waitFor(() => expect(screen.getAllByText("This advert's details couldn't be loaded.")).toHaveLength(2));
  expect(detailCalls()).toHaveLength(1); // never by itself
  answer = (p) => all(p);
  await fireEvent.press(screen.getAllByTestId("advert-details-retry")[0]);
  await waitFor(() => expect(screen.getAllByText("Full franchise")).toHaveLength(2));
  expect(detailCalls()).toHaveLength(2);
});

test("a request that runs out of time stops only itself: its adverts can be tried again and the others still load", async () => {
  jest.useFakeTimers();
  try {
    const waiting: { path: string; release: (v: unknown) => void }[] = [];
    answer = (path) => new Promise((release) => { waiting.push({ path, release }); });
    serve(Array.from({ length: 10 }, (_, i) => row(i + 1)));
    const view = await render(<LiveListingsResults site="autotrader" {...props} />);
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    const signal = (i: number) => mockApiFetch.mock.calls.filter(([p]) => p.startsWith("/api/live-listings/details?"))[i][1].signal;
    await pass(1000); // the first eight with the results, the last two once their cards are on screen
    expect(waiting.map((w) => asked(w.path).length)).toEqual([8, 2]);
    await pass(99_100); // the first has had its 100 seconds, the second not quite
    expect([signal(0).aborted, signal(1).aborted]).toEqual([true, false]);
    expect(screen.getAllByTestId("advert-details-retry")).toHaveLength(8);

    await act(async () => waiting[1].release(all(waiting[1].path)));
    expect(screen.getAllByText("Full franchise")).toHaveLength(2);
    await fireEvent.press(screen.getAllByTestId("advert-details-retry")[0]);
    await pass(100);
    expect(asked(waiting[2].path)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map(link));
    await view.unmount(); // whatever still runs stops with the screen
    expect(signal(2).aborted).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

test("WeBuyCars' condition needs no request of its own", async () => {
  const condition = {
    grade: 3, wear: "Normal wear and tear", category: "Note", service: "Complete, up to date", serviced_on: "2026-03-23", serviced_km: 181752,
    issues: [{ name: "Parking brake", note: null }, { name: "Seats", note: "Repair or reupholstery required." }], issue_count: 2,
  };
  const url = "https://www.webuycars.co.za/car-for-sale/Ford/Ranger/9TEST0001";
  serve([row(1, { url, condition }), row(2, { url: url + "2", condition: { ...condition, issues: [], issue_count: 0 } }), row(3, { url: url + "3" })]);
  await render(<LiveListingsResults site="webuycars" {...props} />);
  const [first, clean, none] = await screen.findAllByTestId("live-listings-row");
  for (const text of ["3 of 5", "Note", "Complete, up to date", "Normal wear and tear"]) expect(within(first).getByText(text)).toBeTruthy();
  expect(within(first).getByText(/^23 Mar 2026 at 181.752 km$/)).toBeTruthy();
  expect(within(clean).getByText("None listed")).toBeTruthy();
  expect(within(clean).queryByTestId("advert-issues-open")).toBeNull();
  expect(within(none).queryByTestId("advert-facts")).toBeNull();
  expect(within(first).getByText("Roadworthy issues (2)")).toBeTruthy();
  await fireEvent.press(within(first).getByTestId("advert-issues-open"));
  const popup = await screen.findByTestId("advert-sheet");
  for (const text of ["Parking brake", "Seats", "Repair or reupholstery required."]) expect(within(popup).getByText(text)).toBeTruthy();
  expect(within(popup).queryByText("Normal wear and tear")).toBeNull();
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
});
