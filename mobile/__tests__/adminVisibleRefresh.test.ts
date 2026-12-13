import { afterEach, expect, jest, test } from "@jest/globals";
import { startVisibleRefresh } from "@/src/features/admin-shell/visibleRefresh";
afterEach(() => { jest.useRealTimers(); });

test("skips hidden checks, catches up on resume, does not overlap and stops on cleanup", async () => {
  jest.useFakeTimers();
  let visible = true;
  let resume: () => void = () => {};
  let finish: () => void = () => {};
  const read = jest.fn(() => new Promise<void>((r) => { finish = r; }));
  const off = jest.fn();
  const stop = startVisibleRefresh(read, 1000, () => visible, (fn) => { resume = fn; return off; });
  expect(read).toHaveBeenCalledTimes(1);
  resume();
  await jest.advanceTimersByTimeAsync(3000);
  expect(read).toHaveBeenCalledTimes(1);
  finish();
  await Promise.resolve();
  visible = false;
  await jest.advanceTimersByTimeAsync(3000);
  expect(read).toHaveBeenCalledTimes(1);
  visible = true;
  resume(); resume();
  expect(read).toHaveBeenCalledTimes(2);
  finish();
  await Promise.resolve();
  resume();
  expect(read).toHaveBeenCalledTimes(2);
  stop(); finish();
  await jest.advanceTimersByTimeAsync(5000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(off).toHaveBeenCalledTimes(1);
});

test("economy mode reads once and never schedules or subscribes", async () => {
  jest.useFakeTimers();
  const read = jest.fn(async () => {});
  const subscribe = jest.fn((_fn: () => void) => () => {});
  const stop = startVisibleRefresh(read, null, () => true, subscribe);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(subscribe).not.toHaveBeenCalled();
  stop();
});
