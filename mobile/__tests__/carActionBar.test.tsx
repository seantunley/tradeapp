import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { ActionBar } from "../src/redesign/TabBar";

jest.mock("expo-router", () => ({ Link: ({ children }: { children: unknown }) => children, usePathname: () => "/", useRouter: () => ({ push: mockPush }) }));
const mockPush = jest.fn();

// The car pages' bottom bar (#1399): Back plus the page's own actions, each pressable unless disabled.
describe("ActionBar", () => {
  it("shows each action and runs it, but not a disabled one", async () => {
    const back = jest.fn();
    const done = jest.fn();
    const noDeal = jest.fn();
    await render(<ActionBar actions={[
      { key: "back", label: "Back", icon: "back", onPress: back, testID: "bar-back" },
      { key: "done", label: "Deal Done", icon: "check", color: "#7FD8A4", onPress: done, testID: "record-sale" },
      { key: "nodeal", label: "No Deal", icon: "x", onPress: noDeal, disabled: true, testID: "no-deal" },
    ]} />);
    expect(screen.getByText("Deal Done")).toBeTruthy();
    expect(screen.getByText("No Deal")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("bar-more")); // More stays last, as on the tab bar
    expect(mockPush).toHaveBeenCalledWith("/more");
    await fireEvent.press(screen.getByTestId("bar-back"));
    await fireEvent.press(screen.getByTestId("record-sale"));
    await fireEvent.press(screen.getByTestId("no-deal"));
    expect(back).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(noDeal).not.toHaveBeenCalled();
  });
});
