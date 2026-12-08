/**
 * The crash screen must offer a way out that does not lead back to the same crash (#290): on a phone "Try again"
 * leaves the crashed screen first; if the app crashes again it offers a restart; if that fails it says so.
 */
import React from "react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { ErrorBoundary } from "@/src/components/feedback/ErrorBoundary";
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
