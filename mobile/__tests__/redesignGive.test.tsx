/** Dealer portal redesign (#211), Give cover browse: bands, filters, counts and "new since your last visit". */
import { describe, expect, it } from "@jest/globals";
import { deadlineRows, type DeadlineCar } from "@/src/redesign/give/feedDeadlines";
import { alertsLabel, bandOf, browse, countLine, filtersOn, FIRST_SORT, fuelOf, makeCounts, nextSort, NO_FILTERS, savedMessage, sortGive, timeLeft, transOf } from "@/src/redesign/give/filters";
import { ago } from "@/src/redesign/format";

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
  it("separates the feed deadline from whether an offer is still standing", () => {
    const now = Date.parse("2026-12-10T13:00:00Z");
    const car = (id: string, open_until: string, can_place_cover: boolean, status = "active"): DeadlineCar => ({
      id, open_until, can_place_cover, created_at: "2026-11-27T00:00:00Z",
      my_cover: { id, price_zar: 350000, status, created_at: "2026-12-05T10:00:00Z" },
    });
    const rows = deadlineRows({
      cars: [
        car("soon", "2026-12-11T00:00:00Z", true),
        car("stood", "2026-12-10T12:00:00Z", false),
        car("closedEarly", "2026-12-11T05:00:00Z", false, "accepted"),
        car("later", "2026-12-12T12:00:00Z", true),
      ],
      standing: new Set(["soon", "stood", "later"]),
      truncated: false,
    }, now);
    expect(Object.fromEntries(rows.map(row => [row.id, row.group]))).toEqual({
      soon: "soon", stood: "off", closedEarly: "history", later: "later",
    });
    expect(rows.find(row => row.id === "stood")?.standing).toBe(true);
    expect(rows.find(row => row.id === "closedEarly")?.elapsed).toBeNull();
  });

  it("filters by a stored Trust Report and includes older cards without the flag under Without", () => {
    const rows = [{ ...cars[0], has_trust_report: true }, { ...cars[1], has_trust_report: false }, cars[2]];
    expect(browse(rows, NO_FILTERS, last).res).toHaveLength(3);
    expect(browse(rows, { ...NO_FILTERS, reports: "with" }, last).res.map(c => c.id)).toEqual([cars[0].id]);
    expect(browse(rows, { ...NO_FILTERS, reports: "without" }, last).res.map(c => c.id)).toEqual([cars[1].id, cars[2].id]);
    expect(filtersOn({ ...NO_FILTERS, reports: "with" })).toBe(1);
  });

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
    const { res, fresh, older } = browse(cars, NO_FILTERS, last);
    expect(res.map((c) => c.id)).toEqual(["b", "a", "c"]);
    expect(fresh.map((c) => c.id)).toEqual(["b", "a"]);
    expect(older.map((c) => c.id)).toEqual(["c"]);
    expect(browse(cars, NO_FILTERS, null).fresh).toEqual([]); // first visit: nothing marked new
  });

  it("lists a car whose owner declined your cover first (#460)", () => {
    const redo = cars.map((c) => (c.id === "c" ? { ...c, my_cover: { price_zar: 300000, status: "declined" } } : c));
    expect(browse(redo, NO_FILTERS, last).res.map((c) => c.id)).toEqual(["c", "b", "a"]);
  });

  it("sorts the desktop table by a column head, as the prototype's gsort (#622)", () => {
    const title = (c: { make_name?: string; model_name?: string }) => `${c.make_name} ${c.model_name}`;
    const rows = [
      { ...cars[0], tu_values_trade: 300000, open_until: "2026-12-10T10:00:00Z" },
      { ...cars[1], tu_values_trade: null, open_until: "2026-12-05T10:00:00Z" },
      { ...cars[2], tu_values_trade: 280000 }, // out of the feed: no open_until
    ];
    const ids = (s: Parameters<typeof sortGive>[1]) => sortGive(rows, s, title).map((c) => c.id);
    expect(FIRST_SORT).toEqual({ key: "left", dir: 1 });
    expect(ids(FIRST_SORT)).toEqual(["b", "a", "c"]); // leaving soonest first; out of the feed last
    expect(ids({ key: "km", dir: 1 })).toEqual(["b", "c", "a"]);
    expect(ids({ key: "km", dir: -1 })).toEqual(["a", "c", "b"]);
    expect(ids({ key: "trade", dir: -1 })).toEqual(["a", "c", "b"]); // no trade value: last either way
    expect(ids({ key: "trade", dir: 1 })).toEqual(["c", "a", "b"]);
    expect(ids({ key: "car", dir: 1 })).toEqual(["b", "c", "a"]);
    expect(nextSort(FIRST_SORT, "left")).toEqual({ key: "left", dir: -1 }); // the same head turns the order round
    expect(nextSort({ key: "left", dir: -1 }, "km")).toEqual({ key: "km", dir: 1 }); // another head starts ascending
  });

  it("filters and counts makes under the other filters", () => {
    const f = { ...NO_FILTERS, body: "SUV", make: ["Toyota"] };
    expect(browse(cars, f, last).res.map((c) => c.id)).toEqual(["c"]);
    expect(makeCounts(cars, f, last)).toEqual([{ make: "BYD", n: 1 }, { make: "Toyota", n: 1 }]);
    expect(filtersOn(f)).toBe(2);
    expect(countLine(1, 2, "waiting")).toBe("1 car · 2 filters on waiting for your cover");
  });

  it("counts repeated makes, preserves zeroes and skips unnamed cars in one pass", () => {
    const rows = [...cars, { ...cars[0], id: "d" }, { id: "unnamed" }];
    expect(makeCounts(rows, { ...NO_FILTERS, make: ["BYD"], body: "Bakkie" }, last))
      .toEqual([{ make: "BYD", n: 0 }, { make: "Toyota", n: 2 }]);
  });

  it("says how long a car stays open", () => {
    expect(timeLeft({ id: "x", open_until: "2026-12-17T10:00:00Z" }, NOW.getTime())).toBe("14d 0h left");
    expect(timeLeft({ id: "x", open_until: "2026-12-04T04:00:00Z" }, NOW.getTime())).toBe("18h left");
    expect(timeLeft({ id: "x", open_until: "2026-12-03T10:59:00Z" }, NOW.getTime())).toBe("59m left");
    expect(timeLeft({ id: "x", open_until: "2026-12-03T10:00:01" }, NOW.getTime())).toBe("1m left");
    expect(timeLeft({ id: "x", open_until: "2026-12-03T09:59:00Z" }, NOW.getTime())).toBe("Covers closed");
    expect(timeLeft({ id: "x", can_place_cover: false }, NOW.getTime())).toBe("Covers closed");
    expect(timeLeft({ id: "x", can_place_cover: true }, NOW.getTime())).toBe("Deadline unavailable");
  });

  it("uses the same instant for UTC, a SAST offset and legacy zone-less UTC", () => {
    for (const at of ["2026-12-03T09:00:00Z", "2026-12-03T11:00:00+02:00", "2026-12-03T09:00:00"]) {
      expect(ago(at, NOW.getTime())).toBe("1h ago");
    }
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
