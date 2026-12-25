/**
 * Redesigned sign-in (#211, review #241): one sign-in at a time, password or passkey, however it is started (a double
 * press, Enter in the password field while signing in); the code step still follows a password that needs one.
 * The route (app/(auth)/login, this screen for everyone since #622) is covered by signIn.test.tsx.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Platform } from "react-native";

import { heading } from "@/src/redesign/fonts";
import { SignInRedesign } from "@/src/redesign/auth/SignInRedesign";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockAuth = { login: jest.fn<any>(), passkeyLogin: jest.fn<any>(), finishSignIn: jest.fn<any>(), notice: null as string | null };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => mockAuth }));
const mockApi = jest.fn<any>();
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));
jest.mock("expo-font", () => ({
  ...jest.requireActual<object>("expo-font"),
  useFonts: () => [false, null],
}));

/** A login that stays in flight until `finish` is called. */
function pendingLogin(result: unknown = null) {
  let finish = () => {};
  mockAuth.login.mockImplementation(() => new Promise((resolve) => { finish = () => resolve(result); }));
  return () => act(async () => finish());
}

/** Press a button straight through its handler, so two presses can land before a re-render. */
const tap = (id: string) => screen.getByTestId(id).props.onClick({ nativeEvent: {} });

/** Enter in the password field, not waiting for the sign-in it starts. */
const enter = () => { screen.getByTestId("login-password-input").props.onSubmitEditing(); };

async function fill() {
  await render(<SignInRedesign />);
  await fireEvent.changeText(screen.getByTestId("login-email-input"), "dealer@example.com");
  await fireEvent.changeText(screen.getByTestId("login-password-input"), "Correct-Horse-1");
}

describe("redesigned sign-in", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.notice = null;
    Platform.OS = "web";
    (globalThis as any).window = globalThis;
    (globalThis as any).PublicKeyCredential = function PublicKeyCredential() {};
  });

  test("display text has a web fallback even before the font stylesheet mounts", () => {
    expect(heading(700).fontFamily).toBe('Antonio_700Bold, "Arial Narrow", sans-serif');
    expect(heading(600).fontFamily).toContain("sans-serif");
  });

  test("in the help desk's app it shows that app, and nothing for dealers (#1554)", async () => {
    await render(<SignInRedesign helpdesk />);
    expect(screen.getByText("TradeApp Helpdesk")).toBeTruthy();
    expect(screen.queryByText(/Give cover/)).toBeNull();
    for (const id of ["login-request-account-link", "login-help-link", "login-why-link"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.getByTestId("login-forgot-password-link")).toBeTruthy();
  });

  test("the web form accepts input before fonts finish loading", async () => {
    await render(<SignInRedesign />);
    expect(screen.queryByTestId("font-gate")).toBeNull();
    await fireEvent.changeText(screen.getByTestId("login-email-input"), "dealer@example.com");
    expect(screen.getByTestId("login-email-input").props.value).toBe("dealer@example.com");
  });

  test("a sign-out notice is separate from sign-in errors (#398)", async () => {
    mockAuth.notice = "You were signed out in another window. Please sign in again.";
    await render(<SignInRedesign />);
    expect(screen.getByText(mockAuth.notice).props.role).toBe("status");
    expect(screen.queryByTestId("login-error")).toBeNull();
    await act(async () => enter());
    expect(screen.queryByTestId("login-notice")).toBeNull();
    expect(screen.getByTestId("login-error").props.role).toBe("alert");
    expect(mockAuth.login).not.toHaveBeenCalled();
  });

  test.each([
    ["login-forgot-password-link", "/(auth)/forgot-password"],
    ["login-request-account-link", "/(auth)/register"],
    ["login-help-link", "/support"],
    ["login-why-link", "/why"],
  ])("%s keeps its destination", async (id, route) => {
    await render(<SignInRedesign />);
    await fireEvent.press(screen.getByTestId(id));
    expect(mockRouter.push).toHaveBeenCalledWith(route);
  });

  test("a double press signs in once", async () => {
    const finish = pendingLogin();
    await fill();
    await act(async () => { tap("login-submit-button"); tap("login-submit-button"); }); // before the button re-renders disabled
    expect(mockAuth.login).toHaveBeenCalledTimes(1);
    await finish();
    expect(mockRouter.replace).not.toHaveBeenCalled(); // signed in: the root layout navigates (#337)
  });

  test("no passkey here (or cancelled): a hint says how to get one, not an error (#1308)", async () => {
    mockAuth.passkeyLogin.mockRejectedValue(Object.assign(new Error("none"), { name: "NotAllowedError" }));
    await render(<SignInRedesign />);
    await act(async () => { tap("login-passkey-button"); });
    expect(await screen.findByTestId("login-passkey-hint")).toBeTruthy();
    expect(screen.queryByTestId("login-error")).toBeNull();
  });

  test("the passkey can't start while a password sign-in is in flight", async () => {
    const finish = pendingLogin();
    await fill();
    await act(async () => { tap("login-submit-button"); tap("login-passkey-button"); });
    expect(mockAuth.login).toHaveBeenCalledTimes(1);
    expect(mockAuth.passkeyLogin).not.toHaveBeenCalled();
    await finish();
  });

  test("Enter in the password field while signing in doesn't start another", async () => {
    const finish = pendingLogin();
    await fill();
    await act(async () => { tap("login-submit-button"); });
    await act(async () => { enter(); }); // the button is disabled now; Enter isn't
    expect(mockAuth.login).toHaveBeenCalledTimes(1);
    await finish();
    // Free again once it has finished.
    await act(async () => { enter(); });
    expect(mockAuth.login).toHaveBeenCalledTimes(2);
  });

  test("the error clears as soon as the dealer retypes (#401), and the fields are named by their labels (#392)", async () => {
    await render(<SignInRedesign />);
    expect(screen.getByLabelText("Email")).toBe(screen.getByTestId("login-email-input"));
    expect(screen.getByLabelText("Password")).toBe(screen.getByTestId("login-password-input"));
    await act(async () => { enter(); }); // nothing typed yet
    expect(screen.getByTestId("login-error")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("login-email-input"), "d");
    expect(screen.queryByTestId("login-error")).toBeNull();
    await act(async () => { enter(); });
    expect(screen.getByTestId("login-error")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("login-password-input"), "x");
    expect(screen.queryByTestId("login-error")).toBeNull();
  });

  test("password managers get the username and current-password hints (#393)", async () => {
    await render(<SignInRedesign />);
    expect(screen.getByTestId("login-email-input").props.autoComplete).toBe("username");
    expect(screen.getByTestId("login-password-input").props.autoComplete).toBe("current-password");
  });

  test("Tab goes from Email to Password, then Forgot password (#1276)", async () => {
    await render(<SignInRedesign />);
    const wanted = ["login-email-input", "login-password-input", "login-forgot-password-link"];
    const order: string[] = [];
    const walk = (node: any): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const id = node.props?.testID;
      if (wanted.includes(id) && !order.includes(id)) order.push(id);
      walk(node.children);
    };
    walk(screen.toJSON());
    expect(order).toEqual(wanted); // page order is tab order on the web
  });

  test("a password that needs a code still shows the code step", async () => {
    const finish = pendingLogin({ method: "totp", ticket: "t1" });
    await fill();
    await act(async () => { enter(); });
    await finish();
    expect(await screen.findByTestId("second-step")).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("the code step, in the redesign's look, says why a code failed and then signs in (#396)", async () => {
    const finish = pendingLogin({ method: "totp", ticket: "t1" });
    await fill();
    await act(async () => { enter(); });
    await finish();
    await screen.findByTestId("second-step");
    expect(screen.getByLabelText("Authenticator or recovery code")).toBeTruthy();
    mockApi.mockRejectedValueOnce(new Error("That code didn't work."));
    await fireEvent.changeText(screen.getByTestId("mfa-code-input"), "000000");
    await act(async () => { tap("mfa-submit"); });
    expect((await screen.findByTestId("mfa-error")).props.accessibilityRole).toBe("alert");
    mockApi.mockResolvedValueOnce({ token: "s1", user: { id: "adm" } });
    await fireEvent.changeText(screen.getByTestId("mfa-code-input"), "123456");
    expect(screen.queryByTestId("mfa-error")).toBeNull();
    await act(async () => { tap("mfa-submit"); });
    expect(mockApi).toHaveBeenLastCalledWith("/api/auth/mfa/verify", { method: "POST", body: JSON.stringify({ ticket: "t1", code: "123456" }) });
    expect(mockAuth.finishSignIn).toHaveBeenCalledWith({ token: "s1", user: { id: "adm" } });
  });
});
