/**
 * The security check on the web sign-in form (#895): with a site key, the sign-in button stays off (and Enter does
 * nothing) until the check hands over a token; the token goes with the sign-in as a header, and a fresh one is needed
 * for the next attempt, passed or failed. The phone app shows no check and signs in as before.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Platform, StyleSheet } from "react-native";

import { SignInRedesign } from "@/src/redesign/auth/SignInRedesign";
import { SLOW_MS } from "@/src/redesign/auth/securityCheck";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockAuth = { login: jest.fn<any>(), passkeyLogin: jest.fn<any>(), finishSignIn: jest.fn<any>(), notice: null };
const mockWidget = jest.fn<any>();

jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/src/redesign/fonts", () => ({
  ...jest.requireActual<object>("@/src/redesign/fonts"),
  useRedesignAssets: () => true,
}));
// The real widget loads Cloudflare's script; here it just exposes the props the screen gave it.
jest.mock("@/src/components/TurnstileWidget", () => ({ __esModule: true, default: (p: unknown) => { mockWidget(p); return null; } }));

const widgetProps = () => mockWidget.mock.calls[mockWidget.mock.calls.length - 1][0] as any;
const enter = () => { screen.getByTestId("login-password-input").props.onSubmitEditing(); };
const disabled = () => screen.getByTestId("login-submit-button").props.accessibilityState.disabled;

async function fill() {
  await render(<SignInRedesign />);
  await fireEvent.changeText(screen.getByTestId("login-email-input"), "dealer@example.com");
  await fireEvent.changeText(screen.getByTestId("login-password-input"), "Correct-Horse-1");
}

describe("sign-in security check", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = "web";
    (globalThis as any).window = globalThis;
    process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY = "site-key";
    mockAuth.login.mockResolvedValue(null);
  });

  test("the web waits for the token: the button is off and Enter does nothing, until it arrives", async () => {
    await fill();
    expect(screen.getByTestId("security-check")).toBeTruthy();
    expect(widgetProps()).toMatchObject({ siteKey: "site-key", action: "login" });
    expect(disabled()).toBe(true);
    await act(async () => { enter(); });
    expect(mockAuth.login).not.toHaveBeenCalled();

    await act(async () => { widgetProps().onVerify("tok-1"); });
    expect(disabled()).toBe(false);
    await act(async () => { enter(); });
    expect(mockAuth.login).toHaveBeenCalledWith("dealer@example.com", "Correct-Horse-1", { "X-Turnstile-Token": "tok-1" });
  });

  test("a failed attempt needs a fresh token, and an expired one switches the button off again", async () => {
    mockAuth.login.mockRejectedValueOnce(Object.assign(new Error("no"), { status: 403 }));
    await fill();
    await act(async () => { widgetProps().onVerify("tok-1"); });
    await act(async () => { enter(); });
    expect(mockAuth.login).toHaveBeenCalledTimes(1);
    expect(disabled()).toBe(true); // the used token is gone: a new check is running
    await act(async () => { enter(); });
    expect(mockAuth.login).toHaveBeenCalledTimes(1);

    await act(async () => { widgetProps().onVerify("tok-2"); });
    expect(disabled()).toBe(false);
    await act(async () => { widgetProps().onExpire(); });
    expect(disabled()).toBe(true);
  });

  test("it stays out of sight until it needs a click; a slow one says so (#929)", async () => {
    jest.useFakeTimers();
    try {
      await fill();
      const place = () => StyleSheet.flatten(screen.getByTestId("security-check").props.style).position;
      expect(place()).toBe("absolute"); // takes no room in the form
      expect(screen.queryByTestId("security-check-slow")).toBeNull();
      expect(screen.queryByTestId("login-security-spinner")).toBeNull();
      await act(async () => { jest.advanceTimersByTime(SLOW_MS); });
      expect(screen.getByTestId("security-check-slow")).toBeTruthy();
      expect(screen.getByTestId("login-security-spinner")).toBeTruthy();
      await act(async () => { widgetProps().onInteractive(); });
      expect(screen.queryByTestId("security-check-slow")).toBeNull();
      expect(screen.queryByTestId("login-security-spinner")).toBeNull();
      expect(place()).not.toBe("absolute"); // its box is shown, in the form
      await act(async () => { widgetProps().onVerify("tok-1"); });
      expect(disabled()).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  test("after a click, an expired token starts a new wait: a slow one says so, and it can ask for a click again", async () => {
    jest.useFakeTimers();
    try {
      await fill();
      const place = () => StyleSheet.flatten(screen.getByTestId("security-check").props.style).position;
      await act(async () => { widgetProps().onInteractive(); });
      expect(place()).not.toBe("absolute");
      await act(async () => { widgetProps().onVerify("tok-1"); });
      expect(place()).toBe("absolute"); // clicked and done: out of the form again
      await act(async () => { widgetProps().onExpire(); });
      expect(disabled()).toBe(true);
      expect(screen.queryByTestId("security-check-slow")).toBeNull();
      expect(screen.queryByTestId("login-security-spinner")).toBeNull();
      await act(async () => { jest.advanceTimersByTime(SLOW_MS); });
      expect(screen.getByTestId("security-check-slow")).toBeTruthy();
      await act(async () => { widgetProps().onInteractive(); });
      expect(screen.queryByTestId("security-check-slow")).toBeNull();
      expect(screen.queryByTestId("login-security-spinner")).toBeNull();
      expect(place()).not.toBe("absolute"); // the new one needs a click too
      await act(async () => { widgetProps().onExpire(); });
      await act(async () => { jest.advanceTimersByTime(SLOW_MS); });
      expect(screen.getByTestId("security-check-slow")).toBeTruthy(); // it lapsed without a click
      await act(async () => { widgetProps().onVerify("tok-2"); });
      expect(disabled()).toBe(false);
      expect(screen.queryByTestId("security-check-slow")).toBeNull();
      expect(screen.queryByTestId("login-security-spinner")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("a check that can't load says so in plain words", async () => {
    await fill();
    await act(async () => { widgetProps().onError("boom"); });
    expect(screen.getByTestId("security-check-error").props.children).toMatch(/security check didn't load/);
    expect(disabled()).toBe(true);
  });

  test("the phone app has no check: no widget, and it signs in as before", async () => {
    Platform.OS = "ios";
    await fill();
    expect(screen.queryByTestId("security-check")).toBeNull();
    expect(mockWidget).not.toHaveBeenCalled();
    expect(disabled()).toBe(false);
    await act(async () => { enter(); });
    expect(mockAuth.login).toHaveBeenCalledWith("dealer@example.com", "Correct-Horse-1", undefined);
  });

  test("with no site key (a local run) there is no check on the web either", async () => {
    delete process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY;
    await fill();
    expect(screen.queryByTestId("security-check")).toBeNull();
    expect(disabled()).toBe(false);
  });
});
