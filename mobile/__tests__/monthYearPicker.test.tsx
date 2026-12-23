/** #1499 (S7): the last service month and year. A browser reports each scroll of a wheel but never that the turn ended
 *  (react-native-web has no onMomentumScrollEnd), so Done must take the row the wheel stands on. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

jest.mock("@/src/components/PopupModal", () => ({ PopupModal: ({ children, visible }: any) => (visible ? children : null) }));

// eslint-disable-next-line import/first
import MonthYearPicker from "@/src/components/MonthYearPicker";

const picked = jest.fn();
const years = Array.from({ length: 26 }, (_, i) => new Date().getFullYear() - i);
const scrollTo = (id: string, y: number) => fireEvent.scroll(screen.getByTestId(id), { nativeEvent: { contentOffset: { x: 0, y } } });
const turn = async (id: string, row: number) => { for (const part of [0.4, 0.8, 1]) await scrollTo(id, Math.round(row * 44 * part)); };
const press = (id: string) => fireEvent.press(screen.getByTestId(id));
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 200)); });
const open = (value: string | null) => render(<MonthYearPicker visible value={value} onSelect={picked} onClose={() => {}} />);
beforeEach(() => { picked.mockClear(); });

it("Done takes the month and year the wheels were turned to, at once and after they settle", async () => {
  await open("2024-06-01");
  await turn("monthyear-month", 2);
  await turn("monthyear-year", years.indexOf(2021));
  await press("monthyear-confirm");
  expect(picked).toHaveBeenLastCalledWith("2021-03-01");
  await settled();
  expect(screen.getByText("2021")).toHaveStyle({ fontWeight: "800" }); // and shows it as the chosen row
  await press("monthyear-confirm");
  expect(picked).toHaveBeenLastCalledWith("2021-03-01");
});

it("an untouched wheel keeps the value it opened with", async () => {
  await open("2024-06-01");
  await press("monthyear-confirm");
  expect(picked).toHaveBeenLastCalledWith("2024-06-01");
  await turn("monthyear-year", years.indexOf(2020));
  await press("monthyear-confirm");
  expect(picked).toHaveBeenLastCalledWith("2020-06-01");
});

it("a tapped row counts while the wheel still turns to it, and a later turn wins over it", async () => {
  await open("2024-06-01");
  await fireEvent.press(screen.getByText("March"));
  await scrollTo("monthyear-month", 4 * 44); // on its way
  await press("monthyear-confirm");
  expect(picked).toHaveBeenLastCalledWith("2024-03-01");
  await turn("monthyear-month", 2);
  await settled();
  await turn("monthyear-month", 10);
  await press("monthyear-confirm");
  expect(picked).toHaveBeenLastCalledWith("2024-11-01");
});
