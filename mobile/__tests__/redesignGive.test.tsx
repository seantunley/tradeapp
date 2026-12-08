/** Dealer portal redesign (#211), Give cover browse: bands, filters, counts and "new since your last visit". */
import { describe, expect, it } from "@jest/globals";
import { alertsLabel, bandOf, browse, countLine, filtersOn, fuelOf, makeCounts, NO_FILTERS, savedMessage, timeLeft, transOf } from "@/src/redesign/give/filters";

const NOW = new Date("2026-12-03T10:00:00Z");
const cars = [
  { id: "a", make_name: "Toyota", model_name: "Hilux", year_registered: 2019, mileage: 86000, body_type: "Bakkie", transmission: "Manual",
    fuel_type: "Diesel", dealership_province: "Western Cape", created_at: "2026-12-02T09:00:00Z" },
  { id: "b", make_name: "BYD", model_name: "Atto 3", year_registered: 2023, mileage: 22000, body_type: "SUV", transmission: "Automatic",
    fuel_type: "Electric", dealership_province: "Gauteng", created_at: "2026-12-03T08:00:00Z" },
  { id: "c", make_name: "Toyota", model_name: "Corolla Cross", year_registered: 2022, mileage: 38000, body_type: "SUV", transmission: "CVT",
    fuel_type: "Petrol-Electric Hybrid", dealership_province: "Gauteng", created_at: "2026-11-20T08:00:00Z" },
];
const last = "2026-12-01T16:40:00Z";

describe("Give cover browse", () => {
  it("bands mileage for the car's age", () => {
    expect(bandOf(cars[0], NOW)).toBe(1); // 86 000 km over ~7.9 years: low
    expect(bandOf(cars[1], NOW)).toBe(0); // 22 000 km over ~3.9 years: very low
    expect(bandOf({ id: "x", year_registered: 2024, mileage: 90000 }, NOW)).toBe(4);
  });

  it("reads fuel and gearbox the way the filters name them", () => {
    expect(fuelOf(cars[2])).toBe("Hybrid");
    expect(transOf(cars[2])).toBe("Automatic");
  });

  it("splits new since the last visit from earlier, newest first", () => {
    const { res, fresh, older } = browse(cars, NO_FILTERS, "new", last);
    expect(res.map((c) => c.id)).toEqual(["b", "a", "c"]);
    expect(fresh.map((c) => c.id)).toEqual(["b", "a"]);
    expect(older.map((c) => c.id)).toEqual(["c"]);
    expect(browse(cars, NO_FILTERS, "km", null).fresh).toEqual([]); // first visit: nothing marked new
  });

  it("lists a car whose owner declined your cover first, under either sort (#460)", () => {
    const redo = cars.map((c) => (c.id === "c" ? { ...c, my_cover: { price_zar: 300000, status: "declined" } } : c));
    expect(browse(redo, NO_FILTERS, "new", last).res.map((c) => c.id)).toEqual(["c", "b", "a"]);
    expect(browse(redo, NO_FILTERS, "km", last).res.map((c) => c.id)).toEqual(["c", "b", "a"]);
  });

  it("filters and counts makes under the other filters", () => {
    const f = { ...NO_FILTERS, body: "SUV", make: ["Toyota"] };
    expect(browse(cars, f, "new", last).res.map((c) => c.id)).toEqual(["c"]);
    expect(makeCounts(cars, f, last)).toEqual([{ make: "BYD", n: 1 }, { make: "Toyota", n: 1 }]);
    expect(filtersOn(f)).toBe(2);
    expect(countLine(1, 2, "waiting")).toBe("1 car · 2 filters on waiting for your cover");
  });

  it("says how long a car stays open", () => {
    expect(timeLeft({ id: "x", open_until: "2026-12-17T10:00:00Z" }, NOW.getTime())).toBe("14d 0h left");
    expect(timeLeft({ id: "x", open_until: "2026-12-04T04:00:00Z" }, NOW.getTime())).toBe("18h left");
  });
});

describe("saved search alerts (#235)", () => {
  it("treats no channel chosen as no alerts, never as Push", () => {
    expect(alertsLabel(true, ["Push", "Email"])).toBe("Alerts: Push, Email");
    expect(alertsLabel(true, [])).toBe("Alerts off");
    expect(alertsLabel(false, ["Push"])).toBe("Alerts off");
    expect(savedMessage(["Push"])).toBe("Search saved. We'll ping you by Push when a matching car arrives.");
    expect(savedMessage([])).toBe("Search saved without alerts.");
  });
});
