/** Few adverts for the car's year: its own year shows first and at once, the years beside it follow, outside the figures
 *  (#1603). The AutoTrader dealer rating is each person's own setting in their Profile (#1604). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

const mockApiFetch = jest.fn<(path: string, options?: { method?: string; body?: string }) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const { LiveListingsResults } = require("@/src/components/vehicle/LiveListingsResults");
const { ListingRating } = require("@/src/redesign/profile/ListingRating");
const { useMarket } = require("@/src/redesign/vehicle/useMarket");

const row = (year: number, price: number, match: "exact" | null = "exact") => ({
  year, variant: "1.4TSI Life", price, mileage_km: 40000, colour: null, location: "Durban",
  url: `https://www.autotrader.co.za/car-for-sale/vw/tiguan/x/${price}`, exact: !!match, match, similar: !match, unconfirmed: [],
  photo: null, transmission: "Automatic", fuel: "Petrol", body: null, seller: "A Motors", note: null,
  trim: "Life", trim_key: "life", generation: null,
});
const answer = (from: number, to: number, listings: unknown[], total: number, rating = 3) => ({
  status: "ok", search_url: "https://www.autotrader.co.za/cars-for-sale/volkswagen/tiguan-allspace", total_on_site: total,
  criteria: { year_from: from, year_to: to, fuel: "Petrol", transmission: "Automatic", rating }, listings,
  car: { trim: "Life", trim_key: "life", generation: null }, fetched_at: 1, nearby: to > from,
});
const own = [row(2023, 500000)];
const props = { site: "autotrader", make: "VOLKSWAGEN", model: "TIGUAN / TAYRON", derivative: "TIGUAN ALLSPACE 1.4 TSI LIFE DSG",
  year: 2022, yearTo: 2025, carYear: 2023, colors: {} };
const listingCalls = () => mockApiFetch.mock.calls.filter(([path]) => path.startsWith("/api/live-listings?"));

beforeEach(() => { mockApiFetch.mockReset(); });

test("the own year is on screen while the other years are still coming, then they follow it", async () => {
  jest.useFakeTimers();
  try {
    let calls = 0;
    mockApiFetch.mockImplementation(async (path) => {
      if (!path.startsWith("/api/live-listings?")) return { adverts: {} };
      return calls++ ? answer(2021, 2024, [...own, row(2022, 400000, null), row(2024, 600000)], 43)
        : { ...answer(2023, 2023, own, 7), status: "pending", retry_after_ms: 1250 };
    });
    await render(<LiveListingsResults {...props} />);
    expect(screen.getByText("2023 Volkswagen Tiguan Allspace")).toBeTruthy(); // the year that was searched
    expect(screen.getByText(/7 listed on AutoTrader/)).toBeTruthy();
    expect(screen.getByTestId("live-listings-summary")).toBeTruthy();
    expect(screen.getByTestId("live-listings-more")).toBeTruthy();
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(screen.queryByTestId("live-listings-more")).toBeNull();
    expect(screen.getByText("2021–2024 Volkswagen Tiguan Allspace")).toBeTruthy();
    expect(screen.getByText("1 listing")).toBeTruthy(); // the figures stay the own year's
    const nearby = within(screen.getByTestId("live-listings-nearby"));
    expect(nearby.getByText("2 from other years (2022–2024)")).toBeTruthy();
    const titles = nearby.getAllByText(/Volkswagen Tiguan Allspace 1.4TSI Life/).map((t: any) => String(t.props.children));
    expect(titles[0]).toContain("2024"); // the exact one before the similar one
    // All years chosen: the own year still leads.
    await fireEvent.press(screen.getByTestId("live-listings-year-all"));
    expect(screen.queryByTestId("live-listings-nearby")).toBeNull();
    expect(within(screen.getAllByTestId("live-listings-row")[0]).getByText(/2023 Volkswagen/)).toBeTruthy();
  } finally { jest.useRealTimers(); }
});

test("with no exact advert of its own year, another year's price is never the headline", async () => {
  mockApiFetch.mockImplementation(async (path) => path.startsWith("/api/live-listings?")
    ? answer(2021, 2024, [row(2023, 450000, null), row(2022, 400000), row(2024, 600000)], 43) : { adverts: {} });
  await render(<LiveListingsResults {...props} />);
  expect(await screen.findByTestId("live-listings-none")).toBeTruthy();
  expect(screen.queryByTestId("live-listings-summary")).toBeNull();
  expect(screen.queryByTestId("live-listings-other-years-note")).toBeNull();
  expect(within(screen.getByTestId("live-listings-similar")).getByText(/2023 Volkswagen/)).toBeTruthy();
  expect(within(screen.getByTestId("live-listings-nearby")).getByText("2 from other years (2022–2024)")).toBeTruthy();
});

test.each([
  ["fails", () => { throw new Error("offline"); }],
  ["is refused", () => ({ status: "unavailable", message: "Live listings are unavailable right now." })],
])("the own year stays on screen when the read of the other years %s", async (_name, last) => {
  jest.useFakeTimers();
  try {
    let calls = 0;
    mockApiFetch.mockImplementation(async (path) => {
      if (!path.startsWith("/api/live-listings?")) return { adverts: {} };
      if (calls++) return last();
      return { ...answer(2023, 2023, own, 7), status: "pending", retry_after_ms: 1250 };
    });
    await render(<LiveListingsResults {...props} />);
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(screen.getByTestId("live-listings-summary")).toBeTruthy();
    expect(screen.queryByTestId("live-listings-more")).toBeNull();
    expect(screen.queryByTestId("live-listings-unavailable")).toBeNull();
  } finally { jest.useRealTimers(); }
});

test("the heading says which dealers were read", async () => {
  for (const [rating, said] of [[0, /all dealers/], [4, /dealers rated 4\+/]] as const) {
    mockApiFetch.mockImplementation(async (path) => path.startsWith("/api/live-listings?") ? answer(2023, 2023, own, 30, rating) : { adverts: {} });
    const view = await render(<LiveListingsResults {...props} />);
    expect(await screen.findByText(said)).toBeTruthy();
    await view.unmount();
  }
});

function Figures() {
  useMarket({ id: "s1", make_name: "VOLKSWAGEN", model_name: "TIGUAN / TAYRON", derivative_name: "TIGUAN ALLSPACE 1.4 TSI LIFE DSG", year: 2023 }, true);
  return null;
}

test("the Profile setting is read, saved, and the car's figures are read again", async () => {
  mockApiFetch.mockImplementation(async (path, options) => {
    if (path !== "/api/live-listings/preferences") return { status: "ok", figures: { year: 2023, count: 1, price: 1 } };
    return options?.method === "PUT" ? JSON.parse(options.body!) : { autotrader_rating: 3 };
  });
  await render(<><Figures /><ListingRating /></>);
  expect((await screen.findByTestId("listing-rating-3")).props.accessibilityState.selected).toBe(true);
  const before = listingCalls().length;
  await fireEvent.press(screen.getByTestId("listing-rating-0"));
  expect(mockApiFetch).toHaveBeenCalledWith("/api/live-listings/preferences", { method: "PUT", body: JSON.stringify({ autotrader_rating: 0 }) });
  expect(screen.getByTestId("listing-rating-0").props.accessibilityState.selected).toBe(true);
  expect(listingCalls().length).toBe(before * 2);
});

test("a choice that wasn't saved goes back and says so", async () => {
  mockApiFetch.mockImplementation(async (_path, options) => {
    if (options?.method === "PUT") throw new Error("offline");
    return { autotrader_rating: 3 };
  });
  await render(<ListingRating />);
  await screen.findByTestId("listing-rating-3");
  await fireEvent.press(screen.getByTestId("listing-rating-4"));
  expect(screen.getByText(/Couldn’t save this setting/)).toBeTruthy();
  expect(screen.getByTestId("listing-rating-3").props.accessibilityState.selected).toBe(true);
});
