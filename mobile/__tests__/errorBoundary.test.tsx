/**
 * The crash screen must offer a way out that does not lead back to the same crash (#290): on a phone "Try again"
 * leaves the crashed screen first; if the app crashes again it offers a restart; if that fails it says so.
 */
import React from "react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { ErrorBoundary, isStaleCode, reloadAllowed } from "@/src/components/feedback/ErrorBoundary";
import * as report from "@/src/utils/reportError";

function Screen({ broken }: { broken: () => boolean }) {
  if (broken()) throw new Error("render failed");
  return <Text testID="home">Home</Text>;
}

describe("the crash screen", () => {
  let error: any;
  let reported: any;
  beforeEach(() => {
    error = jest.spyOn(console, "error").mockImplementation(() => {});  // React logs the caught error
    reported = jest.spyOn(report, "reportError").mockReturnValue(true);
  });
  afterEach(() => { error.mockRestore(); reported.mockRestore(); });

  test("a screen that throws is reported, and Try again leaves it before showing the app again", async () => {
    let route = "/broken";
    const goHome = jest.fn(() => { route = "/"; });
    await render(<ErrorBoundary goHome={goHome}><Screen broken={() => route === "/broken"} /></ErrorBoundary>);
    expect(screen.getByTestId("app-crashed")).toBeTruthy();
    expect(reported).toHaveBeenCalledWith("crash", expect.objectContaining({ message: "render failed" }));
    await fireEvent.press(screen.getByTestId("app-crashed-retry"));
    expect(goHome).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("home")).toBeTruthy();
    expect(screen.queryByTestId("app-crashed")).toBeNull();
  });

  test("a screen that keeps throwing gets a restart instead of the same button again", async () => {
    const restart = jest.fn(async () => {});
    await render(<ErrorBoundary goHome={() => {}} restart={restart}><Screen broken={() => true} /></ErrorBoundary>);
    await fireEvent.press(screen.getByTestId("app-crashed-retry"));
    expect(screen.queryByTestId("app-crashed-retry")).toBeNull();  // not a loop back to the same crash
    expect(screen.getByTestId("app-crashed-message")).toHaveTextContent(/Restart the app/);
    await fireEvent.press(screen.getByTestId("app-crashed-restart"));
    expect(restart).toHaveBeenCalledTimes(1);
  });

  test("when the restart fails too, the screen says to close the app, and that failure is reported", async () => {
    const restart = jest.fn(async () => { throw new Error("reloadAsync is not available in development"); });
    const goHome = jest.fn(() => { throw new Error("no navigator"); });
    await render(<ErrorBoundary goHome={goHome} restart={restart}><Screen broken={() => true} /></ErrorBoundary>);
    await fireEvent.press(screen.getByTestId("app-crashed-retry"));
    expect(reported).toHaveBeenCalledWith("unhandled", expect.objectContaining({ message: "no navigator" }), { action: "leave the crashed screen" });
    await fireEvent.press(screen.getByTestId("app-crashed-restart"));
    expect(screen.getByTestId("app-crashed-message")).toHaveTextContent(/Close the app completely/);
    expect(screen.queryByTestId("app-crashed-restart")).toBeNull();
    expect(reported).toHaveBeenCalledWith("unhandled", expect.anything(), { action: "restart after a crash" });
  });
});

describe("screen code from an older web version (#1284)", () => {
  test("only code-loading failures count, never an ordinary screen error", () => {
    expect(isStaleCode(Object.assign(new Error("Loading module https://x/_expo/static/js/web/a.js failed."), { name: "AsyncRequireError" }))).toBe(true);
    expect(isStaleCode(new Error("Loading module https://x/_expo/static/js/web/a.js failed.\n(error: …)"))).toBe(true);
    expect(isStaleCode(new Error('Requiring unknown module "2302".'))).toBe(true);
    expect(isStaleCode(new Error("Cannot read properties of undefined (reading 'filter')"))).toBe(false);
    expect(isStaleCode(null)).toBe(false);
  });

  test("the reload happens at most once a minute, and never without storage", () => {
    const store: Record<string, string> = {};
    const g = globalThis as any;
    const had = g.window;
    g.window = { sessionStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } } };
    try {
      expect(reloadAllowed(1_000_000)).toBe(true);
      expect(reloadAllowed(1_030_000)).toBe(false);  // a second failure right after the reload: show the error
      expect(reloadAllowed(1_061_000)).toBe(true);
      g.window = { sessionStorage: { getItem: () => { throw new Error("blocked"); }, setItem: () => {} } };
      expect(reloadAllowed(2_000_000)).toBe(false);
    } finally {
      g.window = had;
    }
  });
});
