import React from "react";
import { AppState } from "react-native";
import { act, render, screen } from "@testing-library/react-native";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { DadJoke } from "@/src/redesign/DealerSidebar";
import { jokeOfTheDay } from "@/src/redesign/dadJokes";

jest.mock("expo-router", () => ({ Link: () => null, usePathname: () => "/", useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: null }) }));


/** #846 review: the sidebar stays mounted, so the joke must roll over at SAST midnight (22:00 UTC) by itself. */
const evening = Date.parse("2026-12-11T21:59:00Z");   // 23:59 SAST
const nextDay = Date.parse("2026-12-11T22:00:30Z");   // just after 00:00 SAST, 12 Dec

beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(evening); });
afterEach(() => { jest.useRealTimers(); });

it("rolls the joke over at SAST midnight while it stays mounted", async () => {
  const view = await render(<DadJoke />);
  expect(screen.getByText(jokeOfTheDay(evening)[0])).toBeTruthy();
  await act(async () => { jest.advanceTimersByTime(nextDay - evening + 1_000); });
  expect(screen.getByText(jokeOfTheDay(nextDay)[0])).toBeTruthy();
  expect(screen.queryByText(jokeOfTheDay(evening)[0])).toBeNull();
  const cleared = jest.spyOn(global, "clearTimeout");
  await view.unmount();
  expect(cleared).toHaveBeenCalled(); // the rollover timer is cleaned up
  cleared.mockRestore();
});

it("catches up when the app comes back to the front after midnight", async () => {
  const listeners: (() => void)[] = [];
  const add = jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, fn: () => void) => {
    listeners.push(fn);
    return { remove: () => listeners.splice(listeners.indexOf(fn), 1) };
  }) as any);
  try {
    await render(<DadJoke />);
    Object.defineProperty(AppState, "currentState", { value: "background", configurable: true });
    await act(async () => { listeners.forEach((fn) => fn()); });
    jest.setSystemTime(nextDay);   // the device slept through midnight: no timer has fired
    Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
    await act(async () => { listeners.forEach((fn) => fn()); });
    expect(screen.getByText(jokeOfTheDay(nextDay)[0])).toBeTruthy();
  } finally {
    add.mockRestore();
  }
});
