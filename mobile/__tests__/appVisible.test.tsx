// The list screens stop refreshing while the app is in the background or the browser tab is hidden, and catch up
// when it comes back.
import { afterEach, expect, jest, test } from "@jest/globals";
import { AppState } from "react-native";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";

type Listener = (state: string) => void;

function mockAppState(initial: string) {
  const listeners = new Set<Listener>();
  Object.defineProperty(AppState, "currentState", { configurable: true, get: () => state });
  let state = initial;
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_event: string, fn: Listener) => {
    listeners.add(fn);
    return { remove: () => listeners.delete(fn) }; // really unsubscribes, like AppState does
  }) as any);
  return {
    listeners,
    set(next: string) {
      state = next;
      listeners.forEach((fn) => fn(next));
    },
  };
}

afterEach(() => {
  jest.restoreAllMocks();
});

test("the app counts as visible only in the foreground", () => {
  const app = mockAppState("active");
  expect(isAppVisible()).toBe(true);
  app.set("background");
  expect(isAppVisible()).toBe(false);
  app.set("inactive");
  expect(isAppVisible()).toBe(false);
});

test("onAppVisible fires once each time the app returns to the front, and stops when unsubscribed", () => {
  const app = mockAppState("active");
  const onVisible = jest.fn();
  const stop = onAppVisible(onVisible);

  app.set("active"); // still in front: nothing to catch up on
  expect(onVisible).not.toHaveBeenCalled();

  app.set("background");
  app.set("active");
  expect(onVisible).toHaveBeenCalledTimes(1);

  app.set("inactive");
  app.set("background");
  app.set("active");
  expect(onVisible).toHaveBeenCalledTimes(2);

  stop();
  expect(app.listeners.size).toBe(0);
  app.set("background");
  app.set("active"); // after unsubscribing, coming back to the front no longer calls it
  expect(onVisible).toHaveBeenCalledTimes(2);
});
