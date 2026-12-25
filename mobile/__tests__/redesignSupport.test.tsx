/** Support (#211 step 8, review #242): Send feedback is single-flight, so a double press sends one message. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import React from "react";

import { HelpCentre } from "@/src/redesign/support/HelpCentre";
import { SupportContent, SupportRedesign } from "@/src/redesign/support/SupportRedesign";

let mockResolve: (v: unknown) => void = () => {};
const mockApiFetch = jest.fn((_path: string, _init?: unknown) => new Promise((resolve) => { mockResolve = resolve; }));

jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init),
  getActingDealership: () => null, subscribeActingDealership: () => () => {},
}));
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

describe("Privacy in Help & support", () => {
  it.each([true, false])("opens the policy in place and restores the feedback draft (embedded %s)", async embedded => {
    await render(<SupportContent embedded={embedded} />);
    await fireEvent.press(screen.getByTestId("help-nav-contact"));
    expect(screen.queryByText("Why TradeApp")).toBeNull();
    await fireEvent.changeText(screen.getByTestId("feedback-text"), "My feedback");
    await fireEvent.press(screen.getByTestId("help-nav-privacy"));
    const policy = within(screen.getByTestId("help-privacy"));
    expect(policy.getByText("Who we are")).toBeTruthy();
    expect(policy.getByText("Changes to this policy")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("help-privacy-x"));
    expect(screen.queryByTestId("help-privacy")).toBeNull();
    expect(screen.getByTestId("feedback-text").props.value).toBe("My feedback");
  });
});

describe("Support feedback", () => {
  it("switches phone guides and questions and opens account questions directly", async () => {
    await render(<HelpCentre wide={false} contact={null} hours="" />);
    expect(screen.getByText("Get cover on a vehicle")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("help-show-questions"));
    expect(screen.queryByText("Get cover on a vehicle")).toBeNull();
    expect(screen.getByText("How do I change my password?")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("help-nav-account"));
    expect(screen.getByText("How do I change my password?")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("help-nav-home"));
    expect(screen.getByText("Get cover on a vehicle")).toBeTruthy();
  });

  it("sends once however fast Send is pressed", async () => {
    mockApiFetch.mockClear();
    await render(<SupportRedesign />);
    await fireEvent.press(screen.getByTestId("help-nav-contact"));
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

  it("opens a guide with its steps, and searches guides and questions (#823)", async () => {
    await render(<SupportRedesign />);
    // Opened by its title, so adding a guide above it can't move the test onto another guide (#1277 review).
    await fireEvent.press(screen.getByText("Share a Trust Report"));
    expect(screen.getByTestId("help-guide-page")).toBeTruthy();
    expect(screen.getByText(/Choose Dealer File for your own records/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("help-guide-back"));
    expect(screen.getByTestId("help-topic")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("faq-search"), "password");
    expect(screen.getByText(/results? for “password”/)).toBeTruthy();
    expect(screen.getByText("How do I change my password?")).toBeTruthy();
  });

  it("keeps a feedback draft while searching and switching topics (#824 review)", async () => {
    await render(<SupportRedesign />);
    await fireEvent.press(screen.getByTestId("help-nav-contact"));
    await fireEvent.changeText(screen.getByTestId("feedback-text"), "Half-written idea");
    await fireEvent.changeText(screen.getByTestId("faq-search"), "password");
    await fireEvent.changeText(screen.getByTestId("faq-search"), "");
    await fireEvent.press(screen.getByTestId("help-nav-home"));
    expect(screen.queryByTestId("help-contact")).toBeNull();
    await fireEvent.press(screen.getByTestId("help-nav-contact"));
    expect(screen.getByTestId("help-contact")).toBeTruthy();
    expect(screen.getByTestId("feedback-text").props.value).toBe("Half-written idea");
  });

  it("keeps the contact page's state when the layout changes (#824 review)", async () => {
    const { Text, TextInput } = jest.requireActual<typeof import("react-native")>("react-native");
    function Draft() {
      const [text, setText] = React.useState("");
      return <><TextInput testID="draft" value={text} onChangeText={setText} /><Text>{text}</Text></>;
    }
    const view = await render(<HelpCentre wide={false} contact={<Draft />} hours="" />);
    await fireEvent.press(screen.getByTestId("help-nav-contact"));
    await fireEvent.changeText(screen.getByTestId("draft"), "Kept across layouts");
    await view.rerender(<HelpCentre wide contact={<Draft />} hours="" />);
    expect(screen.getByTestId("draft").props.value).toBe("Kept across layouts");
    await view.rerender(<HelpCentre wide={false} contact={<Draft />} hours="" />);
    expect(screen.getByTestId("draft").props.value).toBe("Kept across layouts");
  });

  it.each([false, true])("includes the vehicle only with consent (%s)", async include => {
    mockApiFetch.mockClear();
    await render(<SupportContent vehicle={{ reference: "TA-315", screen: "Valuation details" }} />);
    await fireEvent.press(screen.getByTestId("help-about-vehicle"));
    expect(screen.getByText("TA-315 · Valuation details")).toBeTruthy();
    const toggle = screen.getByTestId("feedback-include-vehicle");
    expect(toggle.props.accessibilityState.checked).toBe(false);
    if (include) await fireEvent.press(toggle);
    await fireEvent.changeText(screen.getByTestId("feedback-text"), "Please check the page");
    await fireEvent.press(screen.getByTestId("feedback-send"));
    const request = mockApiFetch.mock.calls[0][1] as { body: string };
    expect(JSON.parse(request.body)).toEqual(include
      ? { message: "Please check the page", page: "Valuation details", vehicle_reference: "TA-315" }
      : { message: "Please check the page", page: "/support" });
    await act(async () => mockResolve({ ok: true }));
  });
});
