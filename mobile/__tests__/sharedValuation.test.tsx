/** A shared car's valuation details (#1092): public, read only, "valuation details" never "Trust Report", and Give
 *  cover needs a registered dealer (signed in: the car's cover page; signed out: sign in or sign up). */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Linking, Platform, Text } from "react-native";

import { apiFetch } from "@/src/api";
import { FoldDetails, Section } from "@/src/redesign/give/DetailSections";
import { ShareCar } from "@/src/redesign/vehicle/ShareCar";
import { linkEnds, whatsAppInvite } from "@/src/redesign/share/invitation";
import { ASK_TIMEOUT_MS, leftOf, RECHECK_MS, SharedValuation, waNumber } from "@/src/redesign/share/SharedValuation";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
let mockUser: object | null = null;
let mockFocused = true;

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useIsFocused: () => mockFocused }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/api", () => ({ apiFetch: jest.fn(), buildAssetUrl: (p: string) => `https://api.test${p}` }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@/src/redesign/support/PublicBar", () => ({ PublicBar: () => null }));
jest.mock("@/src/redesign/vehicle/useMarket", () => ({ countText: () => "" }));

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

  it("uses only available photos, clears an open viewer on expiry and never renders the plate", async () => {
    jest.useFakeTimers();
    try {
      const car = { ...shared.car, photos: { front: "/api/share/photos/a", rear: "/api/share/photos/b" },
        overall_condition: "Good", reconditioning_items: [{ amount_zar: 6500 }], license_number: "PRIVATE-PLATE" };
      await open(answer(true, { ...shared, car, expires_at: new Date(Date.now() + 30_000).toISOString() }));
      expect(screen.getByTestId("share-summary")).toBeTruthy();
      expect(screen.getByText("R 6 500")).toBeTruthy();
      await fireEvent.press(screen.getByText("Identity & licence"));
      expect(screen.queryByText("PRIVATE-PLATE")).toBeNull();
      expect(screen.getByText("1 / 2")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("share-photo-1"));
      expect(screen.getByText("2 / 2")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("share-enlarge"));
      expect(screen.getByTestId("share-viewer")).toBeTruthy();
      await act(async () => { jest.advanceTimersByTime(31_000); await Promise.resolve(); });
      expect(screen.queryByTestId("share-viewer")).toBeNull();
      expect(screen.getByTestId("share-expired")).toBeTruthy();
    } finally { jest.useRealTimers(); }
  });

  it("handles a car without photos or a dealer number and still offers registration", async () => {
    await open(answer(true, { ...shared, shared_by: {} }));
    expect(screen.getByText("No photos supplied")).toBeTruthy();
    expect(screen.queryByTestId("share-wa")).toBeNull();
    expect(screen.queryByTestId("share-call")).toBeNull();
    await fireEvent.press(screen.getByTestId("share-give-cover"));
    await fireEvent.press(screen.getByTestId("share-gate-signup"));
    expect(mockRouter.push).toHaveBeenCalledWith("/(auth)/register");
  });

  it("asks for cover with one private link, public facts only, and no repeated catalogue name", () => {
    const url = "https://tradeapp.example/share#example_123";
    const sub = { ...shared.car, model_name: "Hilux 2016 ON", derivative_name: "Hilux 2.8 GD-6",
      mileage: 98400, dealership_province: "Western Cape", company_name: "Bay & Co",
      vin: "SECRET", license_number: "SECRET", deal: { dealer_offer_zar: 547821 } };
    const message = whatsAppInvite(sub, "Thandi", url, "2026-12-16T12:30:00Z");
    expect(message).toContain("*2021 Toyota Hilux*\n2.8 GD-6\n98 400 km · Western Cape");
    expect(message).toContain("Thandi · Bay & Co");
    expect(message).toContain("*Give cover*");
    // The link's own end from the server, in SAST, never a hard-coded length.
    expect(message).toContain("Private link · Valid until 16 Dec, 14:30 SAST");
    expect(message).not.toMatch(/24 hours/);
    expect(whatsAppInvite(sub, "Thandi", url, "not a date")).toMatch(/Private link$/);
    expect(message.split(url)).toHaveLength(2);
    expect(message).not.toMatch(/SECRET|547821|Trust Report/);
    expect(whatsAppInvite({}, "", url)).not.toMatch(/undefined|null|— km/);
  });

  it("opens the WhatsApp composer with the invitation and preserves the token after #", async () => {
    const url = "https://tradeapp.example/share#fixture_token";
    jest.mocked(apiFetch).mockResolvedValueOnce({ url, expires_at: shared.expires_at });
    const launch = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    try {
      await render(<ShareCar open sharer="Thandi" sub={shared.car} onClose={() => {}} />);
      await fireEvent.press(screen.getByTestId("share-whatsapp"));
      expect(apiFetch).toHaveBeenCalledWith(`/api/submissions/${shared.car.id}/share`, { method: "POST" });
      expect(launch).toHaveBeenCalledWith(`https://wa.me/?text=${encodeURIComponent(whatsAppInvite(shared.car, "Thandi", url, shared.expires_at))}`);
      await fireEvent.press(screen.getByTestId("share-email"));
      expect(launch.mock.calls[1][0]).toMatch(/^mailto:/);
      expect(decodeURIComponent(launch.mock.calls[1][0] as string)).toContain(`works until ${linkEnds(shared.expires_at)}`);
      expect(apiFetch).toHaveBeenCalledTimes(1);
    } finally { launch.mockRestore(); }
  });

  it("only mounts the web player on demand and removes it when the share ends", async () => {
    const os = jest.replaceProperty(Platform, "OS", "web" as never);
    jest.useFakeTimers();
    try {
      await open(answer(true, { ...shared, expires_at: new Date(Date.now() + 30_000).toISOString() }));
      expect(screen.queryByTestId("share-player")).toBeNull();
      await fireEvent.press(screen.getByTestId("share-intro"));
      expect(screen.getByTestId("share-player")).toBeTruthy();
      await act(async () => { jest.advanceTimersByTime(31_000); await Promise.resolve(); });
      expect(screen.queryByTestId("share-player")).toBeNull();
      expect(screen.getByTestId("share-expired")).toBeTruthy();
    } finally { os.restore(); jest.useRealTimers(); }
  });

  it("formats the time left and a WhatsApp number", () => {
    expect(leftOf(new Date(Date.now() + 90 * 60_000 + 5_000).toISOString())).toBe("1h 30m");
    expect(waNumber("082 123 4567")).toBe("27821234567");
  });

  it("keeps a folded section's test ID and opens only sections marked to start open", async () => {
    await render(<FoldDetails.Provider value>
      <Section title="Mileage" testID="fold-a"><Text>hidden fact</Text></Section>
      <Section title="Renamed condition" defaultOpen testID="fold-b"><Text>open fact</Text></Section>
    </FoldDetails.Provider>);
    expect(screen.getByTestId("fold-a")).toBeTruthy();
    expect(screen.queryByText("hidden fact")).toBeNull();
    expect(screen.getByText("open fact")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("fold-a-toggle"));
    expect(screen.getByText("hidden fact")).toBeTruthy();
  });
});
