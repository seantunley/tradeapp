/** How long a car stays in the live feed (#1063): 7, 14 or 21 days or another number from 1 to 30, 14 unless changed. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React, { useState } from "react";

jest.mock("expo-router", () => ({ useRouter: () => ({}), usePathname: () => "/", Link: "Link" }));
// eslint-disable-next-line import/first
import { feedDaysOf, feedUntil } from "@/src/redesign/carStatus";
// eslint-disable-next-line import/first
import { FeedDays, Next } from "@/src/redesign/submit/Frame";

const setError = jest.fn();
function Form({ start = "14" }: { start?: string }) {
  const [feedDays, setFeedDays] = useState(start);
  return <><FeedDays vm={{ feedDays, setFeedDays, setError } as any} /><Next text="Ready." days={feedDaysOf(feedDays)} /></>;
}
const press = async (id: string) => { await act(async () => { fireEvent.press(screen.getByTestId(id)); }); };
const type = async (text: string) => { await act(async () => { fireEvent.changeText(screen.getByTestId("feed-days-input"), text); }); };
const on = () => ["7", "14", "21", "other"].filter(k => screen.getByTestId(`feed-days-${k}`).props.accessibilityState?.selected
  ?? screen.getByTestId(`feed-days-${k}`).props["aria-pressed"]);

describe("the days in the live feed", () => {
  it("reads a whole number from 1 to 30 and nothing else", () => {
    expect(["1", "14", "30"].map(feedDaysOf)).toEqual([1, 14, 30]);
    expect(["", "0", "31", "7.5", "-3", "x"].map(feedDaysOf)).toEqual([null, null, null, null, null, null]);
  });

  it("starts on 14, and a button changes the days and the date", async () => {
    await render(<Form />);
    expect(on()).toEqual(["14"]);
    expect(screen.queryByTestId("feed-days-input")).toBeNull();
    expect(screen.getByText(/in the live feed for 14 days/)).toBeTruthy();
    const before = screen.getByTestId("feed-days-until").props.children;
    await press("feed-days-21");
    expect(on()).toEqual(["21"]);
    expect(screen.getByText(/in the live feed for 21 days/)).toBeTruthy();
    expect(screen.getByTestId("feed-days-until").props.children).not.toBe(before);
  });

  it("Other takes a typed number, and says so when it can't be used", async () => {
    await render(<Form />);
    await press("feed-days-other");
    expect(screen.queryByText(/Enter how many days/)).toBeNull(); // nothing typed yet
    expect(screen.queryByTestId("feed-days-until")).toBeNull();
    await type("45");
    expect(screen.getByText("Enter how many days the car stays in the live feed, from 1 to 30.")).toBeTruthy();
    await type("14");
    expect(on()).toEqual(["other"]); // typing a number a button has keeps the field open
    await type("1");
    expect(screen.getByText(/in the live feed for 1 day,/)).toBeTruthy();
    await press("feed-days-7");
    expect(screen.queryByTestId("feed-days-input")).toBeNull();
  });

  it("opens a saved draft with its own number", async () => {
    await render(<Form start="10" />);
    expect(on()).toEqual(["other"]);
    expect(screen.getByTestId("feed-days-input").props.value).toBe("10");
  });

  it("works a car's end out from its own days when the server sent no date", () => {
    const made = "2026-12-01T08:00:00+00:00";
    expect(feedUntil({ created_at: made, feed_days: 21 })! - Date.parse(made)).toBe(21 * 86_400_000);
    expect(feedUntil({ created_at: made })! - Date.parse(made)).toBe(14 * 86_400_000);
  });
});
