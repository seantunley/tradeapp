/**
 * Themed dialogs instead of the browser's alert/confirm/prompt boxes (#252): confirm, prompt and Alert.alert on the
 * web resolve with the answer, Escape/back cancels, a secure prompt is masked; dialogs belong to the session and the
 * screen that opened them; the admin password reset form checks before sending, sends once for the signed-in admin,
 * and shows a generated password once (never in a toast, never to another session or another dealer's form).
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert, Platform } from "react-native";

const mockApi = jest.fn(async (_path: string, _init?: any): Promise<any> => ({ status: "password_reset" }));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() };
const mockCopy = jest.fn(async (_s: string): Promise<boolean> => true);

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

const { dialog, useDialog, webAlert } = require("@/src/components/feedback/dialog");
const { DialogHost } = require("@/src/components/feedback/DialogHost");
const { openResetPassword, resetPasswordProblem } = require("@/src/features/dealers/ResetPasswordDialog");
const { authGeneration, bumpAuthGeneration } = require("@/src/context/authGeneration");
const realApi = jest.requireActual("@/src/api") as any;

const ADMIN = { id: "adm", email: "admin@tradeapp.co.za" };
const escape = async () => act(async () => { screen.getByTestId("popup").props.onAccessibilityEscape(); });
const press = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); };
/** Opens a dialog inside act, giving back its (pending) answer, boxed so awaiting `ask` doesn't wait for it. */
async function ask<T>(open: () => Promise<T>): Promise<{ answer: Promise<T> }> {
  let answer: Promise<T> = Promise.resolve(undefined as T);
  await act(async () => { answer = open(); });
  return { answer };
}

let host: { rerender: (el: any) => Promise<void> | void };
/** A new session generation: what a sign-in, sign-out, lost session or dealership switch does (src/api.ts). */
const newSession = async () => act(async () => { bumpAuthGeneration(); });

let os: { restore: () => void };
beforeEach(async () => {
  os = jest.replaceProperty(Platform, "OS", "web" as any);
  mockApi.mockReset();
  mockApi.mockImplementation(async () => ({ status: "password_reset" }));
  mockToast.success.mockClear();
  mockCopy.mockReset();
  mockCopy.mockImplementation(async () => true);
  host = await render(<DialogHost />);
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

  test("dialogs queue: one at a time, in order", async () => {
    const { answer: first } = await ask(() => dialog.confirm({ title: "First?" }));
    const { answer: second } = await ask(() => dialog.confirm({ title: "Second?" }));
    expect(screen.getByText("First?")).toBeTruthy();
    expect(screen.queryByText("Second?")).toBeNull();
    await press("dialog-button-1");
    await expect(first).resolves.toBe(true);
    expect(screen.getByText("Second?")).toBeTruthy();
    await press("dialog-button-0");
    await expect(second).resolves.toBe(false);
  });

  test("prompt: focused, gives the text, or null when cancelled; a secure prompt is masked with show/hide", async () => {
    let { answer } = await ask<string | null>(() => dialog.prompt({ title: "Code", secure: true }));
    expect(screen.getByTestId("dialog-input").props.autoFocus).toBe(true);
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

  test("Alert.alert on the web: every button shown, the pressed one runs; Escape runs cancel, never a lone destructive", async () => {
    const ok = jest.fn();
    await act(async () => { webAlert("Saved", "Dealership details updated.", [{ text: "OK", onPress: ok }]); });
    expect(screen.getByText("Dealership details updated.")).toBeTruthy();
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
    expect(screen.getByText("Save draft")).toBeTruthy(); // three buttons, none dropped
    await press("dialog-button-1");
    expect(draft).toHaveBeenCalledTimes(1);
    expect(wipe).not.toHaveBeenCalled();

    await act(async () => { webAlert("Reset?", "Sure?", [{ text: "Cancel", style: "cancel", onPress: cancel }, { text: "Reset", onPress: wipe }]); });
    await escape();
    expect(cancel).toHaveBeenCalledTimes(1);

    const dismissed = jest.fn();
    await act(async () => { webAlert("Delete?", "Gone for good.", [{ text: "Delete", style: "destructive", onPress: wipe }], { onDismiss: dismissed }); });
    await escape();
    expect(wipe).not.toHaveBeenCalled();
    expect(dismissed).toHaveBeenCalledTimes(1);
  });
});

describe("dialogs belong to the session generation and the screen", () => {
  test("sign-in, sign-out and a dealership switch (the real session functions) each start a new generation", async () => {
    const start = authGeneration();
    await act(async () => { await realApi.keepSession(null); });   // a sign-in (cookie mode: no token to store)
    await act(async () => { realApi.setActingDealership("DB"); }); // a group manager switching dealership
    await act(async () => { realApi.setActingDealership("DB"); }); // the same choice again: no change
    await act(async () => { await realApi.endSession(); });       // a sign-out, or a session lost to a 401
    expect(authGeneration()).toBe(start + 3);
    await act(async () => { realApi.setActingDealership(null); });
  });

  test("a new session closes every dialog as cancelled, and nothing of Alert.alert runs", async () => {
    const wipe = jest.fn();
    const { answer: pending } = await ask(() => dialog.confirm({ title: "Archive dealer?", destructive: true }));
    const { answer: queued } = await ask<string | null>(() => dialog.prompt({ title: "Reason" }));
    await act(async () => { webAlert("Delete?", "Sure?", [{ text: "Cancel", style: "cancel", onPress: wipe }, { text: "Delete", onPress: wipe }]); });
    await newSession();
    await expect(pending).resolves.toBe(false);
    await expect(queued).resolves.toBeNull();
    expect(wipe).not.toHaveBeenCalled();
    expect(screen.queryByTestId("dialog")).toBeNull();
  });

  test("native: an answer after A → B → A (or sign-out and back in) still counts as cancelled", async () => {
    os.restore();
    os = jest.replaceProperty(Platform, "OS", "ios" as any);
    let buttons: any[] = [];
    const spy = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, b) => { buttons = b ?? []; });
    const { answer } = await ask(() => dialog.confirm({ title: "Rotate API key?", destructive: true }));
    await newSession(); // B signs in
    await newSession(); // A signs in again: the same account, a new generation
    buttons[1].onPress(); // the old Alert, answered now
    await expect(answer).resolves.toBe(false);
    spy.mockRestore();
  });

  test("useDialog: the screen's dialogs close as cancelled when it unmounts", async () => {
    let confirm: (o: object) => Promise<boolean> = async () => true;
    function Screen() {
      const d = useDialog();
      confirm = d.confirm;
      return null;
    }
    await act(async () => { await host.rerender(<><DialogHost /><Screen /></>); });
    const { answer } = await ask(() => confirm({ title: "Delete submission?", destructive: true }));
    expect(screen.getByText("Delete submission?")).toBeTruthy();
    await act(async () => { await host.rerender(<DialogHost />); }); // the screen is left
    await expect(answer).resolves.toBe(false);
    expect(screen.queryByText("Delete submission?")).toBeNull();
    await expect(confirm({ title: "Too late" })).resolves.toBe(false); // nothing opens for a screen that's gone
  });
});

describe("admin password reset", () => {
  const dealer = { id: "d1", email: "dave@tradeapp.co.za" } as any;
  const other = { id: "d2", email: "sipho@tradeapp.co.za" } as any;
  const onBusy = jest.fn();
  const open = (d = dealer) => ask(() => openResetPassword(d, ADMIN.id, onBusy));
  const body = (n = 0) => JSON.parse(mockApi.mock.calls[n][1].body);

  test("rules: at least 12 characters, both the same", () => {
    expect(resetPasswordProblem("short", "short")).toMatch(/at least 12/);
    expect(resetPasswordProblem("Long-enough-pw-1", "Long-enough-pw-2")).toMatch(/don't match/);
    expect(resetPasswordProblem("Long-enough-pw-1", "Long-enough-pw-1")).toBeNull();
  });

  test("masked fields; too short or mismatched is refused before sending; a valid one is sent once, for this admin", async () => {
    const { answer: done } = await open();
    expect(screen.getByText(/At least 12 characters/)).toBeTruthy();
    expect(screen.getByTestId("reset-password").props.secureTextEntry).toBe(true);
    expect(screen.getByTestId("reset-password").props.autoFocus).toBe(true);
    expect(screen.getByTestId("reset-again").props.secureTextEntry).toBe(true);

    await fireEvent.changeText(screen.getByTestId("reset-password"), "short");
    await fireEvent.changeText(screen.getByTestId("reset-again"), "short");
    await press("reset-save");
    expect(screen.getByTestId("reset-error").props.children).toMatch(/at least 12/);
    await fireEvent.changeText(screen.getByTestId("reset-password"), "Long-enough-pw-1");
    await press("reset-save");
    expect(screen.getByTestId("reset-error").props.children).toMatch(/don't match/);
    expect(mockApi).not.toHaveBeenCalled();

    let reply: (v: unknown) => void = () => {};
    mockApi.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    await fireEvent.changeText(screen.getByTestId("reset-again"), "Long-enough-pw-1");
    await press("reset-save");
    await press("reset-save"); // a second press while sending does nothing
    await escape(); // nor does Escape: the request is in flight
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(mockApi.mock.calls[0][0]).toBe("/api/admin/dealers/d1/password");
    expect(body()).toEqual({ new_password: "Long-enough-pw-1", expected_actor_id: "adm" });
    await act(async () => { reply({ status: "password_reset" }); });
    await done;
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(mockToast.success).toHaveBeenCalledWith("Password reset", expect.stringMatching(/signed out everywhere/));
    expect(JSON.stringify(mockToast.success.mock.calls)).not.toContain("Long-enough-pw-1");
    expect(onBusy).toHaveBeenLastCalledWith(null);
  });

  test("generate: the server's password is shown once with Copy, never in a toast", async () => {
    mockApi.mockImplementationOnce(async () => ({ status: "password_reset", password: "Gen-Secret-123456" }));
    const { answer: done } = await open();
    await press("reset-generate");
    expect(body()).toEqual({ new_password: null, expected_actor_id: "adm" });
    expect(screen.getByTestId("reset-generated").props.children).toBe("Gen-Secret-123456");
    await press("reset-copy");
    expect(mockCopy).toHaveBeenCalledWith("Gen-Secret-123456");
    expect(screen.getByText("Copied")).toBeTruthy();
    expect(JSON.stringify(mockToast.success.mock.calls)).not.toContain("Gen-Secret-123456");
    await press("reset-done");
    await done;
    expect(screen.queryByText("Gen-Secret-123456")).toBeNull();
  });

  test("copy that fails says so (refused or thrown), never 'Copied'", async () => {
    mockApi.mockImplementationOnce(async () => ({ status: "password_reset", password: "Gen-Secret-123456" }));
    await open();
    await press("reset-generate");
    mockCopy.mockImplementationOnce(async () => false);
    await press("reset-copy");
    expect(screen.getByTestId("reset-copy-failed")).toBeTruthy();
    expect(screen.queryByText("Copied")).toBeNull();
    mockCopy.mockImplementationOnce(async () => { throw new Error("denied"); });
    await press("reset-copy");
    expect(screen.getByTestId("reset-copy-failed")).toBeTruthy();
    await press("reset-done");
  });

  test("reset but no generated password returned: said plainly", async () => {
    await open();
    await press("reset-generate");
    expect(screen.getByTestId("reset-error").props.children).toMatch(/was reset, but the server didn't send/);
    expect(screen.queryByTestId("reset-generated")).toBeNull();
    await press("reset-cancel");
  });

  test("a generated password on screen is gone when the session changes", async () => {
    mockApi.mockImplementationOnce(async () => ({ status: "password_reset", password: "Gen-Secret-123456" }));
    const { answer: done } = await open();
    await press("reset-generate");
    expect(screen.getByText("Gen-Secret-123456")).toBeTruthy();
    await newSession(); // another admin signs in on this device
    await done;
    expect(screen.queryByText("Gen-Secret-123456")).toBeNull();
    expect(screen.queryByTestId("dialog")).toBeNull();
  });

  test("a late answer after A → B → A shows nothing, even while the form was held open", async () => {
    let reply: (v: unknown) => void = () => {};
    mockApi.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    const { answer: done } = await open();
    await press("reset-generate"); // held: Escape can't close it, a session change still does
    await newSession(); // another admin signs in on this device
    await done;
    await newSession(); // and the first admin again: the same account, still a later session
    await act(async () => { reply({ status: "password_reset", password: "Gen-Secret-123456" }); });
    expect(screen.queryByText("Gen-Secret-123456")).toBeNull();
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  test("queued resets for two dealers never share state; a second press for the same dealer opens nothing", async () => {
    mockApi.mockImplementationOnce(async () => ({ status: "password_reset", password: "Gen-Secret-123456" }));
    const { answer: first } = await open(dealer);
    const { answer: again } = await open(dealer); // double press on the row
    await expect(again).resolves.toBeUndefined();
    const { answer: second } = await open(other);
    await fireEvent.changeText(screen.getByTestId("reset-password"), "Typed-for-dave-1");
    await press("reset-generate");
    expect(screen.getByText("Gen-Secret-123456")).toBeTruthy();
    await press("reset-done");
    await first;
    expect(screen.getByText(/sipho@tradeapp.co.za/)).toBeTruthy();
    expect(screen.queryByText("Gen-Secret-123456")).toBeNull();
    expect(screen.getByTestId("reset-password").props.value).toBe("");
    expect(screen.getByTestId("reset-password").props.secureTextEntry).toBe(true);
    await press("reset-cancel");
    await second;
    expect(screen.queryByTestId("dialog")).toBeNull();
  });
});
