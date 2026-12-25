/** A regional manager's address (#1536): what it holds, and that an odd one opens the Overview. */
import { expect, test } from "@jest/globals";

import { placeOf, searchOf } from "@/src/redesign/regional/place";

const START = { page: "overview", dealership: null, cars: false, car: null, days: 30 };

test("each place has its own address, and the address opens it again", () => {
  for (const [search, place] of [
    ["", START],
    ["?page=profile", { ...START, page: "profile" }],
    ["?page=help", { ...START, page: "help" }],
    ["?dealership=D1", { ...START, dealership: "D1" }],
    ["?dealership=D1&cars=1", { ...START, dealership: "D1", cars: true }],
    ["?page=profile&days=60", { ...START, page: "profile", days: 60 }],
    ["?days=90", { ...START, days: 90 }],
    ["?dealership=D1&cars=1&car=c9&days=90", { ...START, dealership: "D1", cars: true, car: "c9", days: 90 }],
    ["?dealership=D1&cars=1&car=c+9", { ...START, dealership: "D1", cars: true, car: "c 9" }],
  ] as const) {
    expect(placeOf(search)).toEqual(place);
    expect(searchOf(place as never)).toBe(search);
  }
});

test("an unknown page, cars without a dealership and a car without its list open the Overview", () => {
  expect(placeOf("?page=billing")).toEqual(START);
  for (const days of ["45", "", "90x", "-30"]) expect(placeOf(`?days=${days}`)).toEqual(START);
  expect(placeOf("?cars=1&car=c9")).toEqual(START);
  expect(placeOf("?dealership=D1&car=c9")).toEqual({ ...START, dealership: "D1" });
});
