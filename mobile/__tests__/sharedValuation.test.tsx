/** A shared car's valuation details (#1092): public, read only, "valuation details" never "Trust Report", and Give
 *  cover needs a registered dealer (signed in: the car's cover page; signed out: sign in or sign up). */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Platform } from "react-native";

import { ASK_TIMEOUT_MS, leftOf, RECHECK_MS, SharedValuation, waNumber } from "@/src/redesign/share/SharedValuation";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
let mockUser: object | null = null;
let mockFocused = true;

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useIsFocused: () => mockFocused }));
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
    expect(f).toHaveBeenCalledWith("https://api.test/api/share?token=tok_abcdefghijklmnopqrstuvwx", expect.anything());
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
      expect(f).toHaveBeenLastCalledWith("https://api.test/api/share/status?token=tok_abcdefghijklmnopqrstuvwx", expect.anything());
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

  describe("fails closed when the live check can't be answered", () => {
    const res = (status: number, body: unknown = {}) => ({ ok: status === 200, status, json: () => Promise.resolve(body) });
    const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
    const tick = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); await flush(); });
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    /** The first read answers with `first`; status checks answer 503; later full reads come from `again`. */
    function server(first: unknown, again: (url: string) => Promise<unknown>) {
      let reads = 0;
      return jest.fn((url: string) => {
        if (url.includes("/status")) return Promise.resolve(res(503));
        return reads++ === 0 ? Promise.resolve(res(200, first)) : again(url);
      });
    }

    it("a failed check hides the car; Try again answered 410 stays expired", async () => {
      await open(server(shared, () => Promise.resolve(res(410))) as never);
      expect(screen.getByText("Thandi Mokoena")).toBeTruthy();
      await tick(RECHECK_MS);
      expect(screen.queryByText("Thandi Mokoena")).toBeNull();
      expect(screen.queryByTestId("share-give-cover")).toBeNull();
      expect(screen.getByTestId("share-failed")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("share-retry"));
      await act(flush);
      expect(screen.getByTestId("share-expired")).toBeTruthy();
      expect(screen.queryByText("Thandi Mokoena")).toBeNull();
    });

    it("a full read that succeeds after a failed check shows the car again", async () => {
      await open(server(shared, () => Promise.resolve(res(200, shared))) as never);
      await tick(RECHECK_MS);
      expect(screen.getByTestId("share-failed")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("share-retry"));
      await act(flush);
      expect(screen.getByText("Thandi Mokoena")).toBeTruthy();
    });

    it("the link's end wins while a retry is still waiting", async () => {
      const soon = { ...shared, expires_at: new Date(Date.now() + RECHECK_MS + 30_000).toISOString() };
      let answerRetry: (v: unknown) => void = () => {};
      await open(server(soon, () => new Promise((r) => { answerRetry = r; })) as never);
      await tick(RECHECK_MS);
      await fireEvent.press(screen.getByTestId("share-retry"));
      await tick(31_000);
      expect(screen.getByTestId("share-expired")).toBeTruthy();
      await act(async () => { answerRetry(res(200, soon)); await flush(); });
      expect(screen.getByTestId("share-expired")).toBeTruthy();
      expect(screen.queryByText("Thandi Mokoena")).toBeNull();
    });

    it("on the web, coming back while a check is on its way hides the details until that check answers", async () => {
      const os = jest.replaceProperty(Platform, "OS", "web" as never);
      const g = global as { window?: unknown; document?: unknown };
      const keep = { window: g.window, document: g.document };
      const win = new EventTarget(), doc = Object.assign(new EventTarget(), { hidden: false });
      g.window = win; g.document = doc;
      mockFocused = false; // the screenshot guard needs a real page; this test is about the checks
      try {
        let answerCheck: (v: unknown) => void = () => {};
        const f = jest.fn((url: string) => url.includes("/status")
          ? new Promise((r) => { answerCheck = r; })
          : Promise.resolve(res(200, shared)));
        await open(f as never);
        await tick(RECHECK_MS); // the minute's check is now on its way
        const calls = f.mock.calls.length;
        await act(async () => { win.dispatchEvent(new Event("focus")); await flush(); });
        expect(screen.getByTestId("share-checking")).toBeTruthy();
        expect(screen.getByTestId("share-details", { includeHiddenElements: true }).props["aria-hidden"]).toBe(true);
        expect(f.mock.calls.length).toBe(calls); // one check at a time
        await act(async () => { answerCheck(res(200, { expires_at: shared.expires_at })); await flush(); });
        expect(screen.queryByTestId("share-checking")).toBeNull();
        expect(screen.getByTestId("share-details").props["aria-hidden"]).toBe(false);
        await act(async () => { await screen.unmount(); }); // while the fake page still exists, for its listeners
      } finally {
        os.restore(); g.window = keep.window; g.document = keep.document; mockFocused = true;
      }
    });

    it("a check that hangs counts as failed after the time limit", async () => {
      const f = jest.fn((url: string, init?: { signal?: AbortSignal }) => url.includes("/status")
        ? new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new Error("aborted"))))
        : Promise.resolve(res(200, shared)));
      await open(f as never);
      await tick(RECHECK_MS);
      expect(screen.getByText("Thandi Mokoena")).toBeTruthy(); // still waiting
      await tick(ASK_TIMEOUT_MS);
      expect(screen.getByTestId("share-failed")).toBeTruthy();
    });
  });

  it("formats the time left and a WhatsApp number", () => {
    expect(leftOf(new Date(Date.now() + 90 * 60_000 + 5_000).toISOString())).toBe("1h 30m");
    expect(waNumber("082 123 4567")).toBe("27821234567");
  });
});
