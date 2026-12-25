/**
 * What a listing says about its car (#1529): AutoTrader's exact matches load their owners, service history, last updated
 * and seller's note after the results are on screen, other adverts only when asked; WeBuyCars' condition comes with the
 * search. The popup's button is never inside the link that opens the advert.
 */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";

const mockApiFetch = jest.fn<(path: string) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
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

test("exact matches load in one request after the results, and the note opens in a popup", async () => {
  let release!: (v: unknown) => void;
  answer = () => new Promise((r) => { release = r; });
  serve([row(1), row(2), row(3, { match: null, similar: true })]);
  await render(<LiveListingsResults site="autotrader" {...props} />);
  expect(await screen.findAllByTestId("live-listings-row")).toHaveLength(2); // on screen while the details load
  expect(detailCalls()).toHaveLength(1);
  expect(asked(detailCalls()[0])).toEqual([link(1), link(2)]);
  expect(screen.queryByTestId("advert-note-open")).toBeNull();

  await act(async () => release({ status: "ok", adverts: { [link(1)]: told, [link(2)]: { ...told, owners: null, service: null, note: null, warnings: [] } } }));
  const [first, second] = screen.getAllByTestId("live-listings-row");
  for (const text of ["1", "Full franchise", "9 Dec 2026"]) expect(within(first).getByText(text)).toBeTruthy();
  expect(within(first).getByTestId("advert-warning")).toHaveTextContent("Stolen and recovered");
  expect(within(second).getAllByText("Not stated")).toHaveLength(2);
  expect(within(second).queryByTestId("advert-note-open")).toBeNull(); // no note, no button
  expect(within(second).queryByTestId("advert-warning")).toBeNull();
  expect(within(within(first).getByRole("link")).queryByTestId("advert-note-open")).toBeNull();

  await fireEvent.press(within(first).getByTestId("advert-note-open"));
  const popup = await screen.findByTestId("advert-sheet");
  expect(within(popup).getByText(told.note)).toBeTruthy();
  const browser = require("expo-web-browser");
  expect(browser.openBrowserAsync).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId("advert-sheet-open"));
  expect(browser.openBrowserAsync).toHaveBeenCalledWith(link(1));
  expect(detailCalls()).toHaveLength(1);
});

test("another trim loads only when asked, and a failed read can be tried again", async () => {
  answer = (p) => ({ status: "ok", adverts: Object.fromEntries(asked(p).map((u) => [u, null])) });
  serve([row(3, { match: null, similar: true })]);
  await render(<LiveListingsResults site="autotrader" {...props} />);
  await fireEvent.press(await screen.findByTestId("advert-details-load"));
  expect(await screen.findByText("This advert's details couldn't be loaded.")).toBeTruthy();
  answer = () => ({ status: "ok", adverts: { [link(3)]: told } });
  await fireEvent.press(screen.getByTestId("advert-details-retry"));
  expect(await screen.findByText("Full franchise")).toBeTruthy();
  expect(detailCalls()).toHaveLength(2);
});

test("at most ten adverts load by themselves", async () => {
  answer = (p) => ({ status: "ok", adverts: Object.fromEntries(asked(p).map((u) => [u, told])) });
  serve(Array.from({ length: 14 }, (_, i) => row(i + 1)));
  await render(<LiveListingsResults site="autotrader" {...props} />);
  await waitFor(() => expect(screen.getAllByTestId("advert-note-open")).toHaveLength(10));
  expect(detailCalls()).toHaveLength(1);
  expect(screen.getAllByTestId("advert-details-load")).toHaveLength(4);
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
  for (const text of ["3 of 5", "Complete, up to date", "2"]) expect(within(first).getByText(text)).toBeTruthy();
  expect(within(clean).getByText("None listed")).toBeTruthy();
  expect(within(none).queryByTestId("advert-facts")).toBeNull();
  await fireEvent.press(within(first).getByTestId("advert-condition-open"));
  const popup = await screen.findByTestId("advert-sheet");
  for (const text of ["Normal wear and tear", "Note", "Parking brake", "Repair or reupholstery required."]) expect(within(popup).getByText(text)).toBeTruthy();
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
});
