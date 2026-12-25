/**
 * Sign-in step two (review of #403): one request at a time however it is started, a late reply to an abandoned
 * attempt never signs anyone in, a stale set-up never shows, the recovery codes finish once and say when they fail,
 * and backing out is fenced off only while the sign-in is being committed. The hook is shared by the flag-off form
 * (SecondStepForm) and the redesign (SecondStepRedesign); both are driven at the end.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import React from "react";
import { Linking } from "react-native";

import SecondStepForm, { useSecondStep } from "@/src/features/auth/SecondStepForm";
import { SecondStepRedesign } from "@/src/redesign/auth/SecondStepRedesign";
import { lightPalette } from "@/src/theme/ThemeContext";
import * as reportError from "@/src/utils/reportError";

const mockAuth = { finishSignIn: jest.fn<any>() };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => mockAuth }));
const mockApi = jest.fn<any>();
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));

function deferred<T = any>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const totp = (ticket = "t1") => ({ method: "totp", ticket }) as any;
const enrol = (ticket = "e1") => ({ method: "enrol", ticket }) as any;

async function setUp(step: any = totp()) {
  const onDone = jest.fn();
  const onCancel = jest.fn();
  const hook = await renderHook((p: { step: any }) => useSecondStep(p.step, onDone, onCancel), { initialProps: { step } });
  return { hook, onDone, onCancel };
}

async function typed(hook: any, code = "123456") {
  await act(async () => { hook.result.current.changeCode(code); });
}

describe("useSecondStep", () => {
  beforeEach(() => { jest.resetAllMocks(); }); // queued replies never leak into the next test

  test("two submits in the same frame send one request", async () => {
    const verify = deferred();
    mockApi.mockReturnValueOnce(verify.promise);
    const { hook, onDone } = await setUp();
    await typed(hook);
    await act(async () => { const r = hook.result.current; void r.submit(); void r.submit(); });
    expect(mockApi).toHaveBeenCalledTimes(1);
    await act(async () => { verify.resolve({ token: "s1" }); });
    expect(mockAuth.finishSignIn).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test("a verify that answers after Back, or after a new attempt has started, signs nobody in", async () => {
    const late = deferred();
    const fresh = deferred();
    mockApi.mockReturnValueOnce(late.promise).mockReturnValueOnce(fresh.promise);
    const { hook, onDone, onCancel } = await setUp(totp("t1"));
    await typed(hook);
    await act(async () => { void hook.result.current.submit(); });
    await act(async () => { hook.result.current.cancel(); });
    expect(onCancel).toHaveBeenCalledTimes(1);
    await hook.rerender({ step: totp("t2") }); // signed in again with the password: a new ticket
    await typed(hook, "654321");
    await act(async () => { void hook.result.current.submit(); });
    await act(async () => { late.resolve({ token: "old" }); });
    expect(mockAuth.finishSignIn).not.toHaveBeenCalled();
    await act(async () => { fresh.resolve({ token: "new" }); });
    expect(mockAuth.finishSignIn).toHaveBeenCalledTimes(1);
    expect(mockAuth.finishSignIn).toHaveBeenCalledWith({ token: "new" });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test("a set-up for an older ticket never shows, and none lands once the form is gone", async () => {
    const old = deferred();
    const current = deferred();
    const gone = deferred();
    mockApi.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise).mockReturnValueOnce(gone.promise);
    const { hook } = await setUp(enrol("e1"));
    await hook.rerender({ step: enrol("e2") });
    await act(async () => { old.resolve({ secret: "OLD", otpauth_uri: "otpauth://old" }); });
    expect(hook.result.current.setup).toBeNull();
    await act(async () => { current.resolve({ secret: "NEW", otpauth_uri: "otpauth://new" }); });
    expect(hook.result.current.setup?.secret).toBe("NEW");
    await hook.rerender({ step: enrol("e3") });
    await hook.unmount();
    await act(async () => { gone.resolve({ secret: "GONE", otpauth_uri: "otpauth://gone" }); }); // no update after unmount
  });

  test("the recovery codes finish once, say when finishing fails, and can be tried again", async () => {
    mockApi.mockResolvedValueOnce({ secret: "KEY", otpauth_uri: "otpauth://x" })   // the set-up, on mount
      .mockResolvedValueOnce({ token: "s1", recovery_codes: ["a", "b"] });         // the confirmed code
    const failing = deferred();
    mockAuth.finishSignIn.mockReturnValueOnce(failing.promise).mockResolvedValueOnce(undefined);
    const { hook, onDone } = await setUp(enrol("e1"));
    await typed(hook);
    await act(async () => { await hook.result.current.submit(); });
    expect(hook.result.current.session?.recovery_codes).toEqual(["a", "b"]);
    await act(async () => { const r = hook.result.current; void r.savedCodes(); void r.savedCodes(); });
    expect(mockAuth.finishSignIn).toHaveBeenCalledTimes(1);
    await act(async () => { failing.reject(new Error("Network is offline.")); });
    expect(hook.result.current.error).toBe("Network is offline.");
    expect(hook.result.current.busy).toBe(false);
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => { await hook.result.current.savedCodes(); });
    expect(mockAuth.finishSignIn).toHaveBeenCalledTimes(2);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test("Back is fenced off while the sign-in is being committed", async () => {
    mockApi.mockResolvedValueOnce({ token: "s1" });
    const commit = deferred();
    mockAuth.finishSignIn.mockReturnValueOnce(commit.promise);
    const { hook, onDone, onCancel } = await setUp();
    await typed(hook);
    await act(async () => { void hook.result.current.submit(); });
    expect(mockAuth.finishSignIn).toHaveBeenCalledTimes(1);
    await act(async () => { hook.result.current.cancel(); });
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => { commit.resolve(undefined); });
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ["flag off (SecondStepForm)", (p: any) => <SecondStepForm {...p} colors={lightPalette} />],
  ["redesign (SecondStepRedesign)", (p: any) => <SecondStepRedesign {...p} phone={false} />],
])("%s", (_name, Screen) => {
  beforeEach(() => { jest.resetAllMocks(); });

  test("Back while a code is being checked: the late answer signs nobody in", async () => {
    const verify = deferred();
    mockApi.mockReturnValueOnce(verify.promise);
    const onDone = jest.fn();
    const onCancel = jest.fn();
    await render(<Screen step={totp()} onDone={onDone} onCancel={onCancel} />);
    await fireEvent.changeText(screen.getByTestId("mfa-code-input"), "123456");
    // Enter in the code field, not waiting for the check it starts (it is held open on purpose).
    await act(async () => { void screen.getByTestId("mfa-code-input").props.onSubmitEditing(); });
    await fireEvent.press(screen.getByTestId("mfa-back"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await act(async () => { verify.resolve({ token: "late" }); });
    expect(mockAuth.finishSignIn).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  test("a set-up link that can't open is reported without the key or the link (#323 review)", async () => {
    const marker = "MARKERSECRET2345";
    const uri = `otpauth://totp/TradeApp:a%40b.co?secret=${marker}&issuer=TradeApp`;
    const sent: any[] = [];
    reportError.resetErrorReports();
    reportError.configureErrorReports(async (body: any) => { sent.push(body); }, "ios");
    // An operating system's "can't open" error quotes the link it was given, in its message and its stack.
    const refusal = new Error(`No app can open ${uri}`);
    refusal.stack = `Error: No app can open ${uri}\n    at openURL (${uri})`;
    const open = jest.spyOn(Linking, "openURL").mockRejectedValue(refusal);
    mockApi.mockResolvedValueOnce({ secret: marker, otpauth_uri: uri }); // the set-up, on mount
    await render(<Screen step={enrol()} onDone={jest.fn()} onCancel={jest.fn()} />);
    await act(async () => { await Promise.resolve(); });
    await fireEvent.press(screen.getByText("Open in authenticator app"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(open).toHaveBeenCalledWith(uri);
    expect(sent).toEqual([expect.objectContaining({ kind: "unhandled", action: "open the authenticator app",
                                                    message: "Could not open the authenticator app", stack: "" })]);
    expect(JSON.stringify(sent)).not.toContain(marker);
    expect(JSON.stringify(sent)).not.toContain("otpauth");
    open.mockRestore();
    reportError.resetErrorReports();
  });
});
