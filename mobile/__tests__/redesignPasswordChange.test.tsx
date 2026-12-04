/** Change password in the app (owner's decision, 4 Dec): checks before sending, one request per press, the new
 *  session kept, and the server's answer shown. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";

import { passwordProblem } from "@/src/redesign/profile/model";
import { PasswordChange } from "@/src/redesign/profile/PasswordChange";

let mockAnswer: (v: unknown) => void = () => {};
let mockFail: (e: unknown) => void = () => {};
const mockApi = jest.fn((_path: string, _init?: any) => new Promise((resolve, reject) => { mockAnswer = resolve; mockFail = reject; }));
const mockFinish = jest.fn(async (_d: unknown) => {});
const mockLogout = jest.fn(async () => {});
let mockUser: any = { id: "u1", email: "d@x.co" };
const mockToast = { success: jest.fn(), error: jest.fn() };

jest.mock("@/src/api", () => ({ apiFetch: (p: string, i?: unknown) => mockApi(p, i) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: (...a: unknown[]) => mockToast.success(...a), error: jest.fn() } }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, finishSignIn: (d: unknown) => mockFinish(d), logout: () => mockLogout() }) }));
jest.mock("@/src/components/PopupModal", () => ({ PopupModal: ({ visible, children }: any) => (visible ? children : null) }));

beforeEach(() => { mockApi.mockClear(); mockFinish.mockClear(); mockLogout.mockClear(); mockToast.success.mockClear(); mockUser = { id: "u1", email: "d@x.co" }; });

const fill = async (s: any, current: string, next: string, confirm = next) => {
  await fireEvent.changeText(s.getByTestId("password-current"), current);
  await fireEvent.changeText(s.getByTestId("password-next"), next);
  await fireEvent.changeText(s.getByTestId("password-confirm"), confirm);
};

describe("passwordProblem", () => {
  it("names what's wrong before anything is sent", () => {
    expect(passwordProblem("", "Long-enough-pw-1", "Long-enough-pw-1")).toBe("Enter your current password.");
    expect(passwordProblem("old", "short", "short")).toMatch(/at least 12/);
    expect(passwordProblem("old", "Long-enough-pw-1", "Long-enough-pw-2")).toMatch(/don't match/);
    expect(passwordProblem("Long-enough-pw-1", "Long-enough-pw-1", "Long-enough-pw-1")).toMatch(/different/);
    expect(passwordProblem("old", "Long-enough-pw-1", "Long-enough-pw-1")).toBeNull();
  });
});

describe("PasswordChange", () => {
  it("sends once, keeps the new session, says so and closes", async () => {
    const onClose = jest.fn();
    const s = await render(<PasswordChange visible onClose={onClose} />);
    await fill(s, "Old-password-123", "New-password-456");
    await fireEvent.press(s.getByTestId("password-save"));
    await fireEvent.press(s.getByTestId("password-save")); // a second press while saving
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockApi.mock.calls[0][1].body)).toEqual({ current_password: "Old-password-123", new_password: "New-password-456" });
    await act(async () => { mockAnswer({ token: "fresh" }); });
    expect(mockFinish).toHaveBeenCalledWith({ token: "fresh", user: { id: "u1", email: "d@x.co" } });
    expect(mockToast.success).toHaveBeenCalledWith("Password changed", expect.stringMatching(/Other devices were signed out/));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the server's answer and stays open when the current password is wrong", async () => {
    const onClose = jest.fn();
    const s = await render(<PasswordChange visible onClose={onClose} />);
    await fill(s, "Wrong-password-1", "New-password-456");
    await fireEvent.press(s.getByTestId("password-save"));
    await act(async () => { mockFail(Object.assign(new Error("Your current password is wrong."), { status: 400 })); });
    expect(s.getByTestId("password-error").props.children).toBe("Your current password is wrong.");
    expect(mockFinish).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("checks the form before sending", async () => {
    const s = await render(<PasswordChange visible onClose={() => {}} />);
    await fill(s, "Old-password-123", "New-password-456", "Different-pw-789");
    await fireEvent.press(s.getByTestId("password-save"));
    expect(mockApi).not.toHaveBeenCalled();
    expect(s.getByTestId("password-error").props.children).toMatch(/don't match/);
  });

  it("never applies a late answer to another account, and signs out in cookie mode", async () => {
    for (const answer of [{ token: "for-u1" }, { token: null, session: "cookie" }]) {
      mockUser = { id: "u1", email: "d@x.co" };
      mockFinish.mockClear(); mockLogout.mockClear();
      const s = await render(<PasswordChange visible onClose={() => {}} />);
      await fill(s, "Old-password-123", "New-password-456");
      await fireEvent.press(s.getByTestId("password-save"));
      mockUser = { id: "u2", email: "other@x.co" }; // someone else signed in on this device meanwhile
      await s.rerender(<PasswordChange visible onClose={() => {}} />);
      await act(async () => { mockAnswer(answer); });
      expect(mockFinish).not.toHaveBeenCalled();
      expect(mockLogout).toHaveBeenCalledTimes(answer.session === "cookie" ? 1 : 0);
      await s.unmount();
    }
  });

  it("asks to sign in again when the password changed but this session couldn't be renewed", async () => {
    const s = await render(<PasswordChange visible onClose={() => {}} />);
    await fill(s, "Old-password-123", "New-password-456");
    await fireEvent.press(s.getByTestId("password-save"));
    await act(async () => { mockAnswer({ changed: true, token: null, sign_in_again: true }); });
    expect(mockFinish).not.toHaveBeenCalled();
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(mockToast.success).toHaveBeenCalledWith("Password changed", "Sign in again with your new password.");
  });
});
