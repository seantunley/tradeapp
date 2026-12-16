import { afterEach, expect, jest, test } from "@jest/globals";
import { startVisibleRefresh } from "@/src/features/admin-shell/visibleRefresh";
afterEach(() => { jest.useRealTimers(); });

test("rapid admin navigation keeps the first and settled read, with no later economy polling", async () => {
  jest.useFakeTimers();
  const read = jest.fn(async () => {});
  const mount = () => startVisibleRefresh(read, null, () => true, () => () => {}, "admin-1");
  let stop = mount();
  for (let i = 1; i < 10; i++) {
    await jest.advanceTimersByTimeAsync(320);
    stop();
    stop = mount();
  }
  expect(read).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(5000);
  expect(read).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(2);
  stop();
});

test("a different login reads immediately and cleanup cancels the deferred read", async () => {
  jest.useFakeTimers();
  const read = jest.fn(async () => {});
  const mount = (scope: string) => startVisibleRefresh(read, 60000, () => true, () => () => {}, scope);
  mount("first")();
  mount("first")();
  mount("next")();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(2);
});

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
