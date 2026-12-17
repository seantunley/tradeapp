import { afterEach, expect, jest, test } from "@jest/globals";
import { AccessibilityInfo, Image } from "react-native";
import { createElement } from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { availablePicks, changePick, matchMakes, orderMakes, pickKey, points, preferred, type Picks } from "@/src/redesign/give/picks";
import { pickLogo } from "@/src/redesign/give/pickLogos";
import { badgeIndex, warmPickerArt } from "@/src/redesign/give/PickerArt.web";
import grid from "@/assets/picker/makes.json";
import { collections, nextMake } from "@/src/redesign/give/makeDiscovery";
import { MakePicker, swipePage } from "@/src/redesign/give/MakePicker";

afterEach(() => { jest.restoreAllMocks(); });

test("the checked-in web sheet matches the source badges and compiled image", () => {
  const { sheetManifest } = require("../scripts/build-picker-art.cjs");
  expect(grid).toEqual(sheetManifest());
});

test("a rejected web sheet preload stops retries without disabling the body photos", async () => {
  const prefetch = jest.spyOn(Image, "prefetch").mockRejectedValueOnce(new Error("offline")).mockResolvedValue(true);
  try {
    warmPickerArt(false);
    await Promise.resolve();
    warmPickerArt(false);
    expect(prefetch).toHaveBeenCalledTimes(1);
    warmPickerArt(true);
    expect(prefetch).toHaveBeenCalledTimes(5);
  } finally {
    prefetch.mockRestore();
  }
});

test("familiar makes start the picker, popular slots respect visibility and related picks guide replacements", () => {
  const brands = ["AC", "BMW", "Abarth", "Volkswagen", "Mercedes-Benz", "Audi", "Toyota", "Ford",
    "Suzuki", "Hyundai", "Kia", "Nissan", "Renault", "Isuzu", "Volvo", "Chery"];
  const groups = collections(brands, ["Invisible", "VW", "Chery", "Chery"]);
  const opening = groups[0].names.slice(0, 12);
  expect(opening.slice(0, 7)).toEqual(["BMW", "Volkswagen", "Mercedes-Benz", "Audi", "Toyota", "Ford", "Chery"]);
  expect(groups[1].names).toEqual(["Volkswagen", "Chery"]);
  expect(groups.every(g => g.names.every(n => brands.includes(n)))).toBe(true);
  expect(nextMake(groups, opening, { bmw: 2 })).toBe("Volvo");
  expect(nextMake(groups, opening, { bmw: 2, volvo: -1 })).not.toBe("Volvo");
  expect(collections(["Meiya"], [])[0].names).toEqual(["Meiya"]);
});

test("twelve makes stay in place on resize, pass replaces just one and search reaches the whole catalogue", async () => {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValueOnce(true);
  const makes = Array.from({ length: 40 }, (_, i) => "Make " + i);
  const onPick = jest.fn();
  const screen = await render(createElement(MakePicker, { makes, picks: {}, onPick }));
  const resize = (width: number, height: number) =>
    fireEvent(screen.getByTestId("pick-area"), "layout", { nativeEvent: { layout: { width, height } } });
  const visible = () => screen.getAllByTestId(/^pick-make /).map(item => item.props.testID);
  const ids = makes.map(name => "pick-" + pickKey(name));
  await resize(339, 325);
  expect(visible()).toEqual(ids.slice(0, 12));
  await resize(915, 512);
  expect(visible()).toEqual(ids.slice(0, 12));
  await fireEvent(screen.getByTestId(ids[1]), "longPress");
  expect(visible()).toEqual([ids[0], ids[12], ...ids.slice(2, 12)]);
  await fireEvent.press(screen.getByText(/Undo pass/));
  expect(visible()).toEqual(ids.slice(0, 12));
  await fireEvent.press(screen.getByText("Search all 40"));
  await fireEvent.changeText(screen.getByLabelText("Search makes"), "Make 39");
  await fireEvent.press(screen.getByTestId("make-row-make 39"));
  expect(onPick).toHaveBeenLastCalledWith("make 39", false);
});

test("swiping crosses a single collection and ignores short and vertical gestures", () => {
  expect(swipePage(0, 12, -120, 14)).toBe(1);
  expect(swipePage(2, 12, 90, -15)).toBe(1);
  expect(swipePage(2, 12, -22, 0)).toBe(2);
  expect(swipePage(2, 12, 65, 84)).toBe(2);
  expect(swipePage(0, 12, 80, 0)).toBe(0);
  expect(swipePage(12, 12, -80, 0)).toBe(12);
  expect(swipePage(0, 0, -80, 0)).toBe(0);
});

test("each web cell maps to a native badge and search keeps the right identity", () => {
  expect(grid.names.length).toBeLessThanOrEqual(grid.side ** 2);
  grid.names.forEach((name, i) => {
    expect(badgeIndex(name)).toBe(i);
    expect(pickLogo(name)).toBeDefined();
  });
  for (const name of ["Birkin", "CAM", "CMC", "Everione", "Jiayuan", "Meiya", "Polarsun", "Soyat", "SRM", "US Truck"]) {
    expect(badgeIndex(name)).toBeDefined();
  }
  expect(badgeIndex("VW")).toBe(badgeIndex("Volkswagen"));
  expect(badgeIndex("Mercedes Benz")).toBe(badgeIndex("Mercedes-Benz"));
  expect(badgeIndex("Unknown")).toBeUndefined();
});

test("every catalogue make remains reachable, including newly added makes without badges", () => {
  const makes = ["Volkswagen", "Mercedes-Benz", "Citroen", "Land Rover", "MG", "Rolls-Royce",
    ...Array.from({ length: 120 }, (_, i) => "Make " + i)];
  const sorted = orderMakes(makes, [{ id: "1", make_name: "VW" }, { id: "2", make_name: "Volkswagen" },
    { id: "3", make_name: "Make 119" }, { id: "4", make_name: "Unlisted" }]);
  expect(sorted).toHaveLength(makes.length);
  expect(sorted.slice(0, 2)).toEqual(["Volkswagen", "Make 119"]);
  expect(matchMakes(sorted, "vw")).toEqual(["Volkswagen"]);
  expect(matchMakes(sorted, "CITROËN")).toEqual(["Citroen"]);
  expect(matchMakes(sorted, "Mercedes Benz")).toEqual(["Mercedes-Benz"]);
  expect(matchMakes(sorted, "landrover")).toEqual(["Land Rover"]);
  expect(matchMakes(sorted, "unlisted")).toEqual([]);
  expect(pickLogo("Make 119")).toBeUndefined();
  for (const make of makes.slice(0, 6)) expect(pickLogo(make)).toBeDefined();
  for (const make of makes) {
    const choice = { [pickKey(make)]: 2 } as Picks;
    const car = { id: "car", make_name: make };
    expect(points(car, choice)).toBe(36);
    expect(preferred([car, ...neutral(6)], choice).recommendations.size).toBe(0);
  }
});

test("fuzzy search never broadens a vote, and removing a retired make leaves other votes intact", () => {
  expect(points({ id: "a", make_name: " GWM " }, { haval: 2 })).toBe(0);
  expect(points({ id: "b", make_name: "SUV" }, { suv: 2 })).toBe(0);
  expect(points({ id: "c", make_name: "Citroën" }, { citroen: 1 })).toBe(4);
  expect(points({ id: "d", make_name: "Mercedes Benz" }, { "mercedes-benz": 2 })).toBe(36);
  expect(availablePicks({ old: 1, suv: 2, km3: -1, "land rover": 1 }, ["Land Rover"]))
    .toEqual({ suv: 2, km3: -1, "land rover": 1 });
});

const picks: Picks = { bakkie: 2, nissan: -1, volkswagen: 2, suv: 1, ford: 1, km0: 2, km1: 1 };

test("learning reorders peers but never promotes a pass above a favourite or fabricates an explanation", () => {
  const cars = [
    { id: "plain" },
    { id: "history", preference_bonus: 30 },
    { id: "pass", make_name: "Nissan", preference_bonus: 400 },
    { id: "favourite", body_type: "Bakkie", mileage: 1 },
  ];
  expect(preferred(cars, picks).res.map(c => c.id)).toEqual(["favourite", "history", "plain", "pass"]);
  expect(preferred(cars, picks, false).res.map(c => c.id)).toEqual(["favourite", "plain", "history", "pass"]);
  const feed = [...cars, ...neutral(16)];
  const { recommendations } = preferred(feed, picks);
  expect([...recommendations.keys()]).toEqual(["favourite", "history"]);
  expect(recommendations.get("favourite")).toEqual({
    top: true, title: "Top pick for you", detail: "Bakkie · Under 50k km",
  });
  expect(recommendations.get("history")?.detail).toMatch(/viewed or covered/);
  expect(preferred(feed, picks, false).recommendations.has("history")).toBe(false);
});

function neutral(count: number) {
  return Array.from({ length: count }, (_, i) => ({ id: "plain-" + i }));
}

test("one pick or one cover cannot badge a whole feed and passes always veto a badge", () => {
  const broad = neutral(20).map(car => ({ ...car, body_type: "SUV", preference_bonus: 12 }));
  expect(preferred(broad, picks).recommendations.size).toBe(0);
  const conflict = { id: "conflict", make_name: "Nissan", body_type: "Bakkie", mileage: 1, preference_bonus: 400 };
  const result = preferred([...broad, conflict], picks);
  expect(result.matches).toBe(20);
  expect(result.res[0].id).toBe("conflict"); // keep the favourite's place
  expect(result.recommendations.size).toBe(0);
  const history = [15, 16].map(n => ({ id: String(n), preference_bonus: n }));
  expect([...preferred([...history, ...neutral(12)], {}).recommendations.keys()]).toEqual(["16"]);
});

test("the strongest matches win the 15% allowance, independently of worklist priority", () => {
  const cars = [
    { id: "redo", needs_new_cover: true, make_name: "Ford", body_type: "SUV" },
    { id: "strong", make_name: "Ford", body_type: "SUV", preference_bonus: 3 },
    { id: "top", make_name: "VW", body_type: "SUV", mileage: 65000 },
    ...neutral(10),
  ];
  const small = preferred(cars, picks);
  expect(small.res[0].id).toBe("redo");
  expect([...small.recommendations.keys()]).toEqual(["top"]);
  expect(small.recommendations.get("top")?.top).toBe(true);
  const larger = preferred([...cars, { id: "more" }], picks);
  expect(larger.recommendations.get("strong")).toEqual({
    top: false, title: "We think you’ll like this", detail: "Ford · SUV",
  });
  expect(larger.recommendations.size).toBe(2);
});

test("round down with no minimum and keep tied badge choices stable when the input order changes", () => {
  for (const count of [0, 1, 6, 7, 13, 14, 20, 500]) {
    const cars = neutral(count).map(car => ({ ...car, make_name: "Ford", body_type: "SUV" }));
    const { recommendations, res } = preferred(cars, picks);
    expect(res).toEqual(cars);
    expect(recommendations.size).toBe(Math.floor(count * .15));
    expect(preferred([...cars].reverse(), picks).recommendations).toEqual(recommendations);
  }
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
  expect(preferred(cars, picks).res.map(c => c.id)).toEqual(["double", "fav", "tie", "conflict", "three likes", "neutral", "passed"]);
  expect(preferred(cars, {}).res).toEqual(cars);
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
