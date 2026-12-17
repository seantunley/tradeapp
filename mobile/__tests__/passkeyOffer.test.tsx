/**
 * The passkey offer after a password sign-in (#1308): shown once per account on a device that can hold a passkey,
 * Set up now registers straight away under the fresh session, Not now stops the question, and a device that already
 * has one says so instead of failing.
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
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1" }, passkeyOffer: true, endPasskeyOffer: mockEnd }),
}));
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
});
