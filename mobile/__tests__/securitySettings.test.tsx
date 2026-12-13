/**
 * Sign-in security settings (PR #80 review): a change the server answers with 428 asks the user to confirm it's
 * them (password with no factor yet, a code with an authenticator app), stores the renewed session and retries;
 * a change that ended the other sessions keeps this device signed in with the token it returns; a rejected
 * session hands the server's reason to the sign-out handler.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { darkPalette } from "@/src/theme/ThemeContext";

const mockApi = jest.fn<any>();
const mockStore = { secureSet: jest.fn<any>(), secureGet: jest.fn<any>(), secureRemove: jest.fn<any>() };

jest.mock("@/src/api", () => ({
  apiFetch: (...a: unknown[]) => mockApi(...a), TOKEN_KEY: "app.auth.token",
  keepSession: async (t?: string | null) => { if (t) await mockStore.secureSet("app.auth.token", t); },
}));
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
      method: "POST", body: JSON.stringify({ password: "Correct-Horse-1" }),
    });
    expect(mockStore.secureSet).toHaveBeenCalledWith("app.auth.token", "fresh");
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
    expect(mockApi).toHaveBeenCalledWith("/api/auth/step-up", { method: "POST", body: JSON.stringify({ code: "123456" }) });
    expect(screen.queryByTestId("step-up")).toBeNull();
    // #725: the removal says so, once (the first try that needed the confirmation said nothing)
    await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledTimes(1));
    expect(mockToastSuccess).toHaveBeenCalledWith("Sign-in method removed", undefined);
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
    expect(changes).toEqual([["/api/auth/mfa/totp", { method: "DELETE" }]]);
    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
  });

  test("an answer that arrives after signing out keeps no session and says nothing", async () => {
    server({ required: false, totp: true, recovery_codes_left: 10, passkeys: 0 }, {
      "/api/auth/mfa/totp": () => { require("@/src/context/authGeneration").bumpAuthGeneration(); return { ok: true, token: "renewed" }; },
    });
    const Screen = SecuritySection();
    await render(<Screen colors={darkPalette} />);
    await fireEvent.press(await screen.findByText("Remove"));
    await fireEvent.press(screen.getByText("Tap to confirm"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/auth/mfa/totp", { method: "DELETE" }));
    expect(mockStore.secureSet).not.toHaveBeenCalled();
    expect(mockToastSuccess).not.toHaveBeenCalled();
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
