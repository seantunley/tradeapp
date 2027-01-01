/**
 * The phone's Give cover list keeps the car being read where it is when a live update adds or removes cars above it (#1673),
 * remembers the photos it has shown, and its car page's photo is swiped or tapped, never both.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { PanResponder, Platform } from "react-native";

import { Pictures } from "@/src/redesign/give/CoverPicture";
import { KeepPlace, RowHeights } from "@/src/redesign/give/KeepPlace";
import { Gallery } from "@/src/redesign/give/OpenCar";

const os = Platform.OS;
/** The browser's list, as far as `KeepPlace` looks at it: 500 high cars, drawn only near the screen. */
const TALL = 500, TOP = 100;
let order: string[] = [];
let drawn: (id: string) => boolean = () => true;
let box: any;
let frames: (() => void)[] = [];
const top = (id: string) => TOP + order.indexOf(id) * TALL - box.scrollTop;
const frame = () => { const run = frames; frames = []; run.forEach(step => step()); };

beforeEach(() => {
  Platform.OS = "web";
  drawn = () => true;
  frames = [];
  box = {
    scrollTop: 0,
    getBoundingClientRect: () => ({ top: TOP }),
    querySelectorAll: () => order.filter(drawn).map(id => ({
      dataset: { car: id }, getBoundingClientRect: () => ({ top: top(id), bottom: top(id) + TALL, height: TALL }),
    })),
  };
  jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation(step => frames.push(step as () => void));
  jest.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => { frames = []; });
});
afterEach(() => { Platform.OS = os; jest.restoreAllMocks(); });

/** The list with `ids`. `order` is what the browser has drawn, which a new render changes. */
const list = (ids: string[], shown = "waiting") => {
  const Cars = () => { React.useLayoutEffect(() => { order = ids; }); return null; };
  return <KeepPlace ids={ids} list={shown} scroller={() => box}><Cars /></KeepPlace>;
};
async function reading(ids: string[], id: string) {
  const page = await render(list(ids));
  box.scrollTop = ids.indexOf(id) * TALL + 40;
  return page;
}

describe("a live update on the phone's list", () => {
  it("leaves the car being read where it is when others come in above it", async () => {
    const page = await reading(["a", "b", "c", "d"], "c");
    const at = top("c");
    await page.rerender(list(["x", "y", "a", "b", "c", "d"]));
    expect(top("c")).toBe(at);
  });

  it("holds the next car still when the one being read leaves", async () => {
    const page = await reading(["a", "b", "c", "d"], "c");
    const at = top("d");
    await page.rerender(list(["x", "a", "b", "d"]));
    expect(top("d")).toBe(at);
  });

  it("keeps holding it while the cars around it are drawn and measured, and through a second update", async () => {
    const page = await reading(["a", "b", "c", "d"], "c");
    const at = top("c");
    await page.rerender(list(["x", "a", "b", "c", "d"]));
    box.scrollTop += 0;
    order = ["x", "x2", "a", "b", "c", "d"]; // a row above grew
    frame();
    expect(top("c")).toBe(at);
    order = ["x", "x2", "x3", "a", "b", "c", "d"]; // and again, with another update before it was put right
    await page.rerender(list(["new", "x", "x2", "x3", "a", "b", "c", "d"]));
    expect(top("c")).toBe(at);
  });

  it("goes to about where the car is when too many came in for it to be drawn", async () => {
    const page = await reading(["a", "b", "c"], "c");
    const at = top("c");
    drawn = id => Math.abs(top(id)) < 2000;
    const many = Array.from({ length: 30 }, (_, i) => "n" + i);
    await page.rerender(list([...many, "a", "b", "c"]));
    expect(top("c")).toBe(at);
  });

  it("lets go as soon as the dealer scrolls, and after the car has stood still", async () => {
    const page = await reading(["a", "b", "c", "d"], "c");
    await page.rerender(list(["x", "a", "b", "c", "d"]));
    box.scrollTop += 300;
    const at = box.scrollTop;
    frame();
    frame();
    expect(box.scrollTop).toBe(at);
    expect(frames).toHaveLength(0);
    await page.rerender(list(["y", "x", "a", "b", "c", "d"]));
    for (let i = 0; i < 20; i++) frame();
    expect(frames).toHaveLength(0);
  });

  it("starts another list, search or order afresh", async () => {
    const page = await reading(["a", "b", "c"], "c");
    const at = box.scrollTop;
    await page.rerender(list(["x", "a", "b", "c"], "given"));
    expect(box.scrollTop).toBe(at);
  });

  it("lets go of the car it was holding when the order changes before it has stood still", async () => {
    const page = await render(list(["a", "b", "c", "d"]));
    await page.rerender(list(["a", "b", "c", "d"])); // a refresh, at the top
    expect(frames).toHaveLength(1);
    await page.rerender(list([], "waiting, lowest mileage")); // its answer isn't in yet
    await page.rerender(list(["d", "c", "b", "a"], "waiting, lowest mileage"));
    for (let i = 0; i < 20; i++) frame();
    expect(box.scrollTop).toBe(0);
  });

  it("stops holding when none of the cars on screen are left", async () => {
    const page = await reading(["a", "b", "c"], "a");
    await page.rerender(list(["x", "a", "b", "c"]));
    await page.rerender(list(["y", "z"]));
    expect(frames).toHaveLength(0);
  });
});

it("gives the list each car's own height, and the usual one until it is measured", () => {
  const heights = new RowHeights();
  const data = ["a", "b", "c"].map(id => ({ id }));
  heights.set("head", 200);
  heights.set("tools", 100);
  const at = (rows: { id: string }[], i: number) => { const { length, offset } = heights.at([{ data: rows }], i); return [offset, length]; };
  heights.set("a", 400);
  heights.set("b", 600);
  expect([0, 1, 2, 3, 4].map(i => at(data, i))).toEqual([[200, 100], [300, 400], [700, 600], [1300, 500], [1800, 0]]);
  heights.set("foot", 60);
  const later = [{ id: "new" }, ...data];
  expect([1, 2, 3, 5].map(i => at(later, i))).toEqual([[300, 500], [800, 400], [1200, 600], [2300, 60]]); // by car, not by row
  expect(heights.at([{ data: later }], 99).length).toBe(0);
  // "a" ends at 700 and is read until less than 150 of it is left, as `KeepPlace` has it.
  expect([0, 549, 550, 1149, 1150, 5000].map(y => heights.reading(data, y))).toEqual(["a", "a", "b", "b", "c", null]);
});

it("remembers the last 40 photos by car and by the photo's own mark", () => {
  const photo = (i: number | string) => "data:image/jpeg;base64," + i;
  const pictures = new Pictures();
  const car = (i: number, rev = "r1") => ({ id: "v" + i, thumbnail_rev: rev, thumbnail_pending: true });
  for (let i = 0; i < 40; i++) pictures.keep(car(i), photo(i));
  expect(pictures.get(car(0))).toBe(photo(0)); // a refreshed row is a new object
  expect(pictures.get(car(0, "r2"))).toBeUndefined(); // the photo was replaced
  pictures.keep(car(40), photo(40));
  expect(pictures.get(car(0))).toBeUndefined();
  expect(pictures.get(car(1))).toBe(photo(1));
  pictures.keep(car(1), "https://example.test/link.jpg"); // never a link
  expect(pictures.get(car(1))).toBe(photo(1));
  const plain = { id: "old", thumbnail_pending: true }; // an older server marks nothing
  pictures.keep(plain, photo("old"));
  expect(pictures.get(plain)).toBe(photo("old"));
  expect(pictures.get({ ...plain })).toBeUndefined();
});

it("swipes the car page's photo one at a time, ignores a scroll, and doesn't enlarge it on letting go", async () => {
  const create = jest.spyOn(PanResponder, "create");
  const setOpen = jest.fn();
  const photos = ["Front", "Rear", "Side"].map(label => ({ label, uri: "https://example.test/" + label }));
  const now = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
  await render(<Gallery swipe warmNext title="Car" thumbs={false} photos={photos} preview={{ open: false, setOpen, arrowsOnPhoto: true }} />);
  const touch = (dx: number, dy = 0, numberActiveTouches = 1) => ({ dx, dy, numberActiveTouches }) as never;
  const swipe = (dx: number, dy = 0, fingers = 1) => act(async () => {
    const { onMoveShouldSetPanResponderCapture, onPanResponderRelease } = create.mock.calls.at(-1)![0];
    if (onMoveShouldSetPanResponderCapture!({} as never, touch(dx, dy, fingers))) onPanResponderRelease!({} as never, touch(0));
  });
  const at = (text: string) => expect(screen.getByLabelText("Car, " + text, { includeHiddenElements: true })).toBeTruthy();
  const load = () => act(async () => {
    for (const image of screen.container.queryAll((n: any) => !!n.props.source?.uri)) await fireEvent(image, "load");
  });
  expect(screen.queryByLabelText("Next photo")).toBeNull(); // no arrows on it
  await swipe(20, 90); // scrolling the page
  await swipe(-90, 0, 2); // pinching
  await load();
  at("Front");
  await swipe(-90);
  await load();
  expect(screen.getByText("2 / 3")).toBeTruthy();
  const enlarge = screen.getByLabelText("Enlarge vehicle photos");
  await fireEvent.press(enlarge); // the click a mouse makes as it lets go
  expect(setOpen).not.toHaveBeenCalled();
  now.mockReturnValue(1_000_500);
  await fireEvent.press(enlarge);
  expect(setOpen).toHaveBeenCalledWith(true);
  await swipe(90);
  await load();
  expect(screen.getByText("1 / 3")).toBeTruthy();
});
