/**
 * The passkey offer after a password sign-in (#1308): shown once per account on a device that can hold a passkey,
 * Set up now registers straight away under the fresh session, Not now stops the question, and a device that already
 * has one says so instead of failing. Review: the offer belongs to one account and session; a sign-out or another
 * account's sign-in during the device check, the device prompt or the server's answer leaves nothing behind.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockApi = jest.fn<any>();
const mockCreate = jest.fn<any>();
const mockPlatform = jest.fn<any>();
const mockToast = jest.fn();
const mockEnd = jest.fn();
const mockStorage: Record<string, string> = {};

jest.mock("@/src/api", () => ({ apiFetch: (p: string, i?: unknown) => mockApi(p, i) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: (...a: unknown[]) => mockToast(...a) } }));
jest.mock("@/src/components/PopupModal", () => ({ PopupModal: ({ visible, children }: any) => (visible ? children : null) }));
const mockAuth = { user: { id: "u1" } as { id: string } | null, passkeyOffer: true };
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ ...mockAuth, endPasskeyOffer: mockEnd }),
}));
const { bumpAuthGeneration } = require("@/src/context/authGeneration");

/** Sign out, or sign in as someone else (a new session), as AuthContext does: a new generation, a new user. */
async function switchTo(user: { id: string } | null, view: { rerender: (el: any) => unknown }) {
  bumpAuthGeneration();
  mockAuth.user = user;
  mockAuth.passkeyOffer = !!user;
  await act(async () => { view.rerender(<PasskeyOffer />); });
}

/** A promise the test settles later. */
function later<T>() {
  let settle!: (v: T) => void;
  let fail!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { settle = res; fail = rej; });
  return { promise, settle, fail };
}
jest.mock("@/src/utils/storage", () => ({
  storage: {
    getItem: async (k: string, d: string) => mockStorage[k] ?? d,
    setItem: async (k: string, v: string) => { mockStorage[k] = v; },
  },
}));
jest.mock("@/src/utils/webauthn", () => ({
  createPasskey: (...a: unknown[]) => mockCreate(...a),
  platformPasskeys: () => mockPlatform(),
  deviceName: () => "iPhone",
  passkeyCancelled: (e: any) => e?.name === "NotAllowedError",
  passkeyAlreadyHere: (e: any) => e?.name === "InvalidStateError",
}));

const { PasskeyOffer } = require("@/src/redesign/auth/PasskeyOffer");

describe("passkey offer after sign-in", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const k of Object.keys(mockStorage)) delete mockStorage[k];
    mockAuth.user = { id: "u1" };
    mockAuth.passkeyOffer = true;
    mockPlatform.mockResolvedValue(true);
    mockApi.mockImplementation(async (path: string) =>
      path.endsWith("/options") ? { challenge_id: "c1", options: { challenge: "x" } } : { ok: true });
  });

  test("Set up now registers a passkey named for the device, then never asks again", async () => {
    mockCreate.mockResolvedValue({ id: "cred" });
    await render(<PasskeyOffer />);
    await fireEvent.press(await screen.findByTestId("passkey-offer-setup"));
    await waitFor(() => expect(mockEnd).toHaveBeenCalled());
    const verify = mockApi.mock.calls.find(([p]) => p === "/api/auth/passkeys/register/verify") as any[];
    expect(JSON.parse(verify[1].body)).toEqual({ challenge_id: "c1", credential: { id: "cred" }, name: "iPhone" });
    expect(mockToast).toHaveBeenCalledWith("Passkey added", expect.any(String));
    expect(mockStorage["passkey.offer.u1"]).toBe("added");
  });

  test("Not now stops the question for this account on this device", async () => {
    await render(<PasskeyOffer />);
    await fireEvent.press(await screen.findByTestId("passkey-offer-later"));
    await waitFor(() => expect(mockStorage["passkey.offer.u1"]).toBe("declined"));
    expect(mockApi).not.toHaveBeenCalled();
    expect(screen.queryByTestId("passkey-offer")).toBeNull();
  });

  test("not asked again once answered, nor on a device without Face ID or a screen lock", async () => {
    mockStorage["passkey.offer.u1"] = "declined";
    await render(<PasskeyOffer />);
    await waitFor(() => expect(mockEnd).toHaveBeenCalled());
    expect(screen.queryByTestId("passkey-offer")).toBeNull();

    delete mockStorage["passkey.offer.u1"];
    mockEnd.mockClear();
    mockPlatform.mockResolvedValue(false);
    await render(<PasskeyOffer />);
    await waitFor(() => expect(mockEnd).toHaveBeenCalled());
    expect(screen.queryByTestId("passkey-offer")).toBeNull();
  });

  test("cancelling the device prompt keeps the offer open; a passkey already here counts as set up", async () => {
    mockCreate.mockRejectedValueOnce(Object.assign(new Error("no"), { name: "NotAllowedError" }));
    await render(<PasskeyOffer />);
    await fireEvent.press(await screen.findByTestId("passkey-offer-setup"));
    expect(await screen.findByTestId("passkey-offer-message")).toBeTruthy();
    expect(mockStorage["passkey.offer.u1"]).toBeUndefined();

    mockCreate.mockRejectedValueOnce(Object.assign(new Error("dup"), { name: "InvalidStateError" }));
    await act(async () => { fireEvent.press(screen.getByTestId("passkey-offer-setup")); });
    await waitFor(() => expect(mockStorage["passkey.offer.u1"]).toBe("added"));
    expect(mockToast).toHaveBeenCalledWith("Already set up", expect.any(String));
  });

  test("signed out while the device check runs: the offer never opens", async () => {
    const check = later<boolean>();
    mockPlatform.mockReturnValue(check.promise);
    const view = await render(<PasskeyOffer />);
    await switchTo(null, view);
    await act(async () => { check.settle(true); });
    expect(screen.queryByTestId("passkey-offer")).toBeNull();
  });

  test("another account signs in during the device prompt: nothing is registered, recorded or shown for the first", async () => {
    const prompt = later<unknown>();
    mockCreate.mockReturnValue(prompt.promise);
    const view = await render(<PasskeyOffer />);
    await fireEvent.press(await screen.findByTestId("passkey-offer-setup"));
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    await switchTo({ id: "u2" }, view);
    await act(async () => { prompt.settle({ id: "cred" }); });
    expect(mockApi.mock.calls.some(([p]) => p === "/api/auth/passkeys/register/verify")).toBe(false);
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockStorage["passkey.offer.u1"]).toBeUndefined();
    // The second account gets its own offer, with nothing carried over from the first.
    const setup = await screen.findByTestId("passkey-offer-setup");
    expect(setup.props.accessibilityState?.disabled).toBe(false);
    expect(screen.queryByTestId("passkey-offer-message")).toBeNull();
  });

  test("signed out while the server confirms: no toast, nothing recorded", async () => {
    mockCreate.mockResolvedValue({ id: "cred" });
    const verify = later<unknown>();
    mockApi.mockImplementation((path: string) =>
      path.endsWith("/options") ? Promise.resolve({ challenge_id: "c1", options: {} }) : verify.promise);
    const view = await render(<PasskeyOffer />);
    await fireEvent.press(await screen.findByTestId("passkey-offer-setup"));
    await waitFor(() => expect(mockApi.mock.calls.some(([p]) => p === "/api/auth/passkeys/register/verify")).toBe(true));
    await switchTo(null, view);
    await act(async () => { verify.settle({ ok: true }); });
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockStorage["passkey.offer.u1"]).toBeUndefined();
    expect(screen.queryByTestId("passkey-offer")).toBeNull();
  });

  // A group manager switching dealership: a new generation, same user, offer still on (#1309 review).
  test("same user, new session generation while open: the offer starts over and Not now still works", async () => {
    await render(<PasskeyOffer />);
    await screen.findByTestId("passkey-offer-setup");
    await act(async () => { bumpAuthGeneration(); });
    await fireEvent.press(await screen.findByTestId("passkey-offer-later"));
    await waitFor(() => expect(mockEnd).toHaveBeenCalled());
    expect(mockStorage["passkey.offer.u1"]).toBe("declined");
  });

  test("same user, new session generation during the device prompt: no stale verify, and the offer is usable again", async () => {
    const prompt = later<unknown>();
    mockCreate.mockReturnValueOnce(prompt.promise);
    await render(<PasskeyOffer />);
    await fireEvent.press(await screen.findByTestId("passkey-offer-setup"));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    await act(async () => { bumpAuthGeneration(); });
    await act(async () => { prompt.settle({ id: "old" }); });
    expect(mockApi.mock.calls.some(([p]) => p === "/api/auth/passkeys/register/verify")).toBe(false);
    expect(mockToast).not.toHaveBeenCalled();
    // Not stuck busy: Set up now works under the new generation.
    mockCreate.mockResolvedValueOnce({ id: "new" });
    const setup = await screen.findByTestId("passkey-offer-setup");
    expect(setup.props.accessibilityState?.disabled).toBe(false);
    await fireEvent.press(setup);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("Passkey added", expect.any(String)));
    const verify = mockApi.mock.calls.find(([p]) => p === "/api/auth/passkeys/register/verify") as any[];
    expect(JSON.parse(verify[1].body).credential).toEqual({ id: "new" });
  });
});
