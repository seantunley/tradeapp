import { afterEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { photoForDate, useDailyPhoto } from "@/src/redesign/auth/SignInImage.web";

let mockVisible = true;
let mockResume: (() => void) | undefined;
jest.mock("@/src/utils/appVisible", () => ({
  isAppVisible: () => mockVisible,
  onAppVisible: (resume: () => void) => { mockResume = resume; return () => { mockResume = undefined; }; },
}));

afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); mockVisible = true; });

test("six different days, stable within a South African date, including over New Year", () => {
  const days = Array.from({ length: 7 }, (_, i) => photoForDate(new Date(Date.UTC(2026, 11, 30 + i, 22))));
  expect(new Set(days.slice(0, 6)).size).toBe(6);
  expect(days[0]).toBe(days[6]);
  expect(days[0]).toBe(photoForDate(new Date("2026-12-31T21:59:59.999Z")));
  expect(days[1]).toBe(photoForDate(new Date("2027-01-01T00:00:00+02:00")));
});

test("an open tab switches at midnight, skips hidden days and releases its timer", async () => {
  jest.useFakeTimers({ now: new Date("2026-12-31T21:59:59.000Z") });
  const { result, unmount } = await renderHook(useDailyPhoto);
  const original = result.current;
  await act(async () => { jest.advanceTimersByTime(999); });
  expect(result.current).toBe(original);
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(result.current).not.toBe(original);
  const next = result.current;
  mockVisible = false;
  await act(async () => { jest.advanceTimersByTime(2 * 86_400_000); });
  expect(result.current).toBe(next);
  mockVisible = true;
  const scheduled = jest.spyOn(global, "setTimeout");
  const cleared = jest.spyOn(global, "clearTimeout");
  await act(async () => { mockResume?.(); });
  expect(result.current).toBe(photoForDate(new Date("2027-01-03T00:00:00+02:00")));
  const midnight = scheduled.mock.calls.findIndex(([, delay]) => delay === 86_400_000);
  expect(midnight).toBeGreaterThanOrEqual(0);
  await unmount();
  expect(mockResume).toBeUndefined();
  expect(cleared).toHaveBeenCalledWith(scheduled.mock.results[midnight].value);
});
