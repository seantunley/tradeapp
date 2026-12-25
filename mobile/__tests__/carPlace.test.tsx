/**
 * Where a car would fit in a market list (#1532): a place worked out from the adverts on screen, never a
 * price; a rough guide when the list can't say much, and no place on fewer than five adverts.
 */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";

import { placeOf } from "@/src/features/vehicle/carPlace";

const mockApiFetch = jest.fn<(path: string) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const { LiveListingsResults } = require("@/src/components/vehicle/LiveListingsResults");
const { Overlays } = require("@/src/redesign/vehicle/Overlays");

/** Adverts whose price falls R2 a kilometre, cheapest (highest mileage) first: 100 000 km, 95 000 km, ... */
const falling = (n: number) => Array.from({ length: n }, (_, i) => ({ price: 700000 + i * 10000, mileage_km: 100000 - i * 5000 }));

test("the car goes where its mileage puts it among prices that follow mileage", () => {
  const list = falling(12);
  expect(placeOf(list, 82000)).toEqual({ adverts: 12, at: 4, below: 4, above: 8, give: 1, rough: null }); // after 85 000, before 80 000
  expect(placeOf(list, 300000)).toMatchObject({ at: 0, below: 0 });
  expect(placeOf(list, 10)).toMatchObject({ at: 12, below: 12 });
});

test("adverts without a price or a mileage keep their row but don't place the car", () => {
  const list = [{ price: null, mileage_km: 20000 }, ...falling(12)];
  list.splice(3, 0, { price: 715000, mileage_km: null as unknown as number });
  expect(placeOf(list, 82000)).toMatchObject({ adverts: 12, below: 4, at: 6 });
});

test("one odd price moves nothing, and more kilometres never move the car up", () => {
  const list = falling(12);
  list[6] = { ...list[6], mileage_km: 400000 };
  expect(placeOf(list, 82000).below).toBe(4);
  const rising = falling(12).map((l, i) => ({ ...l, mileage_km: 20000 + i * 5000 }));
  expect(placeOf(rising, 200000).at).toBe(placeOf(rising, 10).at);
});

test("few adverts or prices that don't follow mileage make it a rough guide; under five there is no place", () => {
  expect(placeOf(falling(4), 82000)).toMatchObject({ adverts: 4, at: null });
  expect(placeOf(falling(5), 82000)).toMatchObject({ at: 4, rough: "few" });
  const loose = [60, 20, 90, 40, 70, 30, 80, 50, 25, 65].map((k, i) => ({ price: 200000 + i * 5000, mileage_km: k * 1000 }));
  expect(placeOf(loose, 55000).rough).toBe("loose");
});

test("adverts level with the car's place are counted on their own, never as listed for more", () => {
  const same = Array.from({ length: 8 }, (_, i) => ({ price: 200000, mileage_km: 100000 - i * 5000 }));
  expect(placeOf(same, 82000)).toMatchObject({ adverts: 8, at: 0, below: 0, above: 0 });
  expect(placeOf(falling(9), 80000)).toMatchObject({ at: 4, below: 4, above: 4, give: 1 }); // the middle advert's own mileage
  const thirds = Array.from({ length: 9 }, (_, i) => ({ price: 200000 + i * 10000, mileage_km: 100000 - i * 3000 })); // R3.33 a kilometre
  expect(placeOf(thirds, 88000)).toMatchObject({ below: 4, above: 4 });
});

const link = (n: number) => `https://www.autotrader.co.za/car-for-sale/ford/ranger/raptor/${n}`;
const row = (l: { price: number; mileage_km: number }, n: number, extra = {}) => ({
  year: 2023, variant: `Raptor ${n}`, colour: null, location: "Durban", url: link(n), exact: true, photo: null, transmission: "Automatic",
  fuel: "Petrol", body: null, seller: "A Motors", note: null, match: "exact", unconfirmed: [], ...l, ...extra,
});
const props = { site: "autotrader", make: "FORD", model: "RANGER", derivative: "3.0 Raptor", year: 2023, carYear: 2023, fuel: "Petrol",
  transmission: "Automatic", colors: {} };
const car = { title: "2023 Ford Ranger 3.0 Raptor", mileage: 60000, own: true };
const serve = (listings: unknown[]) => mockApiFetch.mockImplementation(async (p) => (p.startsWith("/api/live-listings/details?")
  ? { status: "ok", adverts: {} } : { status: "ok", site: "x", search_url: "", total_on_site: listings.length, listings }));
const ROWS = /^(live-listings-row|car-place-row)$/;
const order = () => screen.getAllByTestId(ROWS).map((r) => (r.props.testID === "car-place-row" ? "car" : "advert"));
beforeEach(() => { mockApiFetch.mockReset(); });

test("the car's row sits between the adverts, says it is no price, and the adverts next to it load their details", async () => {
  serve(falling(20).map((l, i) => row({ ...l, mileage_km: 200000 - i * 10000 }, i)));
  await render(<LiveListingsResults {...props} placed={{ ...car, mileage: 84000 }} />);
  const mine = await screen.findByTestId("car-place-row");
  expect(order().indexOf("car")).toBe(12); // after the 90 000 km advert, before the 80 000 km one
  within(mine).getByText(car.title);
  within(mine).getByText("12 adverts listed for less, 8 for more. Placed by its mileage among 20 adverts for the same derivative and year, give or take 1 place.");
  for (const part of [mine, screen.getByTestId("car-place-note")]) {
    within(part).getByText(/It isn’t a suggested selling price\./);
    expect(within(part).queryByText(/R\s?\d/)).toBeNull();
  }
  await waitFor(() => expect(mockApiFetch.mock.calls).toHaveLength(2));
  expect(new URLSearchParams(mockApiFetch.mock.calls[1][0].split("?")[1]).getAll("advert")).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map(link));

  await fireEvent.press(screen.getByTestId("live-listings-match-all")); // other cars in the list: the place no longer holds
  expect(screen.queryByTestId("car-place-row")).toBeNull();
  expect(screen.queryByTestId("car-place-note")).toBeNull();
});

test.each([
  ["all level", [74, 74, 74, 74, 74, 74, 74, 74], "all 8 adverts have the same asking price, so there is no one place among them."],
  ["one level", [70, 71, 72, 73, 74, 75, 76, 77, 78], "4 adverts listed for less, 4 for more and 1 level with this spot."],
  ["several level", [70, 71, 74, 74, 74, 75, 76, 77, 78], "2 adverts listed for less, 4 for more and 3 level with this spot."],
  ["level at the bottom", [74, 74, 74, 75, 76, 77, 78, 79], "none listed for less, 5 for more and 3 level with this spot."],
])("%s: the note and the row say so without a price", async (_, tens, said) => {
  serve(tens.map((t, i) => row({ price: t * 10000, mileage_km: car.mileage - (t - 74) * 5000 }, i))); // R2 a kilometre: the car belongs at 74
  await render(<LiveListingsResults {...props} placed={car} />);
  const mine = await screen.findByTestId("car-place-row"), note = screen.getByTestId("car-place-note");
  expect(note).toHaveTextContent(`Where your car would fit in: ${said}`, { exact: false });
  expect(mine).toHaveTextContent(`${said[0].toUpperCase()}${said.slice(1)}`, { exact: false });
  for (const part of [mine, note]) expect(within(part).queryByText(/R\s?\d/)).toBeNull();
});

test("on too few adverts a line says so, and without a car or its mileage nothing is added", async () => {
  serve(falling(3).map((l, i) => row(l, i)));
  const view = await render(<LiveListingsResults {...props} placed={car} />);
  within(await screen.findByTestId("car-place-none")).getByText("There are only 3 adverts for the same derivative and year, too few to go by.");
  expect(screen.queryByTestId("car-place-row")).toBeNull();
  for (const placed of [null, { ...car, mileage: null }]) {
    await view.rerender(<LiveListingsResults {...props} placed={placed} />);
    expect(screen.queryByTestId("car-place-none")).toBeNull();
  }
});

test("the car page places the car for its own dealership only", async () => {
  serve(falling(12).map((l, i) => row(l, i)));
  const sub = { id: "s1", make_name: "FORD", model_name: "RANGER", derivative_name: "3.0 Raptor", year: 2023, fuel_type: "Petrol", transmission: "Automatic", mileage: 60000 };
  const v = { sub, liveListingsOpen: true, liveListingsBrand: "autotrader", carouselIdx: null, confirmReport: null, viewingReport: null };
  const view = await render(<Overlays v={{ ...v, isOwningDealer: true }} />);
  within(await screen.findByTestId("car-place-row")).getByText(/2023 Ford Ranger/i);
  await view.rerender(<Overlays v={{ ...v, isOwningDealer: false }} />);
  expect(await screen.findAllByTestId("live-listings-row")).toHaveLength(12);
  expect(screen.queryByTestId("car-place-row")).toBeNull();
});
