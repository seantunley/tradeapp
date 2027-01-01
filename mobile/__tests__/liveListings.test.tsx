/**
 * Live listings pop-up: results load in the app for the chosen site with the site's own model names, the summary
 * shows price, mileage and colour figures for the same derivative or the whole year, and a site that can't be read
 * falls back to a link. Cars.co.za is offered alongside AutoTrader and WeBuyCars.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react-native";
import { AppState } from "react-native";

const mockApiFetch = jest.fn<(path: string, options?: { signal: AbortSignal }) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: { signal: AbortSignal }) => mockApiFetch(path, options) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const row = (variant: string, price: number, km: number, colour: string | null, exact: boolean) => ({
  year: 2019, variant, price, mileage_km: km, colour, location: "Durban", url: `https://x/${variant}/${price}`, exact,
  photo: `https://img/${price}.jpg`, transmission: "Automatic", fuel: "Petrol", body: "Sedan", seller: "A Motors",
  note: exact ? "Good deal" : null, trim: variant, trim_key: variant.toLowerCase(), generation: null,
  match: exact ? "exact" : null, unconfirmed: [],
});
const summary = (count: number, min: number, max: number, colours: { colour: string; count: number }[]) => ({
  count, price: { min, max, avg: (min + max) / 2, median: (min + max) / 2 },
  mileage_km: { min: 50000, max: 150000, avg: 100000 }, colours,
});
const OK = {
  status: "ok", site: "Cars.co.za", search_url: "https://www.cars.co.za/usedcars/?x", total_on_site: 3,
  summary: summary(3, 150000, 260000, [{ colour: "White", count: 2 }, { colour: "Silver", count: 1 }]),
  derivative_summary: summary(1, 206900, 206900, [{ colour: "White", count: 1 }]),
  listings: [row("1.8 Prestige", 206900, 83115, "White", true), row("1.6 Esteem", 150000, 150000, "Silver", false),
    row("2.0 XR", 260000, 50000, "White", false)],
  car: { trim: "1.8 Prestige", trim_key: "1.8 prestige", generation: null },
};

const { LiveListingsResults } = require("@/src/components/vehicle/LiveListingsResults");
const props = { make: "TOYOTA", model: "COROLLA (E210)", derivative: "1.8 Prestige CVT", year: 2019, colors: {} };

describe("queued market searches", () => {
  const link = "https://www.autotrader.co.za/cars-for-sale/toyota/corolla";
  const queued = { status: "pending", search_url: link, retry_after_ms: 3000 };
  const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

  beforeEach(() => {
    mockApiFetch.mockReset();
    jest.useFakeTimers();
  });
  afterEach(() => { jest.useRealTimers(); });

  test("a pending search offers the validated link, then shows results without a second admission", async () => {
    mockApiFetch.mockResolvedValueOnce(queued).mockResolvedValueOnce({ ...OK, search_url: link });
    const browser = require("expo-web-browser");
    browser.openBrowserAsync.mockClear();
    await render(<LiveListingsResults site="autotrader" {...props} submissionId="s1" />);
    expect(screen.getByTestId("live-listings-loading")).toBeTruthy();
    expect(screen.queryByTestId("live-listings-retry")).toBeNull();
    await fireEvent.press(screen.getByTestId("live-listings-view-on-site"));
    expect(browser.openBrowserAsync).toHaveBeenCalledWith(link);
    await advance(2500);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    await advance(600);
    expect(screen.getByTestId("live-listings-summary")).toBeTruthy();
    await advance(50000);
    const first = mockApiFetch.mock.calls[0][0];
    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([first, first + "&poll=1"]);
  });

  test("the car's own year is sent, so it is searched first (#1483)", async () => {
    mockApiFetch.mockResolvedValueOnce(OK);
    await render(<LiveListingsResults site="autotrader" {...props} yearTo={2022} carYear={2021} />);
    expect(mockApiFetch.mock.calls[0][0]).toContain("year=2019&year_to=2022");
    expect(mockApiFetch.mock.calls[0][0]).toContain("car_year=2021");
  });

  test("changing cars drops a pending timer, and closing cancels the next one", async () => {
    mockApiFetch.mockResolvedValue(queued);
    const dialog = await render(<LiveListingsResults site="autotrader" {...props} submissionId="a" />);
    await dialog.rerender(<LiveListingsResults site="autotrader" {...props} submissionId="b" />);
    expect(mockApiFetch.mock.calls[0][1]!.signal.aborted).toBe(true);
    await advance(3100);
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    expect(mockApiFetch.mock.calls[2][0]).toContain("submission_id=b&poll=1");
    await dialog.unmount();
    await advance(50000);
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

  test("a stalled status check times out, keeps a safe fallback and allows a fresh manual attempt", async () => {
    mockApiFetch.mockResolvedValueOnce({ ...queued, search_url: "https://example.com/wrong" })
      .mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(OK);
    const browser = require("expo-web-browser");
    browser.openBrowserAsync.mockClear();
    await render(<LiveListingsResults site="autotrader" {...props} />);
    await advance(3100);
    await advance(97000);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(mockApiFetch.mock.calls[1][1]!.signal.aborted).toBe(true);
    expect(screen.getByText(/taking longer than expected/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("live-listings-open-site"));
    expect(browser.openBrowserAsync).toHaveBeenCalledWith("https://www.autotrader.co.za/cars-for-sale");
    await fireEvent.press(screen.getByTestId("live-listings-retry"));
    expect(mockApiFetch.mock.calls[2][0]).toBe(mockApiFetch.mock.calls[0][0]);
    expect(screen.getByTestId("live-listings-summary")).toBeTruthy();
  });

  test("signing out during a pending search prevents further status reads", async () => {
    mockApiFetch.mockResolvedValue(queued);
    const dialog = await render(<LiveListingsResults site="autotrader" {...props} />);
    await act(async () => { require("@/src/context/authGeneration").bumpAuthGeneration(); });
    expect(mockApiFetch.mock.calls[0][1]!.signal.aborted).toBe(true);
    await dialog.unmount();
    await advance(50000);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  test("a permanently pending server cannot turn a search into an unbounded loop", async () => {
    const { readLiveListings } = require("@/src/features/vehicle/readLiveListings");
    const { authGeneration } = require("@/src/context/authGeneration");
    const path = "/api/live-listings?source=webuycars&card=1&card_year=2021";
    mockApiFetch.mockResolvedValue({ status: "pending", retry_after_ms: 0 });
    const finished = expect(readLiveListings(path, new AbortController(), authGeneration()))
      .rejects.toThrow(/taking longer than expected/);
    await jest.advanceTimersByTimeAsync(105000);
    await finished;
    const paths = mockApiFetch.mock.calls.map(([url]) => url);
    expect(paths.filter(url => url === path)).toHaveLength(1);
    expect(paths.length).toBeGreaterThan(1);
    expect(paths.length).toBeLessThanOrEqual(14);
    expect(paths.slice(1).every(url => url === path + "&poll=1")).toBe(true);
  });

  test("a backgrounded phone issues no status reads until it returns", async () => {
    const previous = AppState.currentState;
    mockApiFetch.mockResolvedValueOnce(queued).mockResolvedValueOnce(OK);
    try {
      await render(<LiveListingsResults site="autotrader" {...props} />);
      AppState.currentState = "background";
      await advance(8000);
      expect(mockApiFetch).toHaveBeenCalledTimes(1);
      AppState.currentState = "active";
      await advance(2100);
      expect(mockApiFetch).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("live-listings-summary")).toBeTruthy();
    } finally {
      AppState.currentState = previous;
    }
  });
});

describe("live listings results", () => {
  test("daily limits keep the Cars.co.za link without a retry before midnight", async () => {
    mockApiFetch.mockResolvedValue({ status: "unavailable", reason: "daily_limit",
      message: "Try after midnight SAST.", search_url: OK.search_url });
    await render(<LiveListingsResults site="carscoza" {...props} />);
    expect(await screen.findByText("Try after midnight SAST.")).toBeTruthy();
    expect(screen.getByTestId("live-listings-open-site")).toBeTruthy();
    expect(screen.queryByTestId("live-listings-retry")).toBeNull();
  });

  test("all sites recognise split Sport badges", () => {
    const { siteNames } = require("@/src/features/vehicle/liveListingsNames");
    for (const site of ["carscoza", "webuycars", "autotrader"]) {
      for (const model of ["Range Rover", "Discovery"]) {
        expect(siteNames(site, "Land Rover", model, "SPORT 3.0 SE").model).toBe(model + " Sport");
      }
    }
  });

  test("a split Sport badge opens the Cars.co.za Sport search", async () => {
    mockApiFetch.mockResolvedValue({ ...OK, listings: [] });
    await render(<LiveListingsResults site="carscoza" {...props} make="LAND ROVER" model="RANGE ROVER"
      derivative="SPORT 5.0 V8 S/C HSE DYNAMIC" year={2015} carYear={2015} />);
    expect(await screen.findByText(/2015 Land Rover Range Rover Sport/)).toBeTruthy();
    const query = new URL("http://t" + mockApiFetch.mock.calls[0][0]).searchParams;
    expect(query.get("model")).toBe("Range Rover Sport");
    expect(query.get("dealer_search")).toBe("1");
    expect(query.get("car_year")).toBe("2015");
  });

  test("a capped Cars.co.za sample keeps the usual cards without claiming a site total", async () => {
    mockApiFetch.mockResolvedValue({ ...OK, total_on_site: null });
    await render(<LiveListingsResults site="carscoza" {...props} />);
    expect(await screen.findByText(/3 returned from Cars.co.za/)).toBeTruthy();
    expect(screen.getByText(/Results may be limited/)).toBeTruthy();
    expect(screen.getByTestId("live-listings-view-on-site")).toBeTruthy();
    expect(screen.getByTestId("live-listings-summary")).toBeTruthy();
  });

  test("closing the dialog cancels its outstanding search", async () => {
    mockApiFetch.mockImplementation(() => new Promise(() => {}));
    const dialog = await render(<LiveListingsResults site="autotrader" {...props} />);
    const signal = mockApiFetch.mock.calls[0][1]!.signal;
    expect(signal.aborted).toBe(false);
    await dialog.unmount();
    expect(signal.aborted).toBe(true);
  });

  test("searches with the original buttons' criteria: production years, fuel and gearbox", async () => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({ ...OK, criteria: { year_from: 2019, year_to: 2021, fuel: "Petrol", transmission: "Automatic" } });
    await render(<LiveListingsResults site="autotrader" {...props} yearTo={2021} fuel="PETROL" transmission="Automatic" />);
    expect(await screen.findByText(/2019–2021 Toyota Corolla/)).toBeTruthy();
    const q = Object.fromEntries(new URL("http://t" + mockApiFetch.mock.calls[0][0]).searchParams);
    expect(q).toMatchObject({ year: "2019", year_to: "2021", fuel: "PETROL", transmission: "Automatic" });
    expect(screen.getByText(/Petrol · Automatic · dealers rated 3\+/)).toBeTruthy();
  });

  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  test("searches the site with its own names and summarises the same derivative first", async () => {
    mockApiFetch.mockResolvedValue(OK);
    await render(<LiveListingsResults site="carscoza" {...props} />);
    expect(await screen.findByTestId("live-listings-summary")).toBeTruthy();
    const url = new URL("http://t" + mockApiFetch.mock.calls[0][0]);
    expect(url.pathname).toBe("/api/live-listings");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      source: "carscoza", dealer_search: "1", make: "Toyota", model: "Corolla", year: "2019", year_to: "2019", fuel: "", transmission: "",
      derivative: "1.8 Prestige CVT", model_name: "COROLLA (E210)",            // the car's own model, for its generation
    });
    expect(screen.getAllByTestId("live-listings-row")).toHaveLength(1);      // the exact match only
    expect(screen.getByText("White (1)")).toBeTruthy();
    expect(screen.getByText("2019 Toyota Corolla 1.8 Prestige")).toBeTruthy(); // the card: title, specs, seller, note
    expect(screen.getAllByText("83 115 km")).toHaveLength(4);                  // the card, and lowest/highest/average of the one shown
    expect(screen.getByText("Automatic")).toBeTruthy();
    expect(screen.getByText("A Motors · Durban")).toBeTruthy();
    expect(screen.getByText("Good deal")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("live-listings-match-all"));
    expect(screen.getAllByTestId("live-listings-row")).toHaveLength(3);
    expect(screen.getByTestId("live-listings-wider-note")).toBeTruthy();      // labelled: not this car's value
    expect(screen.getByText("White (2)")).toBeTruthy();                       // most common colour, all listings
    expect(screen.getByText(/Colours: White 2 · Silver 1/)).toBeTruthy();
  });

  test("a site that can't be read offers its own search page instead", async () => {
    mockApiFetch.mockResolvedValue({ status: "unavailable", site: "AutoTrader", search_url: "https://at/x",
      message: "Couldn't read AutoTrader's results right now (SiteUnavailable)." });
    await render(<LiveListingsResults site="autotrader" {...props} />);
    expect(await screen.findByText(/Couldn't read AutoTrader/)).toBeTruthy();
    expect(screen.getByTestId("live-listings-open-site")).toBeTruthy();
  });

  test("switched off on the server: says so and offers the site, with no pointless retry", async () => {
    mockApiFetch.mockResolvedValue({ status: "disabled", site: "AutoTrader", search_url: "https://at/x",
      message: "Live listings are switched off on this server (LIVE_LISTINGS_ENABLED). Open the search on AutoTrader instead." });
    await render(<LiveListingsResults site="autotrader" {...props} />);
    expect(await screen.findByText(/switched off on this server/)).toBeTruthy();
    expect(screen.getByTestId("live-listings-open-site")).toBeTruthy();
    expect(screen.queryByTestId("live-listings-retry")).toBeNull();
  });

  test("the car being viewed is sent, so its search can be re-checked (#345)", async () => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue(OK);
    await render(<LiveListingsResults site="carscoza" {...props} submissionId="sub-1" />);
    await screen.findAllByTestId("live-listings-row");
    expect(mockApiFetch.mock.calls[0][0]).toContain("submission_id=sub-1");
  });

  test("no year means no search", async () => {
    await render(<LiveListingsResults site="webuycars" {...props} year={null} />);
    expect(screen.getByText(/no make, model or year/)).toBeTruthy();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});

test("Cars.co.za is offered next to AutoTrader and WeBuyCars", async () => {
  const { CheckLiveListingsCard } = require("@/src/components/vehicle/CheckLiveListingsCard");
  const onOpen = jest.fn();
  await render(<CheckLiveListingsCard onOpen={onOpen} colors={{}} />);
  await fireEvent.press(screen.getByTestId("check-live-listings-carscoza"));
  expect(onOpen).toHaveBeenCalledWith("carscoza");
  expect(screen.getByText("AutoTrader")).toBeTruthy();
  expect(screen.getByText("WeBuyCars")).toBeTruthy();
});

describe("live listings: review hardening (PR #60)", () => {
  const WebBrowser = require("expo-web-browser");
  beforeEach(() => {
    mockApiFetch.mockReset();
    WebBrowser.openBrowserAsync.mockClear();
  });

  test("only the site's own HTTPS adverts are opened, and freshness is shown", async () => {
    const good = { ...row("1.8 Prestige", 206900, 83115, "White", true), url: "https://www.cars.co.za/for-sale/1" };
    const bad = { ...row("1.8 Prestige", 199900, 90000, "Silver", true), url: "javascript:alert(1)" };
    mockApiFetch.mockResolvedValue({ ...OK, older_observation: true, fetched_at: 1764576000, listings: [bad, good] });
    await render(<LiveListingsResults site="carscoza" {...props} />);
    const rows = await screen.findAllByTestId("live-listings-row");
    await fireEvent.press(within(rows[0]).getByRole("link"));
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();               // a bad link is never opened
    await fireEvent.press(within(rows[1]).getByRole("link"));
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith("https://www.cars.co.za/for-sale/1");
    expect(screen.getByText(/as at .* SAST/)).toBeTruthy();
    expect(screen.getByTestId("market-observation-age")).toBeTruthy();
    expect(screen.getByText(/not sold prices or a valuation/)).toBeTruthy();
  });

  test("a photo loads only from the site's own image host", async () => {
    const { safeListingPhoto } = require("@/src/features/vehicle/liveListingsNames");
    expect(safeListingPhoto("https://img-ik.cars.co.za/p.jpg", "carscoza")).toBe("https://img-ik.cars.co.za/p.jpg");
    expect(safeListingPhoto("https://www.cars.co.za/p.jpg", "carscoza")).toBeNull();    // a page host, not a photo host
    expect(safeListingPhoto("https://evil.example/p.jpg", "carscoza")).toBeNull();
    expect(safeListingPhoto("http://img-ik.cars.co.za/p.jpg", "carscoza")).toBeNull();
  });

  test("a site that couldn't be read can be tried again", async () => {
    mockApiFetch.mockResolvedValueOnce({ status: "unavailable", site: "Cars.co.za", search_url: "https://www.cars.co.za/usedcars/",
      message: "Couldn't read Cars.co.za's results right now." });
    mockApiFetch.mockResolvedValueOnce(OK);
    await render(<LiveListingsResults site="carscoza" {...props} />);
    await fireEvent.press(await screen.findByTestId("live-listings-retry"));
    expect((await screen.findAllByTestId("live-listings-row")).length).toBeGreaterThan(0);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("when the request itself fails, the site's own search is still offered", async () => {
    mockApiFetch.mockRejectedValue(new Error("Network request failed"));
    await render(<LiveListingsResults site="carscoza" {...props} />);
    expect(await screen.findByText(/Network request failed/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("live-listings-open-site"));
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith("https://www.cars.co.za/usedcars/");
  });
});

describe("view on site (#341)", () => {
  const WebBrowser = require("expo-web-browser");
  beforeEach(() => {
    mockApiFetch.mockReset();
    WebBrowser.openBrowserAsync.mockClear();
  });

  test("a site that is read keeps its results and adds View on site", async () => {
    const url = "https://www.autotrader.co.za/cars-for-sale/toyota/corolla";
    mockApiFetch.mockResolvedValue({ ...OK, site: "AutoTrader", search_url: url });
    await render(<LiveListingsResults site="autotrader" {...props} />);
    await fireEvent.press(await screen.findByTestId("live-listings-view-on-site"));
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(url);
    expect(screen.getByTestId("live-listings-results")).toBeTruthy();
  });
});

describe("exact model, filters and figures (#377)", () => {
  const { formatZAR } = require("@/src/utils/format");
  const { applyFilters, defaultFilters, filterOptions, summarise } = require("@/src/components/vehicle/LiveListingsResults");
  // The owner's example: a 2021 Suzuki Jimny 1.5 GLX, with GA and GL trims, a Gen 3 and a 2026 in the results. The
  // server says which adverts are confirmed as this car ("exact") and which are its trim with details unstated ("wider").
  const jimny = (year: number, trim: string, price: number, match: string | null, generation: string | null,
    unconfirmed: string[] = []) => ({
    year, variant: trim, price, mileage_km: 40000, colour: "White", location: "Durban", photo: null,
    url: `https://www.autotrader.co.za/car-for-sale/suzuki/jimny/x/${price}`, transmission: "Manual", fuel: "Petrol",
    body: null, seller: "A Motors", note: null, trim, trim_key: trim.toLowerCase(), generation,
    match, unconfirmed, exact: match === "exact",
  });
  const LISTINGS = [jimny(2021, "1.5 GLX", 300000, "exact", "Gen 4"),
    jimny(2021, "1.5 GLX", 320000, "wider", null, ["generation"]), jimny(2026, "1.5 GLX", 420000, "exact", "Gen 4"),
    jimny(2021, "1.5 GL", 260000, null, "Gen 4"), jimny(2021, "1.5 GA", 240000, null, "Gen 4"),
    jimny(2016, "1.3", 150000, null, "Gen 3")];
  const CAR = { trim: "1.5 GLX", trim_key: "1.5 glx", generation: "Gen 4" };
  const JIMNY = { status: "ok", site: "AutoTrader", search_url: "https://www.autotrader.co.za/cars-for-sale/suzuki/jimny",
    total_on_site: 6, listings: LISTINGS, car: CAR };
  const jprops = { make: "SUZUKI", model: "JIMNY", derivative: "1.5 GLX", year: 2018, yearTo: 2026, carYear: 2021, colors: {} };
  const rows = () => screen.queryAllByTestId("live-listings-row");

  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  test("the default view counts only the confirmed exact adverts of this car's year", () => {
    const f = defaultFilters(2021);
    expect(f).toEqual({ match: "exact", year: "2021", trim: "all", gen: "all" });
    expect(applyFilters(LISTINGS, f).map((l: any) => l.price)).toEqual([300000]);   // no unconfirmed, GL, GA, Gen 3, 2026
    expect(summarise(applyFilters(LISTINGS, f)).price).toEqual({ min: 300000, max: 300000, avg: 300000, median: 300000 });
    expect(applyFilters(LISTINGS, { ...f, match: "wider" }).map((l: any) => l.price)).toEqual([300000, 320000]);
    expect(applyFilters(LISTINGS, { ...f, trim: "1.5 gl" }).map((l: any) => l.price)).toEqual([300000]); // match fixes trim
  });

  test("each filter lists its options with counts, given the others", () => {
    const f = defaultFilters(2021);
    const label = (g: any, d: string) => filterOptions(LISTINGS, g, d).map((o: any) => `${o.label} (${o.count})`).join(" · ");
    expect(label(f, "match")).toBe("Exact match (1) · Same trim, not confirmed (2) · Similar trims (2)");
    expect(label(f, "year")).toBe("2026 (1) · 2021 (1) · 2016 (0)");
    const everything = { ...f, match: "all" };
    expect(label(everything, "trim")).toBe("1.5 GLX (2) · 1.5 GL (1) · 1.5 GA (1) · 1.3 (0)");
    expect(label(everything, "gen")).toBe("Gen 4 (3) · Not stated (1) · Gen 3 (0)");
  });

  test("similar trims (#712) include the exact and close adverts and the other trims, never the others", () => {
    const rows = [
      { ...LISTINGS[0], match: "exact", similar: false, price: 1 },
      { ...LISTINGS[0], match: "wider", similar: false, price: 2 },
      { ...LISTINGS[0], match: null, similar: true, price: 3 },     // another trim of the model, same engine, fuel, gearbox
      { ...LISTINGS[0], match: null, similar: false, price: 4 },    // another engine or vehicle
    ];
    const f = { match: "exact", year: "all", trim: "all", gen: "all" };
    const prices = (match: string) => applyFilters(rows, { ...f, match }).map((l: any) => l.price);
    expect(prices("exact")).toEqual([1]);
    expect(prices("wider")).toEqual([1, 2]);      // unchanged: similar adverts never widen the close tier
    expect(prices("similar")).toEqual([1, 2, 3]);
    expect(prices("all")).toEqual([1, 2, 3, 4]);
    expect(summarise(applyFilters(rows, { ...f, match: "similar" })).count).toBe(3);
    const options = filterOptions(rows, f, "match").map((o: any) => `${o.label} (${o.count})`).join(" · ");
    expect(options).toBe("Exact match (1) · Same trim, not confirmed (2) · Similar trims (3)");
  });

  test("the figures are recalculated on every filter change, and a wider view is labelled", async () => {
    mockApiFetch.mockResolvedValue(JIMNY);
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    expect(await screen.findAllByTestId("live-listings-row")).toHaveLength(1);
    expect(within(screen.getByTestId("live-listings-row")).getByText("EXACT MATCH")).toBeTruthy();
    expect(screen.getByTestId("live-listings-filter-match")).toBeTruthy();
    expect(screen.queryByTestId("live-listings-filter-trim")).toBeNull();        // the exact match fixes the trim
    expect(screen.queryByTestId("live-listings-wider-note")).toBeNull();

    await fireEvent.press(screen.getByTestId("live-listings-match-wider"));
    expect(rows()).toHaveLength(2);
    expect(screen.getByTestId("live-listings-wider-note")).toBeTruthy();         // not this car's exact value
    expect(screen.getByText("SAME TRIM, NOT CONFIRMED")).toBeTruthy();
    expect(screen.queryByText(/^Not stated:/)).toBeNull();                      // owner, 25 Dec 2026: not on the card
    expect(screen.getAllByText(formatZAR(310000))).toHaveLength(2);              // average and median of the two

    await fireEvent.press(screen.getByTestId("live-listings-year-all"));        // and the 2026
    expect(rows()).toHaveLength(3);
    expect(screen.getAllByText(formatZAR(346667))).toHaveLength(1);              // average of 300, 320 and 420 thousand
    expect(screen.queryAllByText(formatZAR(310000))).toHaveLength(0);           // the old figures are gone

    await fireEvent.press(screen.getByTestId("live-listings-match-all"));
    expect(rows()).toHaveLength(6);                                             // everything read
    await fireEvent.press(screen.getByTestId("live-listings-trim-1.5 gl"));     // GL only: never the GLX
    expect(rows()).toHaveLength(1);
    expect(screen.getAllByText(formatZAR(260000)).length).toBeGreaterThan(0);

    await fireEvent.press(screen.getByTestId("live-listings-match-exact"));     // back: the trim choice no longer applies
    expect(rows()).toHaveLength(2);
    expect(screen.queryByTestId("live-listings-wider-note")).toBeNull();
    expect(screen.queryByText(/\bAI\b/)).toBeNull();
  });

  test("with no confirmed advert there is no figure, and wider ones are offered as such", async () => {
    mockApiFetch.mockResolvedValue({ ...JIMNY, listings: LISTINGS.filter((l) => l.match !== "exact") });
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    expect(await screen.findByText(/No advert is confirmed as this car for its year/)).toBeTruthy();
    expect(rows()).toHaveLength(0);
    expect(screen.queryByTestId("live-listings-summary")).toBeNull();
    await fireEvent.press(screen.getByTestId("live-listings-match-wider"));
    expect(rows()).toHaveLength(1);
    expect(screen.getByTestId("live-listings-wider-note")).toBeTruthy();
  });

  test("similar adverts open below the exact ones, outside the figures (#869)", async () => {
    // the GL is a similar trim (same engine, fuel and gearbox); the GA is not; the unconfirmed GLX is the same trim
    const L = LISTINGS.map((l) => (l.trim === "1.5 GL" ? { ...l, similar: true } : l));
    mockApiFetch.mockResolvedValue({ ...JIMNY, listings: L });
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    await screen.findByTestId("live-listings-summary");
    expect(rows()).toHaveLength(1);                                              // the one exact 2021 advert
    const below = screen.getAllByTestId("live-listings-similar-row");
    expect(below).toHaveLength(2);                                               // unconfirmed GLX and the similar GL, 2021 only
    expect(screen.getAllByText(formatZAR(300000)).length).toBeGreaterThan(0);   // figures stay the exact advert's
    expect(screen.queryAllByText(formatZAR(260000))).toHaveLength(1);           // the GL's price only on its own card
    await fireEvent.press(screen.getByTestId("live-listings-year-all"));        // a Year choice keeps the section
    expect(screen.getByTestId("live-listings-similar")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("live-listings-match-wider"));     // a chosen Match filter: no separate section
    expect(screen.queryByTestId("live-listings-similar")).toBeNull();
    await fireEvent.press(screen.getByTestId("live-listings-match-exact"));     // back to Exact match: exact only
    expect(screen.queryByTestId("live-listings-similar")).toBeNull();
  });

  test("tapping Exact match shows the exact adverts only (#869 review)", async () => {
    mockApiFetch.mockResolvedValue({ ...JIMNY, listings: LISTINGS });
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    await screen.findByTestId("live-listings-similar");
    await fireEvent.press(screen.getByTestId("live-listings-match-exact"));
    expect(screen.queryByTestId("live-listings-similar")).toBeNull();
    expect(rows()).toHaveLength(1);
  });

  test("with no exact advert, similar ones are still listed below (#869)", async () => {
    mockApiFetch.mockResolvedValue({ ...JIMNY, listings: LISTINGS.filter((l) => l.match !== "exact") });
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    expect(await screen.findByText(/Similar adverts are listed below/)).toBeTruthy();
    expect(screen.getAllByTestId("live-listings-similar-row")).toHaveLength(1);  // the unconfirmed GLX
  });

  test("a car whose own year has no exact advert opens on the exact adverts of other years, labelled (#718)", async () => {
    // the car is a 2021; the exact adverts read are 2016 and 2026 only (WeBuyCars had 2022-2024 for a 2025 BMW X1)
    const others = LISTINGS.filter((l) => l.match === "exact" && l.year !== 2021);
    expect(others.length).toBeGreaterThan(0);
    mockApiFetch.mockResolvedValue({ ...JIMNY, listings: LISTINGS.filter((l) => l.match !== "exact" || l.year !== 2021) });
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    expect(await screen.findByTestId("live-listings-other-years-note")).toBeTruthy();
    expect(screen.getByTestId("live-listings-other-years-note").props.children).toMatch(/No exact match for 2021.*other years/);
    expect(rows()).toHaveLength(others.length);                                  // the exact adverts of the other years
    expect(screen.queryByTestId("live-listings-none")).toBeNull();               // no "no figure" dead end
    await fireEvent.press(screen.getByTestId(`live-listings-year-${others[0].year}`)); // choosing another year narrows it...
    const note = screen.getByTestId("live-listings-other-years-note").props.children;  // ...and is still said to be another year
    expect(note).toMatch(new RegExp(`from ${others[0].year}`));
    expect(note).not.toMatch(/No exact match for 2021/);
  });

  // The review of PR #719: the year warning follows the rows shown, not how the view was reached.
  const ad = (year: any, price: number, match: string | null = "exact") => jimny(year, "1.5 GLX", price, match, "Gen 4");
  const noteText = () => {
    const n = screen.queryByTestId("live-listings-other-years-note");
    return n ? String(n.props.children) : null;
  };
  const open = async (listings: any[], carYear = 2025) => {
    mockApiFetch.mockResolvedValue({ ...JIMNY, listings });
    await render(<LiveListingsResults site="autotrader" {...jprops} carYear={carYear} />);
    await screen.findByTestId("live-listings-results");
  };

  test("the other-years warning stays while the rows shown are not the car's year, whatever filter was chosen", async () => {
    await open([ad(2023, 300000), ad(2024, 320000), ad(2025, 330000, "wider")]);
    expect(noteText()).toMatch(/No exact match for 2025.*2023–2024/);
    await fireEvent.press(screen.getByTestId("live-listings-match-wider"));       // a Match filter chosen: rows are 2023, 2024, 2025
    expect(noteText()).toMatch(/mix years: of 3 adverts, 1 is 2025, and 2 are from 2023–2024/);
    expect(noteText()).not.toMatch(/No exact match/);                             // the opening line is only for the opening view
    await fireEvent.press(screen.getByTestId("live-listings-match-all"));         // All adverts
    expect(noteText()).toMatch(/mix years/);
    await fireEvent.press(screen.getByTestId("live-listings-year-2023"));         // a single other year
    expect(noteText()).toMatch(/None of these adverts is confirmed as 2025: all is from 2023/);
    await fireEvent.press(screen.getByTestId("live-listings-year-2025"));         // back to the car's own year: no warning
    expect(noteText()).toBeNull();
  });

  test("adverts that state no year are said so, and never read as the car's year", async () => {
    await open([ad(2025, 300000), ad(null, 310000), ad("2024", 320000)]);        // a year as text is read as a number
    expect(noteText()).toBeNull();                                                // opens on 2025's one exact advert
    await fireEvent.press(screen.getByTestId("live-listings-year-all"));
    expect(noteText()).toMatch(/of 3 adverts, 1 is 2025, and 1 is from 2024 and 1 doesn't state a year/);
    expect(rows()).toHaveLength(3);
  });

  test("the car's own year can always be returned to, even when no advert of any kind has it", async () => {
    await open([ad(2024, 300000), ad(2024, 310000)]);                             // one other year only, nothing for 2025
    expect(noteText()).toMatch(/No exact match for 2025.*2024/);
    expect(rows()).toHaveLength(2);
    await fireEvent.press(screen.getByTestId("live-listings-year-own"));          // "2025 (0)": offered though 2024 is the only year read
    expect(rows()).toHaveLength(0);
    expect(screen.getByTestId("live-listings-none")).toBeTruthy();
    expect(noteText()).toBeNull();                                                // no rows, nothing to warn about
    await fireEvent.press(screen.getByTestId("live-listings-year-all"));         // and out again
    expect(rows()).toHaveLength(2);
    expect(noteText()).toMatch(/None of these adverts is confirmed as 2025: all are from 2024/);
  });

  test("yearDisclosure: nothing for the car's own year, plain words for other years and for no year", () => {
    const { yearDisclosure, yearOf } = require("@/src/components/vehicle/LiveListingsResults");
    expect(yearDisclosure([ad(2025, 1)], 2025)).toBeNull();
    expect(yearDisclosure([ad(2024, 1)], null)).toBeNull();                       // a car with no year has nothing to compare
    expect(yearDisclosure([], 2025)).toBeNull();
    expect(yearDisclosure([ad(2023, 1), ad(2023, 2)], 2025)).toMatch(/all are from 2023/);
    expect(yearDisclosure([ad(null, 1)], 2025)).toMatch(/1 doesn't state a year/);
    expect(yearOf({ year: "2023" })).toBe(2023);
    expect(yearOf({ year: null })).toBeNull();
    expect(yearOf({ year: "n/a" })).toBeNull();
    expect(yearOf({ year: 0 })).toBeNull();
  });

  test("a car with an exact advert in its own year opens on that year, with no other-years note", async () => {
    mockApiFetch.mockResolvedValue(JIMNY);
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    expect(await screen.findByTestId("live-listings-summary")).toBeTruthy();
    expect(screen.queryByTestId("live-listings-other-years-note")).toBeNull();
  });

  test("otherYears and openingFilters: the span of the other years, and only when the car's own year has none", () => {
    const { otherYears, openingFilters, yearSpan, ALL } = require("@/src/components/vehicle/LiveListingsResults");
    const ex = (year: number) => ({ ...LISTINGS[0], year, match: "exact" });
    const rows = [ex(2022), ex(2023), ex(2024), ex(2024), { ...ex(2023), match: "wider" }];
    expect(otherYears(rows, 2025)).toEqual({ n: 4, from: 2022, to: 2024 });       // exact ones only
    expect(otherYears([ex(2025)], 2025)).toBeNull();                              // only its own year
    expect(otherYears(rows, null)).toBeNull();
    expect(yearSpan({ from: 2022, to: 2024 })).toBe("2022–2024");
    expect(yearSpan({ from: 2023, to: 2023 })).toBe("2023");
    expect(openingFilters(rows, 2025).year).toBe(ALL);                            // none for 2025: other years
    expect(openingFilters([...rows, ex(2025)], 2025).year).toBe("2025");          // one for 2025: its own year
    expect(openingFilters([], 2025).year).toBe("2025");                           // nothing at all: unchanged
  });

  test("an exact figure that rests on unstated details says so, once, above the list", async () => {
    // #519 review: under the owner's rule an exact advert may leave its drive (or generation, or body) unstated.
    const unstated = { ...jimny(2021, "1.5 GLX", 310000, "exact", "Gen 4", ["drive"]) };
    mockApiFetch.mockResolvedValue({ ...JIMNY, listings: [...LISTINGS, unstated] });
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    expect(await screen.findAllByTestId("live-listings-row")).toHaveLength(2);
    expect(screen.queryByText(/^Not stated:/)).toBeNull();
    expect(screen.getByTestId("live-listings-unstated").props.children).toMatch(/^1 of these 2 adverts doesn't state every detail/);
  });

  test("another vehicle starts on the default view again", async () => {
    mockApiFetch.mockResolvedValue(JIMNY);
    const host = await render(<LiveListingsResults site="autotrader" {...jprops} submissionId="car-a" />);
    await screen.findAllByTestId("live-listings-row");
    await fireEvent.press(screen.getByTestId("live-listings-match-all"));
    expect(rows()).toHaveLength(4);
    await host.rerender(<LiveListingsResults site="autotrader" {...jprops} submissionId="car-b" />);
    await waitFor(() => expect(mockApiFetch.mock.calls.filter(([p]) => p.startsWith("/api/live-listings?"))).toHaveLength(2)); // searches, not details
    expect(await screen.findAllByTestId("live-listings-row")).toHaveLength(1);  // exact again, not the wider choice
    expect(screen.queryByTestId("live-listings-wider-note")).toBeNull();
  });
});

describe("market tab figures (useMarket, #377)", () => {
  const { useMarket } = require("@/src/redesign/vehicle/useMarket");
  const SUB = { id: "s1", make_name: "SUZUKI", model_name: "JIMNY", derivative_name: "1.5 GLX", year_of_production: 2021 };
  const broad = { count: 9, price: { min: 1, max: 2, avg: 1, median: 999999 }, mileage_km: null, colours: [] };
  const listing = (price: number, match: string | null) => ({ year: 2021, variant: "1.5 GLX", price, mileage_km: 1,
    colour: null, url: `https://www.autotrader.co.za/x/${price}`, match, exact: match === "exact" });

  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  test("only confirmed exact adverts make the figure; the broad summary is never shown as this car's", async () => {
    mockApiFetch.mockImplementation(async (path: string) => path.includes("source=autotrader")
      ? { status: "ok", summary: broad, car: { trim_key: "1.5 glx" },
        listings: [listing(300000, "exact"), listing(320000, "exact"), listing(150000, "wider"), listing(90000, null)] }
      : { status: "ok", summary: broad, listings: [listing(300000, "exact")] });  // no car: an older server
    const { result } = await renderHook(() => useMarket(SUB, true));
    await waitFor(() => expect(result.current.every((s: any) => !s.loading)).toBe(true));
    const by = Object.fromEntries(result.current.map((s: any) => [s.site, s]));
    expect(by.autotrader).toMatchObject({ price: 310000, count: 2 });           // the two exact, not the wider or broad
    expect(by.webuycars).toMatchObject({ price: null, count: null });           // nothing, rather than the broad figure
    expect(mockApiFetch.mock.calls[0][0]).toContain("model_name=JIMNY");
  });

  test("the tile asks as the pop-up does, for this car, and counts its matches that leave a detail unstated", async () => {
    // #519 re-review: the car is sent, so the server reads its drive from the catalogue for the tile too.
    const unstated = { ...listing(310000, "exact"), unconfirmed: ["drive"] };
    mockApiFetch.mockResolvedValue({ status: "ok", car: { trim_key: "1.5 glx", drive: "4x4" },
      listings: [listing(300000, "exact"), unstated, listing(150000, "wider")] });
    const { result } = await renderHook(() => useMarket(SUB, true));
    await waitFor(() => expect(result.current.every((s: any) => !s.loading)).toBe(true));
    expect(mockApiFetch.mock.calls[0][0]).toContain("submission_id=s1");
    expect(result.current.find((s: any) => s.site === "autotrader")).toMatchObject({ count: 2, unstated: 1, price: 305000 });

    const { SiteButtons } = require("@/src/redesign/vehicle/Tabs");
    await render(<SiteButtons sites={result.current} onOpen={() => undefined} />);
    expect(screen.getByTestId("market-autotrader-unstated").props.children).toBe("1 of 2 without every detail stated");
  });

  test("compact tiles use the car year, retain counts and never cache a finished read", async () => {
    const figures = { year: 2021, price: 310000, count: 2, unstated: 1, close: 3, similar: 4, other: null };
    mockApiFetch.mockResolvedValue({ status: "ok", figures });
    const hook = await renderHook(() => useMarket(SUB, true));
    await waitFor(() => expect(hook.result.current[0]).toMatchObject({ ...figures, loading: false }));
    expect(mockApiFetch.mock.calls[0][0]).toContain("card_year=2021");
    expect(mockApiFetch.mock.calls.every(([path]) => !path.includes("dealer_search"))).toBe(true);
    const second = await renderHook(() => useMarket(SUB, true));
    await waitFor(() => expect(second.result.current[0].count).toBe(2));
    expect(mockApiFetch).toHaveBeenCalledTimes(6);
  });

  test("closing the sheet refreshes only the matching Cars.co.za tile without starting another search", async () => {
    mockApiFetch.mockResolvedValue({ status: "unavailable" });
    const hook = await renderHook(() => useMarket(SUB, true));
    await waitFor(() => expect(hook.result.current.every((s: any) => !s.loading)).toBe(true));
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    mockApiFetch.mockResolvedValueOnce(OK);
    const sheet = await render(<LiveListingsResults site="carscoza" {...props} submissionId={SUB.id} />);
    expect(await sheet.findByTestId("live-listings-summary")).toBeTruthy();
    mockApiFetch.mockResolvedValue({ status: "ok", figures: { year: 2021, price: 199000, count: 1 } });
    await sheet.unmount();
    await waitFor(() => expect(hook.result.current.find((s: any) => s.site === "carscoza")?.price).toBe(199000));
    expect(mockApiFetch).toHaveBeenCalledTimes(5);
    const last = mockApiFetch.mock.calls[4][0];
    expect(last).toContain("source=carscoza");
    expect(last).toContain("card=1");
    expect(last).not.toContain("dealer_search");
  });

  test("overlapping tiles share status reads and a pending tile is never reported as zero", async () => {
    const figures = { year: 2021, price: 310000, count: 2, unstated: 1, close: 3, similar: 4, other: null };
    mockApiFetch.mockImplementation(async path => !path.endsWith("&poll=1")
      ? { status: "pending", retry_after_ms: -10 }
      : path.includes("source=autotrader") ? { status: "ok", figures } : { status: "unavailable" });
    jest.useFakeTimers();
    try {
      const first = await renderHook(() => useMarket(SUB, true));
      const second = await renderHook(() => useMarket(SUB, true));
      expect(first.result.current[0]).toMatchObject({ loading: true, count: null, price: null });
      await first.unmount();
      await act(async () => { jest.advanceTimersByTime(1100); });
      expect(mockApiFetch).toHaveBeenCalledTimes(3);
      await act(async () => { jest.advanceTimersByTime(400); });
      expect(second.result.current[0]).toMatchObject({ ...figures, loading: false });
      expect(second.result.current.find((row: { site: string }) => row.site === "webuycars"))
        .toMatchObject({ count: null, price: null, loading: false });
      await act(async () => { jest.advanceTimersByTime(50000); });
      const [a, b, c, ...more] = mockApiFetch.mock.calls.map(([path]) => path);
      expect(more.sort()).toEqual([a, b, c].map(path => path + "&poll=1").sort());
    } finally { jest.useRealTimers(); }
  });

  test("two visible cards share only unfinished searches, cancelling when both leave", async () => {
    mockApiFetch.mockImplementation(() => new Promise(() => {}));
    const first = await renderHook(() => useMarket(SUB, true));
    const second = await renderHook(() => useMarket(SUB, true));
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    await first.unmount();
    expect(mockApiFetch.mock.calls.every(([, opts]) => !opts!.signal.aborted)).toBe(true);
    await second.unmount();
    expect(mockApiFetch.mock.calls.every(([, opts]) => opts!.signal.aborted)).toBe(true);
    await renderHook(() => useMarket(SUB, true));
    expect(mockApiFetch).toHaveBeenCalledTimes(6);
  });

  test("a correction on the same vehicle cancels previous searches, unrelated renders do not", async () => {
    mockApiFetch.mockResolvedValue({ status: "ok", car: {}, listings: [listing(300000, "exact")] });
    const hook = await renderHook(({ sub }: any) => useMarket(sub, true), { initialProps: { sub: SUB } });
    await waitFor(() => expect(hook.result.current[0].price).toBe(300000));
    const first = mockApiFetch.mock.calls.map(([, options]) => options!.signal);
    expect(first).toHaveLength(3);
    expect(mockApiFetch.mock.calls.every(([url]) => url.includes("card=1"))).toBe(true);
    expect(hook.result.current).toMatchObject([
      { site: "autotrader", count: 1 },
      { site: "webuycars", count: 1 },
      { site: "carscoza", count: 1 },
    ]);
    await hook.rerender({ sub: { ...SUB } });
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    mockApiFetch.mockImplementation(() => new Promise(() => {}));
    await hook.rerender({ sub: { ...SUB, year_of_production: 2022 } });
    expect(first.every(signal => signal.aborted)).toBe(true);
    expect(mockApiFetch).toHaveBeenCalledTimes(6);
    expect(hook.result.current[0]).toMatchObject({ price: null, loading: true });
    await hook.unmount();
    expect(mockApiFetch.mock.calls.every(([, options]) => options!.signal.aborted)).toBe(true);
  });

  test("a corrected catalogue code searches again: the server reads the car's drive from it", async () => {
    mockApiFetch.mockResolvedValue({ status: "ok", car: {}, listings: [listing(300000, "exact")] });
    const hook = await renderHook(({ sub }: any) => useMarket(sub, true), { initialProps: { sub: { ...SUB, mm_code: "A" } } });
    await waitFor(() => expect(hook.result.current[0].price).toBe(300000));
    mockApiFetch.mockImplementation(() => new Promise(() => {}));
    await hook.rerender({ sub: { ...SUB, mm_code: "B" } });
    expect(mockApiFetch).toHaveBeenCalledTimes(6);
    expect(hook.result.current[0]).toMatchObject({ price: null, loading: true });
  });

  test("a missing year ends loading without issuing a search", async () => {
    const hook = await renderHook(() => useMarket({ ...SUB, year_of_production: null }, true));
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(hook.result.current.every((item: any) => !item.loading && item.price === null)).toBe(true);
  });

  test("another vehicle never shows the last one's figures while its own load", async () => {
    mockApiFetch.mockResolvedValueOnce({ status: "ok", car: { trim_key: "1.5 glx" }, listings: [listing(300000, "exact")] });
    mockApiFetch.mockImplementation(() => new Promise(() => undefined));          // the next vehicle's never answer
    const hook = await renderHook(({ sub }: any) => useMarket(sub, true), { initialProps: { sub: SUB } });
    await waitFor(() => expect(hook.result.current[0]).toMatchObject({ price: 300000, loading: false }));
    await hook.rerender({ sub: { ...SUB, id: "s2" } });
    expect(hook.result.current[0]).toMatchObject({ price: null, loading: true });
  });
});
