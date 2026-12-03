/** Give cover car detail (#211, review #234): selection pinned by car, locked while a write is in flight, load errors. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { GiveRedesign } from "@/src/redesign/give/GiveRedesign";

type Pending = { path: string; method: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
const mockApiFetch = jest.fn((path: string, init?: { method?: string }) =>
  new Promise((resolve, reject) => { mockPending.push({ path, method: init?.method ?? "GET", resolve, reject }); }));
const car = (id: string) => ({ id, make_name: "VW", model_name: id, reference: `TA-${id}` });
let mockG: { res: ReturnType<typeof car>[]; tab: string; reload: jest.Mock };

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: { method?: string }) => mockApiFetch(path, init) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@/src/redesign/vehicle/useMarket", () => ({ useMarket: () => [] }));
jest.mock("@/src/redesign/give/DetailSections", () => {
  const none = () => null;
  return { ConditionService: none, Identity: none, Listings: none, MileageIndicator: none, Recalls: none, Recon: none,
    Reports: none, TuValues: none, facts: () => [] };
});
jest.mock("@/src/redesign/give/useGiveCover", () => ({ useGiveCover: () => mockG }));
jest.mock("@/src/redesign/give/GiveMobile", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    GiveMobile: ({ g, open }: { g: { res: { id: string }[] }; open: (c: unknown) => void }) =>
      g.res.map((c) => createElement(Pressable, { key: c.id, testID: `open-${c.id}`, onPress: () => open(c) }, createElement(Text, null, c.id))),
  };
});

/** Answer the oldest request for `path` (and method). */
async function answer(path: string, body: unknown = {}, method = "GET") {
  const i = mockPending.findIndex((p) => p.path === path && p.method === method);
  expect(i).toBeGreaterThanOrEqual(0);
  const [p] = mockPending.splice(i, 1);
  await act(async () => { p.resolve(body); });
}
const detail = (id: string) => ({ submission: { id, make_name: "VW", model_name: id, tu_values_trade: 100000 }, my_cover: null });
const shown = () => screen.getByText(/\d+ of \d+/).props.children;
const pressGive = async () => {
  await fireEvent.changeText(screen.getByTestId("cover-value"), "R 90 000");
  await fireEvent.press(screen.getByTestId("cover-give"));
};

beforeEach(() => {
  mockPending = [];
  mockApiFetch.mockClear();
  mockG = { res: ["a", "b", "c", "d"].map(car), tab: "waiting", reload: jest.fn() };
});

describe("Give cover car detail", () => {
  it("shows a failed load with Retry instead of loading forever", async () => {
    await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-b"));
    expect(screen.getByTestId("detail-loading")).toBeTruthy();
    const [p] = mockPending.splice(0, 1);
    await act(async () => { p.reject(new Error("Server error")); });
    expect(screen.queryByTestId("detail-loading")).toBeNull();
    expect(screen.getByText("Couldn't open this car (Server error).")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("detail-retry"));
    await answer("/api/cover/submissions/b", detail("b"));
    expect(screen.queryByTestId("detail-error")).toBeNull();
    expect(screen.getByTestId("cover-give")).toBeTruthy();
  });

  it("locks Previous, Next and close while a cover is being given, then moves on from that car", async () => {
    const view = await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-b"));
    await answer("/api/cover/submissions/b", detail("b"));
    expect(shown()).toBe("2 of 4");
    await pressGive();
    // Rapid taps while the write is in flight change nothing.
    await fireEvent.press(screen.getByTestId("detail-next"));
    await fireEvent.press(screen.getByTestId("detail-next"));
    await fireEvent.press(screen.getByTestId("detail-prev"));
    expect(shown()).toBe("2 of 4");
    expect(mockApiFetch.mock.calls.filter(([path]) => path.startsWith("/api/cover/submissions/")).length).toBe(1);
    // The list reloads behind the detail and reorders before the write answers: the selection stays on b.
    mockG = { ...mockG, res: ["d", "c", "b", "a"].map(car) };
    await view.rerender(<GiveRedesign />);
    expect(shown()).toBe("3 of 4");
    await answer("/api/submissions/b/covers", {}, "POST");
    expect(mockG.reload).toHaveBeenCalled();
    expect(shown()).toBe("3 of 3"); // b is out of the queue; the car after it (a) is open
    expect(mockPending.at(-1)?.path).toBe("/api/cover/submissions/a");
  });

  it("gives successive covers without revisiting a car already done", async () => {
    await render(<GiveRedesign />);
    await fireEvent.press(screen.getByTestId("open-a"));
    await answer("/api/cover/submissions/a", detail("a"));
    await pressGive();
    await answer("/api/submissions/a/covers", {}, "POST");
    expect(shown()).toBe("1 of 3"); // b, of b c d
    await answer("/api/cover/submissions/b", detail("b"));
    await pressGive();
    await answer("/api/submissions/b/covers", {}, "POST");
    expect(shown()).toBe("1 of 2"); // c, of c d
    expect(screen.getByTestId("detail-prev")).toBeDisabled();
    await answer("/api/cover/submissions/c", detail("c"));
    await fireEvent.press(screen.getByTestId("cover-decline"));
    await answer("/api/cover/submissions/c/decline", {}, "POST");
    expect(shown()).toBe("1 of 1"); // d
    await answer("/api/cover/submissions/d", detail("d"));
    await pressGive();
    await answer("/api/submissions/d/covers", {}, "POST");
    expect(screen.queryByText(/\d+ of \d+/)).toBeNull(); // the last car done: the detail closes
    expect(mockG.reload).toHaveBeenCalledTimes(4);
  });
});
