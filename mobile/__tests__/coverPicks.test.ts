import { expect, test } from "@jest/globals";
import { changePick, points, preferred, reason, type Picks } from "@/src/redesign/give/picks";

const picks: Picks = { bakkie: 2, nissan: -1, volkswagen: 2, suv: 1, ford: 1, km0: 2, km1: 1 };

test("learning reorders peers but never promotes a pass above a favourite or fabricates an explanation", () => {
  const cars = [
    { id: "plain" },
    { id: "history", preference_bonus: 30 },
    { id: "pass", make_name: "Nissan", preference_bonus: 400 },
    { id: "favourite", body_type: "Bakkie", mileage: 1 },
  ];
  expect(preferred(cars, picks).map(c => c.id)).toEqual(["favourite", "history", "plain", "pass"]);
  expect(preferred(cars, picks, false).map(c => c.id)).toEqual(["favourite", "plain", "history", "pass"]);
  expect(reason(cars[0], picks, true)).toBeNull();
  expect(reason(cars[1], picks, true)?.detail).toMatch(/viewed or covered/);
  expect(reason(cars[2], picks, true)).toBeNull();
  expect(reason(cars[3], picks, true)?.detail).toBe("Bakkie · Under 50k km");
  expect(reason({ ...cars[3], make_name: "Nissan" }, picks, true)?.detail).toMatch(/Passed on Nissan/);
});

test("clean favourites, conflicting favourites, likes, neutral, passes. Reordering retains every car", () => {
  const cars = [
    { id: "passed", make_name: "NISSAN" },
    { id: "neutral", mileage: undefined },
    { id: "three likes", make_name: "Ford", body_type: "SUV", mileage: 50000 },
    { id: "conflict", make_name: "Nissan", mileage: 49000, body_type: "Bakkie" },
    { id: "fav", make_name: " vw " },
    { id: "double", make_name: "Volkswagen", mileage: 0 },
    { id: "tie", make_name: "VW" },
  ];
  expect(preferred(cars, picks).map(c => c.id)).toEqual(["double", "fav", "tie", "conflict", "three likes", "neutral", "passed"]);
  expect(preferred(cars, {})).toEqual(cars);
  expect(cars[0].id).toBe("passed");
});

test("absolute odometer bands are half-open, without an age dependency", () => {
  const kmPicks: Picks = { km0: 2, km1: 1, km2: -1, km3: 1, km4: 2 };
  expect([null, undefined, -1, 0, 49999, 50000, 99999, 100000, 149999, 150000, 199999, 200000, 410000]
    .map(mileage => points({ id: "a", mileage: mileage ?? undefined }, kmPicks)))
    .toEqual([0, 0, 0, 36, 36, 4, 4, -1, -1, 4, 4, 36, 36]);
});

test("tap cycles through like, favourite, neutral. Hold toggles pass", () => {
  let p: Picks = {};
  for (const value of [1, 2, undefined]) {
    p = changePick(p, "km0", false);
    expect(p.km0).toBe(value);
  }
  p = changePick(p, "km0", true);
  expect(p).toEqual({ km0: -1 });
  expect(changePick(p, "km0", true)).toEqual({});
});
