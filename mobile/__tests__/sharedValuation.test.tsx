/** A shared car's valuation details (#1092): public, read only, "valuation details" never "Trust Report", and Give
 *  cover needs a registered dealer (signed in: the car's cover page; signed out: sign in or sign up). */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { leftOf, RECHECK_MS, SharedValuation, waNumber } from "@/src/redesign/share/SharedValuation";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
let mockUser: object | null = null;

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useIsFocused: () => true }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/api", () => ({ buildAssetUrl: (p: string) => `https://api.test${p}` }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@/src/redesign/support/PublicBar", () => ({ PublicBar: () => null }));
jest.mock("@/src/redesign/give/CarDetailView", () => ({ Photos: () => null }));
jest.mock("@/src/redesign/give/DetailSections", () => {
  const none = () => null;
  return { ConditionService: none, Identity: none, MileageIndicator: none, Recalls: none, Recon: none, Reports: none,
    TuValues: none, facts: () => [] };
});

const shared = {
  car: { id: "c0ffee00-0000-4000-8000-000000000001", year: 2021, make_name: "Toyota", model_name: "Hilux", reference: "TA-1" },
  shared_by: { name: "Thandi Mokoena", company: "Bay Motors", phone: "082 123 4567" },
  expires_at: new Date(Date.now() + 5 * 3_600_000).toISOString(),
  shared_at: new Date().toISOString(),
};
const answer = (ok: boolean, body: unknown = {}) =>
  jest.fn(() => Promise.resolve({ ok, status: ok ? 200 : 410, json: () => Promise.resolve(body) }));

beforeEach(() => { jest.clearAllMocks(); mockUser = null; });
afterEach(() => { delete (global as { fetch?: unknown }).fetch; });

async function open(fetcher: ReturnType<typeof answer>) {
  (global as { fetch?: unknown }).fetch = fetcher;
  await render(<SharedValuation token="tok_abcdefghijklmnopqrstuvwx" />);
  await act(async () => { await Promise.resolve(); });
}

describe("the shared valuation page", () => {
  it("reads the link without a session and calls it valuation details, never the Trust Report", async () => {
    const f = answer(true, shared);
    await open(f);
    expect(f).toHaveBeenCalledWith("https://api.test/api/share?token=tok_abcdefghijklmnopqrstuvwx");
    expect(screen.getByText("Valuation details")).toBeTruthy();
    expect(screen.getByText("Thandi Mokoena")).toBeTruthy();
    expect(screen.queryByText(/Trust Report/)).toBeNull();
  });

  it("signed out, Give cover asks to sign in and goes on to the car's cover page", async () => {
    await open(answer(true, shared));
    await fireEvent.press(screen.getByTestId("share-give-cover"));
    await fireEvent.press(screen.getByTestId("share-gate-signin"));
    expect(mockRouter.push).toHaveBeenCalledWith(`/cover/${shared.car.id}`);
  });

  it("signed in, Give cover opens the car's cover page at once", async () => {
    mockUser = { id: "u2", role: "dealer" };
    await open(answer(true, shared));
    await fireEvent.press(screen.getByTestId("share-give-cover"));
    expect(screen.queryByTestId("share-gate-signin")).toBeNull();
    expect(mockRouter.push).toHaveBeenCalledWith(`/cover/${shared.car.id}`);
  });

  it("an ended link shows that it expired", async () => {
    await open(answer(false));
    expect(screen.getByTestId("share-expired")).toBeTruthy();
  });

  it("a failed read is not an ended link: it offers to try again", async () => {
    const f = jest.fn()
      .mockImplementationOnce(() => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) }))
      .mockImplementation(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(shared) }));
    await open(f as never);
    expect(screen.queryByTestId("share-expired")).toBeNull();
    await fireEvent.press(screen.getByTestId("share-retry"));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText("Thandi Mokoena")).toBeTruthy();
  });

  it("while open it checks the link with the small status read, and clears the car once the link has ended", async () => {
    jest.useFakeTimers();
    try {
      const f = jest.fn((url: string) => Promise.resolve(url.includes("/status")
        ? { ok: false, status: 410, json: () => Promise.resolve({}) }
        : { ok: true, status: 200, json: () => Promise.resolve(shared) }));
      await open(f as never);
      expect(screen.getByText("Thandi Mokoena")).toBeTruthy();
      await act(async () => { jest.advanceTimersByTime(RECHECK_MS); await Promise.resolve(); await Promise.resolve(); });
      expect(f).toHaveBeenLastCalledWith("https://api.test/api/share/status?token=tok_abcdefghijklmnopqrstuvwx");
      expect(screen.queryByText("Thandi Mokoena")).toBeNull();
      expect(screen.getByTestId("share-expired")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("ends by itself at the link's end, with no request", async () => {
    jest.useFakeTimers();
    try {
      const soon = { ...shared, expires_at: new Date(Date.now() + 30_000).toISOString() };
      const f = answer(true, soon);
      await open(f);
      await act(async () => { jest.advanceTimersByTime(31_000); await Promise.resolve(); });
      expect(f).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("share-expired")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("formats the time left and a WhatsApp number", () => {
    expect(leftOf(new Date(Date.now() + 90 * 60_000 + 5_000).toISOString())).toBe("1h 30m");
    expect(waNumber("082 123 4567")).toBe("27821234567");
  });
});
