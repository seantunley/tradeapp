/**
 * Sign-in security settings (PR #80 review): a change the server answers with 428 asks the user to confirm it's
 * them (password with no factor yet, a code with an authenticator app), stores the renewed session and retries;
 * a change that ended the other sessions keeps this device signed in with the token it returns; a rejected
 * session hands the server's reason to the sign-out handler.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { darkPalette } from "@/src/theme/ThemeContext";

const mockApi = jest.fn<any>();
const mockStore = { secureSet: jest.fn<any>(), secureGet: jest.fn<any>(), secureRemove: jest.fn<any>() };

jest.mock("@/src/api", () => ({
  apiFetch: (...a: unknown[]) => mockApi(...a), TOKEN_KEY: "app.auth.token",
  keepSession: async (t?: string | null, kept?: object) => {
    if (t != null && typeof t !== "string") throw new Error("Expected the credential string");
    if (t) await mockStore.secureSet("app.auth.token", t);
    require("@/src/context/authGeneration").bumpAuthGeneration(kept); // as the real one does, once
  },
}));
const mockPasskey = { create: jest.fn<any>(), get: jest.fn<any>() };
const mockPreferPasskey = jest.fn();
jest.mock("@/src/features/auth/passkeyPreference", () => ({
  preferPasskey: (preferred: boolean) => mockPreferPasskey(preferred),
}));
jest.mock("@/src/utils/webauthn", () => ({
  createPasskey: (...a: unknown[]) => mockPasskey.create(...a), getPasskey: (...a: unknown[]) => mockPasskey.get(...a),
  passkeysAvailable: () => true, passkeyCancelled: (e: any) => e?.name === "NotAllowedError",
}));
const changeSession = () => require("@/src/context/authGeneration").bumpAuthGeneration();
const mockToastSuccess = jest.fn();
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: (...a: unknown[]) => mockToastSuccess(...a) } }));
jest.mock("@/src/utils/storage", () => ({ storage: mockStore }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));

const SecuritySection = () => require("@/src/features/profile/SecuritySection").default;
const stepUpNeeded = () => Object.assign(new Error("Confirm it's you to change your sign-in settings."), { status: 428 });

function server(status: object, routes: Record<string, () => unknown>) {
  mockApi.mockImplementation(async (path: string) => {
    if (path === "/api/auth/mfa") return status;
    if (path === "/api/auth/passkeys") return { passkeys: [] };
    return routes[path]?.();
  });
}

describe("sign-in security settings", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("device list is on demand and signs out only the selected other session after step-up", async () => {
    let attempts = 0;
    const here = { id: "current", label: "Mac", current: true, started_at: 1800000000 };
    const away = { id: "remote", label: "Android", current: false, started_at: 1800000000 };
    server({ required: false, totp: false, passkeys: 0 }, {
      "/api/auth/devices?offset=0": () => ({ devices: attempts < 2 ? [here, away] : [here], more: false }),
      "/api/auth/devices/remote": () => {
        if (++attempts === 1) throw stepUpNeeded();
        return { ok: true };
      },
      "/api/auth/step-up": () => ({ token: "confirmed" }),
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    const show = await screen.findByTestId("show-devices");
    expect(mockApi.mock.calls.some(([url]) => String(url).includes("devices"))).toBe(false);
    await fireEvent.press(show);
    expect(await screen.findByText("Mac · This session")).toBeTruthy();
    expect(screen.queryByTestId("end-device-current")).toBeNull();
    await fireEvent.press(screen.getByTestId("end-device-remote"));
    expect(attempts).toBe(0);
    await fireEvent.press(screen.getByText("Tap to confirm"));
    await fireEvent.changeText(await screen.findByTestId("step-up-password"), "Correct-Horse-1");
    await fireEvent.press(screen.getByTestId("step-up-confirm"));
    await waitFor(() => expect(attempts).toBe(2));
    expect(mockApi).toHaveBeenCalledWith("/api/auth/devices/remote", { method: "DELETE", generation: expect.any(Number) });
    expect(await screen.findByText("Mac · This session")).toBeTruthy();
    expect(screen.queryByTestId("end-device-remote")).toBeNull();
  });

  test("no factor yet: confirms with the password, then sets up the app", async () => {
    let first = true;
    server({ required: true, totp: false, recovery_codes_left: 0, passkeys: 0 }, {
      "/api/auth/mfa/totp/setup": () => {
        if (first) { first = false; throw stepUpNeeded(); }
        return { secret: "ABCDEFGHIJKLMNOP", otpauth_uri: "otpauth://totp/x" };
      },
      "/api/auth/step-up": () => ({ token: "fresh" }),
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    await fireEvent.press(await screen.findByTestId("totp-setup"));
    await fireEvent.changeText(await screen.findByTestId("step-up-password"), "Correct-Horse-1");
    await fireEvent.press(screen.getByTestId("step-up-confirm"));
    expect(await screen.findByText("ABCD EFGH IJKL MNOP")).toBeTruthy(); // retried after the step-up
    expect(mockApi).toHaveBeenCalledWith("/api/auth/step-up", {
      method: "POST", generation: expect.any(Number), body: JSON.stringify({ password: "Correct-Horse-1" }),
    });
    expect(mockStore.secureSet).toHaveBeenCalledWith("app.auth.token", "fresh");
  });

  test("confirming an authenticator keeps the new credential string from the response", async () => {
    const reference = "web:" + "a".repeat(32) + ":" + "b".repeat(32);
    server({ required: false, totp: false, recovery_codes_left: 0, passkeys: 0 }, {
      "/api/auth/mfa/totp/setup": () => ({ secret: "ABCDEFGHIJKLMNOP", otpauth_uri: "otpauth://totp/x" }),
      "/api/auth/mfa/totp/confirm": () => ({ token: reference, recovery_codes: ["example"] }),
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    await fireEvent.press(await screen.findByTestId("totp-setup"));
    await fireEvent.changeText(await screen.findByTestId("mfa-code-input"), "123456");
    await fireEvent.press(screen.getByTestId("totp-confirm"));
    await waitFor(() => expect(mockStore.secureSet).toHaveBeenCalledWith("app.auth.token", reference));
  });

  test("with an authenticator app: confirms with a code, removes it and keeps the new session", async () => {
    let first = true;
    server({ required: false, totp: true, recovery_codes_left: 10, passkeys: 0 }, {
      "/api/auth/mfa/totp": () => {
        if (first) { first = false; throw stepUpNeeded(); }
        return { ok: true, token: "renewed" };
      },
      "/api/auth/step-up": () => ({ token: "fresh" }),
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    await fireEvent.press(await screen.findByText("Remove"));
    await fireEvent.press(screen.getByText("Tap to confirm"));
    expect(screen.queryByTestId("step-up-password")).toBeNull(); // a code, not the password
    await fireEvent.changeText(await screen.findByTestId("mfa-code-input"), "123456");
    await fireEvent.press(screen.getByTestId("step-up-confirm"));
    await waitFor(() => expect(mockStore.secureSet).toHaveBeenCalledWith("app.auth.token", "renewed"));
    expect(mockApi).toHaveBeenCalledWith("/api/auth/step-up", { method: "POST", generation: expect.any(Number), body: JSON.stringify({ code: "123456" }) });
    expect(screen.queryByTestId("step-up")).toBeNull();
    // #725: the removal says so, once (the first try that needed the confirmation said nothing)
    await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1));
    expect(mockToastSuccess).toHaveBeenCalledWith("Sign-in method removed", undefined);
    expect(mockPreferPasskey).not.toHaveBeenCalled();
  });

  test("removing a passkey clears the sign-in preference only after confirmation succeeds", async () => {
    let removed = false;
    mockApi.mockImplementation(async (path: string, options: { method?: string } = {}) => {
      if (options.method === "DELETE") {
        expect(path).toBe("/api/auth/passkeys/key1");
        removed = true;
        return { token: "renewed" };
      }
      if (path === "/api/auth/passkeys") return { passkeys: removed ? [] : [
        { id: "key1", name: "Laptop", created_at: "2026-12-20T10:00:00Z" },
      ] };
      return { required: false, totp: false, recovery_codes_left: 0, passkeys: removed ? 0 : 1 };
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    await fireEvent.press(await screen.findByText("Remove"));
    expect(mockPreferPasskey).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Tap to confirm"));
    await waitFor(() => expect(mockPreferPasskey).toHaveBeenCalledWith(false));
    expect(mockStore.secureSet).toHaveBeenCalledWith("app.auth.token", "renewed");
  });

  test("a saved change whose re-read fails: says it once, offers a reload, and never repeats the change", async () => {
    let reads = 0;
    let down = false;
    mockApi.mockImplementation(async (path: string, options: { method?: string } = {}) => {
      if (options.method === "DELETE") { down = true; return { ok: true, token: "renewed" }; }
      if (path === "/api/auth/passkeys") return { passkeys: [] };
      reads += 1;
      if (down) throw new Error("No connection");
      return { required: false, totp: reads === 1, recovery_codes_left: 10, passkeys: 0 };
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    await fireEvent.press(await screen.findByText("Remove"));
    await fireEvent.press(screen.getByText("Tap to confirm"));
    expect(await screen.findByTestId("security-stale")).toBeTruthy();
    expect(mockToastSuccess.mock.calls).toEqual([["Sign-in method removed", undefined]]);
    expect(screen.queryByTestId("security-error")).toBeNull(); // the change did not fail
    await fireEvent.press(screen.getByText("Remove")); // the list is old: nothing can be removed from it
    expect(screen.queryByText("Tap to confirm")).toBeNull();

    down = false;
    await fireEvent.press(screen.getByTestId("security-reload"));
    expect(await screen.findByText("Not set up")).toBeTruthy();
    expect(screen.queryByTestId("security-stale")).toBeNull();
    const changes = mockApi.mock.calls.filter(([, o]: any[]) => o?.method);
    expect(changes).toEqual([["/api/auth/mfa/totp", { method: "DELETE", generation: expect.any(Number) }]]);
    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
  });

  test("the confirmation and the change renew this person's own sign-in: a form they left open stays theirs (#1499)", async () => {
    const { authGeneration, personGeneration } = require("@/src/context/authGeneration");
    let attempts = 0;
    server({ required: false, totp: true, recovery_codes_left: 10, passkeys: 0 }, {
      "/api/auth/mfa/totp": () => { if (++attempts === 1) throw stepUpNeeded(); return { ok: true, token: "after-removal" }; },
      "/api/auth/step-up": () => ({ token: "confirmed" }),
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    const [before, person] = [authGeneration(), personGeneration()];
    await fireEvent.press(await screen.findByText("Remove"));
    await fireEvent.press(screen.getByText("Tap to confirm"));
    await fireEvent.changeText(await screen.findByTestId("mfa-code-input"), "123456");
    await fireEvent.press(screen.getByTestId("step-up-confirm"));
    await waitFor(() => expect(mockToastSuccess).toHaveBeenCalled());
    expect(authGeneration()).toBe(before + 2);
    expect(personGeneration()).toBe(person);
  });

  test("an answer that arrives after signing out keeps no session and says nothing", async () => {
    server({ required: false, totp: true, recovery_codes_left: 10, passkeys: 0 }, {
      "/api/auth/mfa/totp": () => { require("@/src/context/authGeneration").bumpAuthGeneration(); return { ok: true, token: "renewed" }; },
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    await fireEvent.press(await screen.findByText("Remove"));
    await fireEvent.press(screen.getByText("Tap to confirm"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/auth/mfa/totp", { method: "DELETE", generation: expect.any(Number) }));
    expect(mockStore.secureSet).not.toHaveBeenCalled();
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });

  describe("the session changes while something is still going on (the 13 Dec review of PR #729)", () => {
    const FACTORS = { required: false, totp: true, recovery_codes_left: 10, passkeys: 1 };
    const sent = () => mockApi.mock.calls.filter(([, o]: any[]) => o?.method).map(([path]: any[]) => path);
    const open = async () => {
      const Screen = SecuritySection();
      await render(<Screen colors={darkPalette} />);
      await screen.findByTestId("add-passkey");
    };
    const nothingSaid = () => {
      expect(mockToastSuccess).not.toHaveBeenCalled();
      expect(screen.queryByTestId("security-error")).toBeNull();
      expect(screen.queryByTestId("step-up")).toBeNull();
    };
    /** Something the test answers when it chooses. */
    const held = () => {
      let answer: (v: unknown) => void = () => undefined;
      let refuse: (e: unknown) => void = () => undefined;
      const promise = new Promise((a, r) => { answer = a; refuse = r; });
      return { promise, answer: (v: unknown) => act(async () => { answer(v); }), refuse: (e: unknown) => act(async () => { refuse(e); }) };
    };
    const OPTIONS = "/api/auth/passkeys/register/options";
    const VERIFY = "/api/auth/passkeys/register/verify";

    test("nothing changes: the passkey is added under one session, and says so once", async () => {
      server(FACTORS, { [OPTIONS]: () => ({ challenge_id: "c1", options: {} }), [VERIFY]: () => ({ ok: true }) });
      mockPasskey.create.mockResolvedValue({ id: "k1" });
      await open();
      await fireEvent.press(screen.getByTestId("add-passkey"));
      await waitFor(() => expect(mockToastSuccess.mock.calls).toEqual([["Passkey added", "You can now sign in with it."]]));
      expect(sent()).toEqual([OPTIONS, VERIFY]);
      expect(mockPreferPasskey).toHaveBeenCalledWith(true);
      const under = mockApi.mock.calls.filter(([, o]: any[]) => o?.method).map(([, o]: any[]) => o.generation);
      expect(under[0]).toEqual(expect.any(Number));
      expect(under[1]).toBe(under[0]);
    });

    test("before the passkey prompt opens: no prompt, nothing sent", async () => {
      server(FACTORS, { [OPTIONS]: () => { changeSession(); return { challenge_id: "c1", options: {} }; } });
      await open();
      await fireEvent.press(screen.getByTestId("add-passkey"));
      await act(async () => {});
      expect(mockPasskey.create).not.toHaveBeenCalled();
      expect(sent()).toEqual([OPTIONS]);
      nothingSaid();
    });

    test.each(["accepted", "refused"])("while the passkey prompt is open, then %s: the old passkey is never sent", async (how) => {
      const prompt = held();
      mockPasskey.create.mockReturnValue(prompt.promise);
      server(FACTORS, { [OPTIONS]: () => ({ challenge_id: "c1", options: {} }), [VERIFY]: () => ({ ok: true }) });
      await open();
      await fireEvent.press(screen.getByTestId("add-passkey"));
      await waitFor(() => expect(mockPasskey.create).toHaveBeenCalledTimes(1));
      await act(async () => { changeSession(); });
      if (how === "accepted") await prompt.answer({ id: "k1" }); else await prompt.refuse(new Error("The device said no."));
      expect(sent()).toEqual([OPTIONS]);
      nothingSaid();
    });

    test.each([["a late 'confirm it's you'", 428], ["a late refusal", 400]])("%s is not shown, and nothing is asked again", async (_what, status) => {
      const answer = held();
      server(FACTORS, { "/api/auth/mfa/totp": () => answer.promise });
      await open();
      await fireEvent.press(screen.getByText("Remove"));
      await fireEvent.press(screen.getByText("Tap to confirm"));
      await act(async () => { changeSession(); });
      await answer.refuse(Object.assign(new Error("No."), { status }));
      expect(sent()).toEqual(["/api/auth/mfa/totp"]);
      nothingSaid();
    });

    test("while the settings are read again: the change is said, the late list is not shown, a reload is offered", async () => {
      let reads = 0;
      const second = held();
      mockApi.mockImplementation(async (path: string, options: { method?: string } = {}) => {
        if (options.method === "DELETE") return { ok: true, token: "renewed" };
        if (path === "/api/auth/passkeys") return { passkeys: [] };
        reads += 1;
        return reads === 2 ? second.promise : FACTORS;
      });
      await open();
      await fireEvent.press(screen.getByText("Remove"));
      await fireEvent.press(screen.getByText("Tap to confirm"));
      await waitFor(() => expect(reads).toBe(2));
      await act(async () => { changeSession(); });
      await second.answer({ ...FACTORS, totp: false });
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Not set up")).toBeNull();
      expect(screen.getByTestId("security-stale")).toBeTruthy();
    });

    test("while confirming with a passkey: it is not sent, and the change is not made", async () => {
      const prompt = held();
      mockPasskey.get.mockReturnValue(prompt.promise);
      server({ ...FACTORS, totp: false }, {
        "/api/auth/mfa/totp/setup": () => { throw stepUpNeeded(); },
        "/api/auth/passkey/options": () => ({ challenge_id: "c1", options: {} }),
      });
      await open();
      await fireEvent.press(screen.getByTestId("totp-setup"));
      await fireEvent.press(await screen.findByTestId("step-up-confirm"));
      await waitFor(() => expect(mockPasskey.get).toHaveBeenCalledTimes(1));
      await act(async () => { changeSession(); });
      await prompt.answer({ id: "k1" });
      expect(sent()).toEqual(["/api/auth/mfa/totp/setup", "/api/auth/passkey/options"]);
      expect(mockStore.secureSet).not.toHaveBeenCalled();
    });
  });

  test("a rejected session passes the server's reason to the sign-out handler", async () => {
    const api = jest.requireActual<typeof import("@/src/api")>("@/src/api");
    const reasons: (string | undefined)[] = [];
    mockStore.secureGet.mockResolvedValue("old-token");
    (globalThis as any).fetch = jest.fn<any>().mockResolvedValue({
      ok: false, status: 401, text: async () => JSON.stringify({ detail: "Sign in again with your passkey or authenticator code." }),
    });
    api.setUnauthorizedHandler((reason) => reasons.push(reason));
    await expect(api.apiFetch("/api/auth/me")).rejects.toMatchObject({ status: 401 });
    expect(reasons).toEqual(["Sign in again with your passkey or authenticator code."]);
  });
});
