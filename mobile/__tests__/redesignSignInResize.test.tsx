/**
 * Sign-in survives a resize (review of #505): crossing the desktop breakpoint keeps the typed credentials, the in-flight
 * lock, the second step and its set-up and recovery codes; it never starts a second sign-in or a second set-up.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { SignInRedesign } from "@/src/redesign/auth/SignInRedesign";

let mockDesk = true;
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockAuth = { login: jest.fn<any>(), passkeyLogin: jest.fn<any>(), finishSignIn: jest.fn<any>(), notice: null };
const mockApi = jest.fn<any>();
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));
jest.mock("@/src/redesign/fonts", () => ({ ...jest.requireActual<object>("@/src/redesign/fonts"), useRedesignAssets: () => true }));
jest.mock("@/src/redesign/TopBar", () => ({ Logo: () => null }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
/** Cross the breakpoint: the window narrows to the phone layout, or widens back. */
const resize = async (desk: boolean, view: ReturnType<typeof render> extends Promise<infer R> ? R : never) => {
  mockDesk = desk;
  await view.rerender(<SignInRedesign />);
};
const tap = (id: string) => screen.getByTestId(id).props.onClick?.({ nativeEvent: {} }) ?? fireEvent.press(screen.getByTestId(id));

async function signIn() {
  const view = await render(<SignInRedesign />);
  await fireEvent.changeText(screen.getByTestId("login-email-input"), "dealer@example.com");
  await fireEvent.changeText(screen.getByTestId("login-password-input"), "Correct-Horse-1");
  return view;
}

describe("sign-in across a resize", () => {
  beforeEach(() => { jest.clearAllMocks(); mockDesk = true; });

  test("keeps the sign-in photo headline on desktop and phone", async () => {
    const view = await render(<SignInRedesign />);
    expect(screen.getByRole("header", { name: /Get cover\.\s+Give cover\./ })).toBeTruthy();
    await resize(false, view);
    expect(screen.getByRole("header", { name: /Get cover\.\s+Give cover\./ })).toBeTruthy();
  });

  test("the password toggle and credentials survive a layout change", async () => {
    const view = await signIn();
    await fireEvent.press(screen.getByTestId("login-password-input-toggle"));
    await resize(false, view);
    expect(screen.getByTestId("login-password-input").props.secureTextEntry).toBe(false);
    expect(screen.getByTestId("login-email-input").props.value).toBe("dealer@example.com");
    await fireEvent.press(screen.getByTestId("login-password-input-toggle"));
    await resize(true, view);
    expect(screen.getByTestId("login-password-input").props.secureTextEntry).toBe(true);
  });

  test("during the password request: one sign-in, the credentials kept, the code step shown after", async () => {
    const login = deferred<unknown>();
    mockAuth.login.mockReturnValue(login.promise);
    const view = await signIn();
    await act(async () => { tap("login-submit-button"); });
    await resize(false, view);
    expect(screen.getByTestId("login-email-input").props.value).toBe("dealer@example.com");
    await act(async () => { screen.getByTestId("login-password-input").props.onSubmitEditing(); }); // Enter: still locked
    expect(mockAuth.login).toHaveBeenCalledTimes(1);
    await act(async () => { login.resolve({ method: "totp", ticket: "t1" }); });
    expect(screen.getByTestId("second-step")).toBeTruthy();
    await resize(true, view);
    expect(screen.getByTestId("second-step")).toBeTruthy(); // the challenge isn't dropped
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("during authenticator set-up and the recovery codes: nothing restarts, nobody is signed in early", async () => {
    mockAuth.login.mockResolvedValue({ method: "enrol", ticket: "t2" });
    mockApi.mockImplementation(async (path: string) => (path === "/api/auth/mfa/enrol/start"
      ? { secret: "ABCDEFGHIJKLMNOP", otpauth_uri: "otpauth://totp/x", qr_svg: null }
      : { token: "s1", user: { id: "u" }, recovery_codes: ["AAAA-1111", "BBBB-2222"] }));
    const view = await signIn();
    await act(async () => { tap("login-submit-button"); });
    expect(screen.getByTestId("totp-secret")).toBeTruthy();
    await resize(false, view);
    expect(screen.getByTestId("totp-secret")).toBeTruthy();
    expect(mockApi.mock.calls.filter((c) => c[0] === "/api/auth/mfa/enrol/start")).toHaveLength(1); // not started again
    await fireEvent.changeText(screen.getByTestId("mfa-code-input"), "123456");
    await act(async () => { tap("mfa-submit"); });
    expect(screen.getByTestId("recovery-codes")).toBeTruthy();
    await resize(true, view);
    expect(screen.getByTestId("recovery-codes")).toBeTruthy(); // still shown: they won't be shown again
    expect(mockAuth.finishSignIn).not.toHaveBeenCalled();
    await act(async () => { tap("recovery-codes-done"); });
    expect(mockAuth.finishSignIn).toHaveBeenCalledTimes(1);
    expect(mockAuth.login).toHaveBeenCalledTimes(1);
  });
});
