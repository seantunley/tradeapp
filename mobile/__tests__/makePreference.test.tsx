import { expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Pressable } from "react-native";
import { FavouriteMake, MakePreference } from "@/src/redesign/give/Recommendation";
import type { GiveCar } from "@/src/redesign/give/filters";
import type { Give } from "@/src/redesign/give/useGiveCover";

async function show(make: string, picks: Record<string, number>, phone = false) {
  const tune = jest.fn();
  const open = jest.fn();
  const g = { tab: "waiting", savedOnly: false, picks, tune } as unknown as Give;
  const car = { id: "example", make_name: make } as GiveCar;
  await render(<Pressable onPress={open}><MakePreference phone={phone} car={car} g={g} /></Pressable>);
  return { tune, open };
}

it("keeps the name and neutral heart without a blank badge for an unknown make", async () => {
  await show("Example Motors", {});
  expect(screen.getByText("Example Motors")).toBeTruthy();
  expect(screen.getByTestId("make-heart-neutral", { includeHiddenElements: true })).toBeTruthy();
  expect(screen.queryByTestId("preference-logo", { includeHiddenElements: true })).toBeNull();
});

it("uses the saved like for an alias and stops a preference tap reaching the vehicle", async () => {
  const { tune, open } = await show("Mercedes Benz", { "mercedes-benz": 1 });
  expect(screen.getByTestId("preference-logo", { includeHiddenElements: true })).toBeTruthy();
  expect(screen.getByTestId("make-heart-liked", { includeHiddenElements: true })).toBeTruthy();
  const stopPropagation = jest.fn();
  await fireEvent.press(screen.getByLabelText("Change preference for Mercedes Benz, Liked"), { stopPropagation });
  expect(stopPropagation).toHaveBeenCalledTimes(1);
  expect(tune).toHaveBeenCalledWith("Mercedes Benz");
  expect(open).not.toHaveBeenCalled();
});

it("is a mark alone on the phone's card, large enough to press and named for its make", async () => {
  const { tune, open } = await show("Mercedes Benz", { "mercedes-benz": 1 }, true);
  expect(screen.queryByText("Mercedes Benz")).toBeNull(); // the card's heading names it
  const mark = screen.getByLabelText("Change preference for Mercedes Benz, Liked");
  expect(mark).toHaveStyle({ width: 44, height: 44 });
  await fireEvent.press(mark, { stopPropagation: jest.fn() });
  expect(tune).toHaveBeenCalledWith("Mercedes Benz");
  expect(open).not.toHaveBeenCalled();
});

it("stars only a favourite make on the car's page", async () => {
  const g = (vote: number, tab = "waiting") => ({ tab, savedOnly: false, picks: { toyota: vote } }) as unknown as Give;
  const car = { id: "example", make_name: "Toyota" } as GiveCar;
  const page = await render(<FavouriteMake car={car} g={g(2)} />);
  expect(screen.getByLabelText("Favourite make")).toBeTruthy();
  for (const other of [g(1), g(-1), g(2, "given")]) {
    await page.rerender(<FavouriteMake car={car} g={other} />);
    expect(screen.queryByLabelText("Favourite make")).toBeNull();
  }
});
