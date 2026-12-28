import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { Platform, StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as safeArea from "react-native-safe-area-context";

import { ActionBar } from "../src/redesign/TabBar";

jest.mock("expo-router", () => ({ Link: ({ children }: { children: unknown }) => children, usePathname: () => "/", useRouter: () => ({ push: mockPush }) }));
const mockPush = jest.fn();
jest.mock("@/src/pwa/pwa", () => ({ ...jest.requireActual<object>("@/src/pwa/pwa"), isIos: () => true, isStandalone: () => true }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user", role: "dealer", name: "Jamie Daniels" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => "all" }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false }) }));

// The car pages' bottom bar (#1399): Back plus the page's own actions, each pressable unless disabled.
describe("ActionBar", () => {
  it("shows each action and runs it, but not a disabled one", async () => {
    const back = jest.fn();
    const done = jest.fn();
    const noDeal = jest.fn();
    await render(<ActionBar actions={[
      { key: "back", label: "Back", icon: "back", onPress: back, testID: "bar-back" },
      { key: "done", label: "Deal done", icon: "check", color: "#7FD8A4", onPress: done, testID: "record-sale" },
      { key: "nodeal", label: "No deal", icon: "x", onPress: noDeal, disabled: true, testID: "no-deal" },
    ]} />);
    expect(screen.getByText("Deal done")).toBeTruthy();
    expect(screen.getByText("No deal")).toBeTruthy();
    const original = screen.getByTestId("record-sale");
    await fireEvent.press(screen.getByTestId("bar-more"));
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByTestId("bar-more-menu")).toBeTruthy();
    expect(screen.getByTestId("record-sale")).toBe(original);
    await fireEvent.press(screen.getByTestId("no-deal"));
    expect(screen.getByTestId("bar-more-menu")).toBeTruthy();
    await fireEvent.press(original);
    expect(screen.queryByTestId("bar-more-menu")).toBeNull();
    await fireEvent.press(screen.getByTestId("bar-more"));
    await fireEvent.press(screen.getByTestId("more-vin-reports"));
    expect(mockPush).toHaveBeenCalledWith("/vin-reports");
    expect(screen.queryByTestId("bar-more-menu")).toBeNull();
    await fireEvent.press(screen.getByTestId("bar-back"));
    await fireEvent.press(screen.getByTestId("no-deal"));
    expect(back).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(noDeal).not.toHaveBeenCalled();
  });

  it("consumes a feed modal's close request only while More is open", async () => {
    const dismissMore = React.createRef<() => boolean>();
    await render(<ActionBar actions={[]} dismissMore={dismissMore} />);
    expect(dismissMore.current?.()).toBe(false);
    await fireEvent.press(screen.getByTestId("bar-more"));
    await act(async () => {
      expect(dismissMore.current?.()).toBe(true);
    });
    expect(screen.queryByTestId("bar-more-menu")).toBeNull();
    expect(dismissMore.current?.()).toBe(false);
  });

  it("toggles More in place and Back dismisses the menu before leaving the car", async () => {
    const back = jest.fn();
    const place = jest.fn();
    await render(<ActionBar actions={[
      { key: "back", label: "Back", icon: "back", onPress: back },
      { key: "place", label: "Place cover", icon: "giveCover", onPress: place },
    ]} />);
    const more = screen.getByTestId("bar-more");
    await fireEvent.press(more);
    expect(screen.getByTestId("more-history")).toBeTruthy();
    expect(screen.getByTestId("bar-more")).toBe(more);
    await fireEvent.press(more);
    expect(screen.queryByTestId("more-history")).toBeNull();
    await fireEvent.press(more);
    await fireEvent.press(screen.getByTestId("bar-back"));
    expect(back).not.toHaveBeenCalled();
    expect(screen.queryByTestId("more-history")).toBeNull();
    await fireEvent.press(more);
    await fireEvent.press(screen.getByTestId("bar-place"));
    expect(place).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("more-history")).toBeNull();
    await fireEvent.press(screen.getByTestId("bar-back"));
    expect(back).toHaveBeenCalledTimes(1);
  });
});

// An installed iPhone app that opens short of the screen has its own strip over the home bar (#1338).
it.each([[812, 62, 0], [874, 62, 34], [812, 0, 34]])("a page %i high on an 874 screen, %i below the clock, leaves %i for the home bar", async (height, top, room) => {
  const { OS } = Platform;
  const insets = jest.spyOn(safeArea, "useSafeAreaInsets").mockReturnValue({ top, bottom: 34, left: 0, right: 0 });
  const before = { innerHeight: window.innerHeight, innerWidth: window.innerWidth, screen: window.screen };
  try {
    Platform.OS = "web";
    Object.assign(window, { innerHeight: height, innerWidth: 402 });
    Object.defineProperty(window, "screen", { configurable: true, writable: true, value: { height: 874 } });
    await render(<ActionBar actions={[]} />);
    expect(StyleSheet.flatten(screen.getByTestId("bar-more").parent!.props.style)).toMatchObject({ height: 72 + room, paddingBottom: room });
  } finally {
    insets.mockRestore();
    Platform.OS = OS;
    Object.assign(window, before);
  }
});
