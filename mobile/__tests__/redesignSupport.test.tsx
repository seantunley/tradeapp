/** Support (#211 step 8, review #242): Send feedback is single-flight, so a double press sends one message. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { SupportRedesign } from "@/src/redesign/support/SupportRedesign";

let mockResolve: (v: unknown) => void = () => {};
const mockApiFetch = jest.fn((_path: string, _init?: unknown) => new Promise((resolve) => { mockResolve = resolve; }));

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "ua", role: "dealer" } }) }));
jest.mock("@/src/redesign/fonts", () => ({
  ...jest.requireActual<object>("@/src/redesign/fonts"),
  useRedesignAssets: () => true,
}));
// The Send button's handler as last rendered, so a test can press twice before React re-renders.
const mockPresses: Record<string, () => void> = {};
jest.mock("@/src/redesign/ui", () => {
  const actual = jest.requireActual<typeof import("@/src/redesign/ui")>("@/src/redesign/ui");
  return { ...actual, Btn: (p: any) => { if (p.testID) mockPresses[p.testID] = p.onPress; return actual.Btn(p); } };
});
jest.mock("@/src/redesign/support/PublicBar", () => ({ PublicBar: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

describe("Support feedback", () => {
  it("sends once however fast Send is pressed", async () => {
    await render(<SupportRedesign />);
    await fireEvent.changeText(screen.getByTestId("feedback-text"), "Add dark mode please");
    await act(async () => {
      // Both presses reach the same rendered handler, before the button re-renders disabled: only the ref stops the second.
      const press = mockPresses["feedback-send"];
      press();
      press();
    });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    await act(async () => mockResolve({ ok: true }));
    expect(screen.getByText("Thanks, we've got it.")).toBeTruthy();
    expect(screen.getByText("“Add dark mode please”")).toBeTruthy();
  });
});
