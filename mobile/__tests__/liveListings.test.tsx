/**
 * Live listings pop-up: results load in the app for the chosen site with the site's own model names, the summary
 * shows price, mileage and colour figures for the same derivative or the whole year, and a site that can't be read
 * falls back to a link. Cars.co.za is offered alongside AutoTrader and WeBuyCars.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

const mockApiFetch = jest.fn<(path: string) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const row = (variant: string, price: number, km: number, colour: string | null, exact: boolean) => ({
  year: 2019, variant, price, mileage_km: km, colour, location: "Durban", url: `https://x/${variant}/${price}`, exact,
  photo: `https://img/${price}.jpg`, transmission: "Automatic", fuel: "Petrol", body: "Sedan", seller: "A Motors",
  note: exact ? "Good deal" : null, trim: variant, trim_key: variant.toLowerCase(), generation: null,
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

describe("live listings results", () => {
  test("searches with the original buttons' criteria: production years, fuel and gearbox", async () => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({ ...OK, criteria: { fuel: "Petrol", transmission: "Automatic" } });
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
      source: "carscoza", make: "Toyota", model: "Corolla", year: "2019", year_to: "2019", fuel: "", transmission: "",
      derivative: "1.8 Prestige CVT",
    });
    expect(screen.getAllByTestId("live-listings-row")).toHaveLength(1);      // same derivative only
    expect(screen.getByText("White (1)")).toBeTruthy();
    expect(screen.getByText("2019 Toyota Corolla 1.8 Prestige")).toBeTruthy(); // the card: title, specs, seller, note
    expect(screen.getAllByText("83 115 km")).toHaveLength(4);                  // the card, and lowest/highest/average of the one shown
    expect(screen.getByText("Automatic")).toBeTruthy();
    expect(screen.getByText("A Motors · Durban")).toBeTruthy();
    expect(screen.getByText("Good deal")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("live-listings-trim-all"));
    expect(screen.getAllByTestId("live-listings-row")).toHaveLength(3);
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
    mockApiFetch.mockResolvedValue({ ...OK, fetched_at: 1764576000, listings: [bad, good] });
    await render(<LiveListingsResults site="carscoza" {...props} />);
    const rows = await screen.findAllByTestId("live-listings-row");
    await fireEvent.press(rows[0]);
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();               // a bad link is never opened
    await fireEvent.press(rows[1]);
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith("https://www.cars.co.za/for-sale/1");
    expect(screen.getByText(/as at .* \(refreshed every 30 minutes\)/)).toBeTruthy();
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

  test("Cars.co.za is link-only: no results or retry, its own search opens in the in-app browser", async () => {
    const url = "https://www.cars.co.za/usedcars/?make_model=Suzuki%5BJimny%5D&year=2018-2026";
    mockApiFetch.mockResolvedValue({ status: "link", site: "Cars.co.za", search_url: url });
    await render(<LiveListingsResults site="carscoza" {...props} />);
    await fireEvent.press(await screen.findByTestId("live-listings-view-on-site"));
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(url);
    expect(screen.getByTestId("live-listings-link-only")).toBeTruthy();
    expect(screen.queryByTestId("live-listings-retry")).toBeNull();
    expect(screen.queryByTestId("live-listings-results")).toBeNull();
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
  // The owner's example: a 2021 Suzuki Jimny 1.5 GLX, with GA and GL trims, a Gen 3 and a 2026 in the results.
  const jimny = (year: number, trim: string, price: number, generation: string | null = null, n = 0) => ({
    year, variant: trim, price, mileage_km: 40000 + n, colour: "White", location: "Durban", photo: null,
    url: `https://www.autotrader.co.za/car-for-sale/suzuki/jimny/x/${price}`, transmission: "Manual", fuel: "Petrol",
    body: null, seller: "A Motors", note: null, trim, trim_key: trim.toLowerCase(), generation,
    exact: trim === "1.5 GLX" && generation === null,
  });
  const LISTINGS = [jimny(2021, "1.5 GLX", 300000), jimny(2021, "1.5 GLX", 320000, null, 1), jimny(2026, "1.5 GLX", 420000),
    jimny(2021, "1.5 GL", 260000), jimny(2021, "1.5 GA", 240000), jimny(2016, "1.3", 150000, "Gen 3")];
  const CAR = { trim: "1.5 GLX", trim_key: "1.5 glx", generation: null };
  const JIMNY = { status: "ok", site: "AutoTrader", search_url: "https://www.autotrader.co.za/cars-for-sale/suzuki/jimny",
    total_on_site: 6, listings: LISTINGS, car: CAR };
  const jprops = { make: "SUZUKI", model: "JIMNY", derivative: "1.5 GLX", year: 2018, yearTo: 2026, carYear: 2021, colors: {} };

  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  test("the default view counts only this car's year, trim and generation", () => {
    const f = defaultFilters(CAR, 2021);
    expect(f).toEqual({ year: "2021", trim: "1.5 glx", gen: "" });
    const shown = applyFilters(LISTINGS, f);
    expect(shown.map((l: any) => l.price)).toEqual([300000, 320000]);          // no GL, GA, Gen 3 or 2026
    expect(summarise(shown).price).toEqual({ min: 300000, max: 320000, avg: 310000, median: 310000 });
  });

  test("each filter lists its options with counts, given the others", () => {
    const f = defaultFilters(CAR, 2021);
    const label = (d: string) => filterOptions(LISTINGS, f, d).map((o: any) => `${o.label} (${o.count})`).join(" · ");
    expect(label("year")).toBe("2026 (1) · 2021 (2) · 2016 (0)");
    expect(label("trim")).toBe("1.5 GLX (2) · 1.5 GL (1) · 1.5 GA (1) · 1.3 (0)");
    expect(label("gen")).toBe("Not stated (2) · Gen 3 (0)");
  });

  test("the figures are recalculated on every filter change", async () => {
    mockApiFetch.mockResolvedValue(JIMNY);
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    expect(await screen.findAllByTestId("live-listings-row")).toHaveLength(2);
    expect(screen.getAllByText(formatZAR(310000))).toHaveLength(2);              // average and median of the two
    for (const d of ["year", "trim", "gen"]) expect(screen.getByTestId(`live-listings-filter-${d}`)).toBeTruthy();
    expect(screen.getByText("2021 (2)")).toBeTruthy();
    expect(screen.getByText("2026 (1)")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("live-listings-year-all"));        // 2021 and 2026 GLX
    expect(screen.getAllByTestId("live-listings-row")).toHaveLength(3);
    expect(screen.getAllByText(formatZAR(420000))).toHaveLength(2);              // highest now the 2026 (band and card)
    expect(screen.getAllByText(formatZAR(346667))).toHaveLength(1);              // average of 300, 320 and 420 thousand
    expect(screen.queryAllByText(formatZAR(310000))).toHaveLength(0);           // the old figures are gone

    await fireEvent.press(screen.getByTestId("live-listings-year-2021"));
    await fireEvent.press(screen.getByTestId("live-listings-trim-1.5 gl"));     // GL only: never the GLX
    expect(screen.getAllByTestId("live-listings-row")).toHaveLength(1);
    expect(screen.getAllByText(formatZAR(260000)).length).toBeGreaterThan(0);

    await fireEvent.press(screen.getByTestId("live-listings-trim-all"));
    await fireEvent.press(screen.getByTestId("live-listings-gen-all"));
    await fireEvent.press(screen.getByTestId("live-listings-year-all"));
    expect(screen.getAllByTestId("live-listings-row")).toHaveLength(6);         // everything read
    expect(screen.queryByText(/\bAI\b/)).toBeNull();
  });

  test("when no advert is this car's trim, it says so and offers the others", async () => {
    mockApiFetch.mockResolvedValue({ ...JIMNY, listings: LISTINGS.filter((l) => l.trim !== "1.5 GLX") });
    await render(<LiveListingsResults site="autotrader" {...jprops} />);
    expect(await screen.findByText(/No adverts match these filters/)).toBeTruthy();
    expect(screen.getByTestId("live-listings-trim-own")).toBeTruthy();          // "1.5 GLX (0)"
    expect(screen.queryByTestId("live-listings-row")).toBeNull();
  });
});
