import { afterEach, expect, jest, test } from "@jest/globals";
import { AccessibilityInfo, Image } from "react-native";
import { createElement } from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { availablePicks, changePick, matchMakes, orderMakes, pickKey, points, preferred, reason, type Picks } from "@/src/redesign/give/picks";
import { pickLogo } from "@/src/redesign/give/pickLogos";
import { badgeIndex, warmPickerArt } from "@/src/redesign/give/PickerArt.web";
import grid from "@/assets/picker/makes.json";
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

test("twelve makes stay on the same page across phone and desktop layouts", async () => {
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValueOnce(true);
  const makes = Array.from({ length: 40 }, (_, i) => "Make " + i);
  const screen = await render(createElement(MakePicker, { makes, picks: {}, onPick: () => {} }));
  const resize = (width: number, height: number) =>
    fireEvent(screen.getByTestId("pick-area"), "layout", { nativeEvent: { layout: { width, height } } });
  const visible = () => screen.getAllByTestId(/^pick-make /).map(item => item.props.testID);
  const ids = makes.map(name => "pick-" + pickKey(name));
  await resize(339, 325);
  expect(visible()).toEqual(ids.slice(0, 12));
  await fireEvent.press(screen.getByText(/More/));
  expect(screen.getByText("13–24 of 40").props.accessibilityLiveRegion).toBe("polite");
  for (const [w, h] of [[284, 325], [354, 415], [809, 332], [915, 512]]) {
    await resize(w, h);
    expect(visible()).toEqual(ids.slice(12, 24));
  }
  await fireEvent.press(screen.getByText(/More/));
  expect(visible()).toEqual(ids.slice(24, 36));
  await fireEvent.press(screen.getByText(/More/));
  expect(visible()).toEqual(ids.slice(36));
  await fireEvent.press(screen.getByText(/Prev/));
  expect(visible()).toEqual(ids.slice(24, 36));
  await fireEvent.changeText(screen.getByLabelText("Search makes"), "Make 17");
  expect(visible()).toEqual([ids[17]]);
  await fireEvent.press(screen.getByText("Clear"));
  expect(visible()).toEqual(ids.slice(0, 12));
});

test("swiping crosses a single page and ignores short and vertical gestures", () => {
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
    expect(reason(car, choice, false)?.detail).toEqual(make);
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
