/**
 * The security check on the web sign-in form (#895): with a site key, the sign-in button stays off (and Enter does
 * nothing) until the check hands over a token; the token goes with the sign-in as a header, and a fresh one is needed
 * for the next attempt, passed or failed. The phone app shows no check and signs in as before.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Platform, StyleSheet } from "react-native";

import { RequestAccessRedesign } from "@/src/redesign/auth/RequestAccessRedesign";
import { SignInRedesign } from "@/src/redesign/auth/SignInRedesign";
import { SLOW_MS } from "@/src/redesign/auth/securityCheck";
import { answerOffer } from "@/src/features/auth/passkeyOffer";
import { passkeyFirst, preferPasskey } from "@/src/features/auth/passkeyPreference";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockAuth = { login: jest.fn<any>(), passkeyLogin: jest.fn<any>(), finishSignIn: jest.fn<any>(), notice: null };
const mockWidget = jest.fn<any>();

// The native test renderer cannot mount HTML option text.
jest.mock("@/src/redesign/submit/controls", () => ({
  Select: ({ testID, onChange }: { testID: string; onChange: (value: string) => void }) =>
    jest.requireActual<typeof React>("react").createElement("TextInput", { testID, onChangeText: onChange }),
}));
const mockApi = jest.fn<any>();
jest.mock("@/src/api", () => ({ apiFetch: (...args: unknown[]) => mockApi(...args) }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/src/utils/storage", () => ({ storage: { setItem: async () => true } }));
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
  const browser = globalThis as any;
  const originalStorage = browser.localStorage;
  const originalCredential = browser.PublicKeyCredential;

  afterEach(() => {
    browser.localStorage = originalStorage;
    browser.PublicKeyCredential = originalCredential;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = "web";
    (globalThis as any).window = globalThis;
    process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY = "site-key";
    mockAuth.login.mockResolvedValue(null);
  });

  function supportedBrowser() {
    const prefs = new Map<string, string>();
    browser.PublicKeyCredential = class {};
    browser.localStorage = {
      getItem: (key: string) => prefs.get(key),
      setItem: (key: string, value: string) => prefs.set(key, value),
      removeItem: (key: string) => prefs.delete(key),
    };
    return prefs;
  }

  test("a browser that used a passkey needs no password widget or unsolicited prompt", async () => {
    const prefs = supportedBrowser();
    await answerOffer("dealer-42", "declined");
    expect(passkeyFirst()).toBe(false);
    await answerOffer("dealer-42", "added");
    expect([...prefs.entries()]).toEqual([["app.passkey.first", "1"]]);
    mockAuth.passkeyLogin.mockResolvedValueOnce(undefined);
    await render(<SignInRedesign />);
    expect(mockAuth.passkeyLogin).not.toHaveBeenCalled();
    expect(screen.queryByTestId("login-email-input")).toBeNull();
    expect(screen.queryByTestId("login-submit-button")).toBeNull();
    await fireEvent.press(screen.getByTestId("login-passkey-button"));
    expect(mockAuth.passkeyLogin).toHaveBeenCalledTimes(1);
    expect(mockAuth.login).not.toHaveBeenCalled();
    expect(mockWidget).not.toHaveBeenCalled();
  });

  test("a shared browser can switch to another account without skipping the password check", async () => {
    supportedBrowser();
    preferPasskey(true);
    await render(<SignInRedesign />);
    await fireEvent.press(screen.getByTestId("login-use-password"));
    expect(passkeyFirst()).toBe(false);
    expect(screen.getByTestId("security-check")).toBeTruthy();
    expect(screen.getByTestId("login-email-input").props.autoComplete).toBe("username");
    expect(screen.getByTestId("login-password-input").props.autoComplete).toBe("current-password");
    await fireEvent.changeText(screen.getByTestId("login-email-input"), "another@example.com");
    await fireEvent.changeText(screen.getByTestId("login-password-input"), "Correct-Horse-1");
    await act(async () => { enter(); });
    expect(mockAuth.login).not.toHaveBeenCalled();
    await act(async () => { widgetProps().onVerify("checked"); });
    await act(async () => { enter(); });
    expect(mockAuth.login).toHaveBeenCalledWith("another@example.com", "Correct-Horse-1", { "X-Turnstile-Token": "checked" });
    expect(mockAuth.passkeyLogin).not.toHaveBeenCalled();
  });

  test.each(["NotAllowedError", "Error"])("a rejected passkey (%s) exposes the protected password path", async (name) => {
    supportedBrowser();
    preferPasskey(true);
    mockAuth.passkeyLogin.mockRejectedValueOnce(Object.assign(new Error("unavailable"), { name }));
    await render(<SignInRedesign />);
    await fireEvent.press(screen.getByTestId("login-passkey-button"));
    expect(screen.getByTestId("login-email-input")).toBeTruthy();
    expect(screen.getByTestId("security-check")).toBeTruthy();
    expect(disabled()).toBe(true);
    expect(mockAuth.login).not.toHaveBeenCalled();
  });

  test("blocked storage cannot prevent sign-in", async () => {
    supportedBrowser();
    browser.localStorage = { getItem() { throw Error("blocked"); }, setItem() { throw Error("blocked"); } };
    preferPasskey(true);
    await fill();
    expect(disabled()).toBe(true);
    expect(screen.getByTestId("login-passkey-button")).toBeTruthy();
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

  test("two bounded retries, then a fresh manual challenge without losing input or replaying sign-in", async () => {
    jest.useFakeTimers();
    try {
      await fill();
      const first = widgetProps();
      await act(async () => { first.onError("load"); first.onError("load"); });
      expect(screen.getByText("Verifying your connection…")).toBeTruthy();
      expect(disabled()).toBe(true);
      await act(async () => { jest.advanceTimersByTime(1500); });
      await act(async () => { first.onVerify("stale"); });
      expect(disabled()).toBe(true);
      await act(async () => { widgetProps().onError("widget"); });
      await act(async () => { jest.advanceTimersByTime(4000); });
      await act(async () => { widgetProps().onError("timeout"); });
      expect(screen.getByTestId("security-check-error")).toBeTruthy();
      const count = mockWidget.mock.calls.length;
      await act(async () => { jest.advanceTimersByTime(30000); });
      expect(mockWidget.mock.calls.length).toBe(count);
      await fireEvent.press(screen.getByText("Retry"));
      expect(screen.getByTestId("login-email-input").props.value).toBe("dealer@example.com");
      expect(disabled()).toBe(true);
      await act(async () => { widgetProps().onVerify("fresh"); });
      expect(disabled()).toBe(false);
      expect(mockAuth.login).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
  });

  test.each(["second factor", "request received"])("no hidden retries during %s and a fresh check on return", async (step) => {
    jest.useFakeTimers();
    const original = globalThis.fetch;
    const prior = process.env.EXPO_PUBLIC_BACKEND_URL;
    const report = jest.fn<any>().mockResolvedValue({ ok: true });
    globalThis.fetch = report;
    process.env.EXPO_PUBLIC_BACKEND_URL = "https://example.test";
    const login = step === "second factor";
    try {
      if (login) {
        mockAuth.login.mockResolvedValueOnce({ method: "totp" });
        await fill();
      } else {
        mockApi.mockResolvedValueOnce({ ok: true });
        await render(<RequestAccessRedesign />);
        const fields = { first_name: "Thabo", surname: "Nkosi", dealership: "Example Motors",
          email: "dealer@example.com", mobile: "082 555 0142", province: "Western Cape", role: "Sales executive" };
        for (const [key, value] of Object.entries(fields)) {
          await fireEvent.changeText(screen.getByTestId("ra-" + key), value);
        }
      }
      const first = widgetProps();
      await act(async () => { first.onVerify("initial"); });
      const submit = login ? "login-submit-button" : "ra-send";
      await fireEvent.press(screen.getByTestId(submit));
      expect(screen.getByTestId(login ? "second-step" : "ra-done")).toBeTruthy();
      expect(screen.queryByTestId("security-check")).toBeNull();
      for (let i = 0; i < 8; i++) await act(async () => { jest.advanceTimersByTime(10000); });
      expect(report.mock.calls.filter(([url]) => String(url).endsWith("/api/client-errors"))).toHaveLength(0);
      await fireEvent.press(screen.getByTestId(login ? "mfa-back" : "ra-again"));
      if (login) await fireEvent.changeText(screen.getByTestId("login-password-input"), "Correct-Horse-1");
      expect(screen.getByTestId("security-check")).toBeTruthy();
      expect(screen.queryByText("Retry")).toBeNull();
      await act(async () => { first.onVerify("stale"); });
      expect(screen.getByTestId(submit).props.accessibilityState.disabled).toBe(true);
      await act(async () => { widgetProps().onVerify("fresh"); });
      expect(screen.getByTestId(submit).props.accessibilityState.disabled).toBe(false);
    } finally {
      jest.useRealTimers();
      globalThis.fetch = original;
      if (prior === undefined) delete process.env.EXPO_PUBLIC_BACKEND_URL;
      else process.env.EXPO_PUBLIC_BACKEND_URL = prior;
    }
  });

  test("recovery reports only fixed signals without credentials, form data or tokens", async () => {
    const original = globalThis.fetch;
    const prior = process.env.EXPO_PUBLIC_BACKEND_URL;
    const report = jest.fn<any>().mockResolvedValue({ ok: true });
    globalThis.fetch = report;
    process.env.EXPO_PUBLIC_BACKEND_URL = "https://example.test";
    try {
      await fill();
      await act(async () => { widgetProps().onError("private"); });
      await fireEvent.press(screen.getByText("Retry"));
      await act(async () => { widgetProps().onVerify("sensitive-token"); });
      const events = report.mock.calls.filter(([url]) => String(url).endsWith("/api/client-errors")).map(([, options]) => {
        const init = options as RequestInit;
        expect(init.credentials).toBe("omit");
        expect(init.referrerPolicy).toBe("no-referrer");
        return JSON.parse(String(init.body));
      });
      expect(events).toEqual(["widget", "manual", "recovered"].map(event => ({ kind: "verification", surface: "login", event })));
    } finally {
      globalThis.fetch = original;
      if (prior === undefined) delete process.env.EXPO_PUBLIC_BACKEND_URL;
      else process.env.EXPO_PUBLIC_BACKEND_URL = prior;
    }
  });

  test("a silent challenge times out but an interactive one can wait for the visitor", async () => {
    jest.useFakeTimers();
    try {
      await fill();
      await act(async () => { jest.advanceTimersByTime(20000); });
      expect(screen.getByText("Retry")).toBeTruthy();
      await act(async () => { jest.advanceTimersByTime(1500); });
      await act(async () => { widgetProps().onInteractive(); });
      await act(async () => { jest.advanceTimersByTime(30000); });
      expect(screen.queryByText("Retry")).toBeNull();
      await act(async () => { widgetProps().onVerify("valid"); });
      expect(disabled()).toBe(false);
    } finally { jest.useRealTimers(); }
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
