/** #714 (review of PR #717): a valuation left open when the app signs the person out is kept for that person, in memory only. */
import { beforeEach, expect, it, jest } from "@jest/globals";

import { dropUnfinished, holdUnfinished, offerUnfinished, takeUnfinished } from "@/src/features/session/unfinished";

beforeEach(() => { dropUnfinished(); });

it("is handed back once, to the same person only", () => {
  const stop = offerUnfinished(() => ({ uid: "u1", data: { mileage: "86 000" } }));
  expect(holdUnfinished()).toBe(true);
  stop();
  expect(takeUnfinished("u2")).toBeNull();
  expect(takeUnfinished("u1")).toEqual({ mileage: "86 000" });
  expect(takeUnfinished("u1")).toBeNull();
});

it("nothing open, or nothing filled in: nothing is kept", () => {
  expect(holdUnfinished()).toBe(false);
  const stop = offerUnfinished(() => null);
  expect(holdUnfinished()).toBe(false);
  stop();
});

it("goes when someone else signs in or the person signs out, and after twelve hours", () => {
  const stop = offerUnfinished(() => ({ uid: "u1", data: 1 }));
  holdUnfinished();
  dropUnfinished("u1");                                                // the same person signing in: kept
  expect(takeUnfinished("u1")).toBe(1);
  holdUnfinished();
  dropUnfinished("u2");                                                // someone else
  expect(takeUnfinished("u1")).toBeNull();
  holdUnfinished();
  const later = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 13 * 60 * 60_000);
  expect(takeUnfinished("u1")).toBeNull();
  later.mockRestore();
  stop();
});
