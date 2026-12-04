/**
 * Themed dialogs instead of the browser's alert/confirm/prompt boxes (#252): confirm, prompt and Alert.alert on the
 * web resolve with the answer, Escape/back cancels, a secure prompt is masked; the admin password reset form checks
 * before sending, sends once, and shows a generated password once (never in a toast).
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";

const mockApi = jest.fn(async (_path: string, _init?: any): Promise<any> => ({ status: "password_reset" }));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() };
const mockCopy = jest.fn(async (_s: string) => true);

jest.mock("@/src/api", () => ({ apiFetch: (p: string, i?: unknown) => mockApi(p, i) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: mockToast }));
jest.mock("expo-clipboard", () => ({ setStringAsync: (s: string) => mockCopy(s) }));
jest.mock("@/src/components/PopupModal", () => {
  const { View: MockView } = require("react-native");
  return {
    PopupModal: ({ visible, children, onRequestClose }: any) =>
      (visible ? <MockView testID="popup" onAccessibilityEscape={onRequestClose}>{children}</MockView> : null),
  };
});

const { dialog, webAlert } = require("@/src/components/feedback/dialog");
const { DialogHost } = require("@/src/components/feedback/DialogHost");
const { openResetPassword, resetPasswordProblem } = require("@/src/features/dealers/ResetPasswordDialog");

const escape = async () => act(async () => { screen.getByTestId("popup").props.onAccessibilityEscape(); });
const press = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); };
/** Opens a dialog inside act, giving back its (pending) answer, boxed so awaiting `ask` doesn't wait for it. */
async function ask<T>(open: () => Promise<T>): Promise<{ answer: Promise<T> }> {
  let answer: Promise<T> = Promise.resolve(undefined as T);
  await act(async () => { answer = open(); });
  return { answer };
}

let os: { restore: () => void };
beforeEach(async () => {
  os = jest.replaceProperty(Platform, "OS", "web" as any);
  mockApi.mockClear();
  mockToast.success.mockClear();
  mockCopy.mockClear();
  await render(<DialogHost />);
});
afterEach(() => os.restore());

describe("dialog", () => {
  test("confirm: the confirm button gives true, cancel and Escape give false", async () => {
    let { answer } = await ask(() => dialog.confirm({ title: "Delete draft?", message: "This cannot be undone.", confirmLabel: "Delete", destructive: true }));
    expect(screen.getByText("This cannot be undone.")).toBeTruthy();
    expect(screen.getByLabelText("Delete draft?")).toBeTruthy(); // the dialog is named by its title
    await press("dialog-button-1");
    await expect(answer).resolves.toBe(true);
    expect(screen.queryByTestId("dialog")).toBeNull();

    ({ answer } = await ask(() => dialog.confirm({ title: "Again?" })));
    await press("dialog-button-0");
    await expect(answer).resolves.toBe(false);

    ({ answer } = await ask(() => dialog.confirm({ title: "Once more?" })));
    await escape();
    await expect(answer).resolves.toBe(false);
  });

  test("prompt: gives the text, or null when cancelled; a secure prompt is masked with show/hide", async () => {
    let { answer } = await ask<string | null>(() => dialog.prompt({ title: "Code", secure: true }));
    expect(screen.getByTestId("dialog-input").props.secureTextEntry).toBe(true);
    await fireEvent.press(screen.getByLabelText("Show code"));
    expect(screen.getByTestId("dialog-input").props.secureTextEntry).toBe(false);
    await fireEvent.changeText(screen.getByTestId("dialog-input"), "123456");
    await press("dialog-ok");
    await expect(answer).resolves.toBe("123456");

    ({ answer } = await ask<string | null>(() => dialog.prompt({ title: "Name" })));
    await escape();
    await expect(answer).resolves.toBeNull();
  });

  test("Alert.alert on the web: every button shown, the pressed one runs; Escape runs cancel", async () => {
    const ok = jest.fn();
    await act(async () => { webAlert("Saved", "Dealership details updated.", [{ text: "OK", onPress: ok }]); });
    expect(await screen.findByText("Dealership details updated.")).toBeTruthy();
    await press("dialog-button-0");
    expect(ok).toHaveBeenCalledTimes(1);

    const cancel = jest.fn();
    const draft = jest.fn();
    const wipe = jest.fn();
    await act(async () => {
      webAlert("Reset?", "Keep a draft?", [
        { text: "Cancel", style: "cancel", onPress: cancel },
        { text: "Save draft", onPress: draft },
        { text: "Reset", style: "destructive", onPress: wipe },
      ]);
    });
    await screen.findByText("Keep a draft?");
    expect(screen.getByText("Save draft")).toBeTruthy(); // three buttons, none dropped
    await press("dialog-button-1");
    expect(draft).toHaveBeenCalledTimes(1);
    expect(wipe).not.toHaveBeenCalled();

    await act(async () => { webAlert("Reset?", "Sure?", [{ text: "Cancel", style: "cancel", onPress: cancel }, { text: "Reset", onPress: wipe }]); });
    await screen.findByText("Sure?");
    await escape();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(wipe).not.toHaveBeenCalled();
  });
});

describe("admin password reset", () => {
  const dealer = { id: "d1", email: "dave@tradeapp.co.za" } as any;
  const onBusy = jest.fn();

  test("rules: at least 12 characters, both the same", () => {
    expect(resetPasswordProblem("short", "short")).toMatch(/at least 12/);
    expect(resetPasswordProblem("Long-enough-pw-1", "Long-enough-pw-2")).toMatch(/don't match/);
    expect(resetPasswordProblem("Long-enough-pw-1", "Long-enough-pw-1")).toBeNull();
  });

  test("masked fields; too short or mismatched is refused before sending; a valid one is sent once", async () => {
    const { answer: done } = await ask(() => openResetPassword(dealer, onBusy));
    expect(screen.getByText(/At least 12 characters/)).toBeTruthy();
    expect(screen.getByTestId("reset-password").props.secureTextEntry).toBe(true);
    expect(screen.getByTestId("reset-again").props.secureTextEntry).toBe(true);

    await fireEvent.changeText(screen.getByTestId("reset-password"), "short");
    await fireEvent.changeText(screen.getByTestId("reset-again"), "short");
    await press("reset-save");
    expect(screen.getByTestId("reset-error").props.children).toMatch(/at least 12/);
    await fireEvent.changeText(screen.getByTestId("reset-password"), "Long-enough-pw-1");
    await press("reset-save");
    expect(screen.getByTestId("reset-error").props.children).toMatch(/don't match/);
    expect(mockApi).not.toHaveBeenCalled();

    let answer: (v: unknown) => void = () => {};
    mockApi.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await fireEvent.changeText(screen.getByTestId("reset-again"), "Long-enough-pw-1");
    await press("reset-save");
    await press("reset-save"); // a second press while sending does nothing
    await escape(); // nor does Escape: the request is in flight
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(mockApi.mock.calls[0][0]).toBe("/api/admin/dealers/d1/password");
    expect(JSON.parse(mockApi.mock.calls[0][1].body)).toEqual({ new_password: "Long-enough-pw-1" });
    await act(async () => { answer({ status: "password_reset" }); });
    await done;
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(mockToast.success).toHaveBeenCalledWith("Password reset", expect.stringMatching(/signed out everywhere/));
    expect(JSON.stringify(mockToast.success.mock.calls)).not.toContain("Long-enough-pw-1");
    expect(onBusy).toHaveBeenLastCalledWith(null);
  });

  test("generate: the server's password is shown once with Copy, never in a toast", async () => {
    mockApi.mockImplementationOnce(async () => ({ status: "password_reset", password: "Gen-Secret-123456" }));
    const { answer: done } = await ask(() => openResetPassword(dealer, onBusy));
    await press("reset-generate");
    expect(JSON.parse(mockApi.mock.calls[0][1].body)).toEqual({ new_password: null });
    expect(screen.getByTestId("reset-generated").props.children).toBe("Gen-Secret-123456");
    await press("reset-copy");
    expect(mockCopy).toHaveBeenCalledWith("Gen-Secret-123456");
    expect(JSON.stringify(mockToast.success.mock.calls)).not.toContain("Gen-Secret-123456");
    await press("reset-done");
    await done;
    expect(screen.queryByText("Gen-Secret-123456")).toBeNull();
  });
});
