/** Get cover desktop (#211, re-review of #223): per user and dealership, and the scan link's send / poll lifecycle. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import React from "react";

import { GetCoverDesktop, POLL_MS } from "@/src/redesign/getcover/GetCoverDesktop";

type Pending = { path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockPending: Pending[] = [];
const mockApiFetch = jest.fn((path: string, _init?: unknown) => new Promise((resolve, reject) => { mockPending.push({ path, resolve, reject }); }));
let mockUser: Record<string, unknown> = {};
let mockActing: string | null = null;
const mockPush = jest.fn();
const mockRouter = { push: mockPush }; // stable, as expo-router's is

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
let mockWatch: (v: string) => void;
jest.mock("@/src/redesign/useChangeWatch", () => ({
  useChangeWatch: (fn: typeof mockWatch, enabled: boolean) => { if (enabled) mockWatch = fn; },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { error: jest.fn(), warning: jest.fn() } }));
jest.mock("@/src/redesign/TopBar", () => ({ Logo: () => null, HeaderActions: () => null })); // the shared logo bar: its own tests
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => mockRouter,
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); },
  };
});

const POLL = "/api/scan-links/L1";
const CARS = "/api/vehicle-page";
const calls = (path: string) => mockApiFetch.mock.calls.filter((c) => c[0] === path).length;
async function reply(path: string, value: unknown, fail = false) {
  const i = mockPending.findIndex((p) => p.path === path);
  if (i < 0) throw new Error(`no request in flight for ${path}`);
  const [p] = mockPending.splice(i, 1);
  await act(async () => { if (fail) p.reject(value); else p.resolve(value); });
}
const status = (code: number) => Object.assign(new Error(`HTTP ${code}`), { status: code });
const tick = () => act(async () => { jest.advanceTimersByTime(POLL_MS); });
async function lists(draft = "Polo") {
  await reply(CARS, { submissions: [], total: 0, next_offset: null });
  await reply("/api/drafts", { drafts: [{ id: "d1", title: draft }] });
}
async function send(id = "L1") {
  await fireEvent.press(screen.getByTestId("send-scan-link"));
  await reply("/api/scan-links", { id, url: `/scan?link=${id}`, sent: true, to: "082 ••• 0142" });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockPending = [];
  mockApiFetch.mockClear();
  mockPush.mockClear();
  mockUser = { id: "u1", role: "dealer", dealer_info: { phone: "082 555 0142" } };
  mockActing = null;
});
afterEach(() => { jest.useRealTimers(); });

describe("Get cover desktop", () => {
  it("keeps exactly one method selected and waits for Send link before requesting an SMS", async () => {
    await render(<GetCoverDesktop />);
    await lists();
    const picker = within(screen.getByTestId("read-disc"));
    expect(picker.getByLabelText("My phone (recommended)").props.accessibilityState?.selected).toBe(true);
    const choices = ["cam", "wedge", "upload", "phone"];
    for (const key of choices) {
      await fireEvent.press(picker.getByTestId(`mode-${key}`));
      for (const choice of choices) {
        expect(picker.getByTestId(`mode-${choice}`).props.accessibilityState?.selected).toBe(choice === key);
        expect(!!picker.queryByTestId(`stage-${choice}`)).toBe(choice === key);
      }
    }
    expect(calls("/api/scan-links")).toBe(0);
    expect(picker.getByTestId("send-scan-link")).toBeEnabled();
  });

  it("starts fresh for another dealership: no old lists, link or polling", async () => {
    const { rerender } = await render(<GetCoverDesktop />);
    await lists("Polo");
    expect(screen.getByLabelText("Resume draft: Polo")).toBeEnabled();
    await send();
    expect(screen.getByText(/Sent to 082/)).toBeTruthy();

    mockActing = "D2";
    await rerender(<GetCoverDesktop />);
    expect(screen.queryByLabelText("Resume draft: Polo")).toBeNull();
    expect(screen.getByLabelText("Resume draft")).toBeDisabled();
    expect(screen.queryByText(/Sent to 082/)).toBeNull();
    await tick();
    expect(calls(POLL)).toBe(0); // the old dealership's link is no longer polled
    await lists("Golf");
    expect(screen.getByLabelText("Resume draft: Golf")).toBeEnabled();
  });

  it("shows the latest activity in SAST, with the day unless it was today, and opens the valuation", async () => {
    jest.setSystemTime(new Date("2026-12-11T09:00:00Z"));
    await render(<GetCoverDesktop />);
    expect(JSON.parse((mockApiFetch.mock.calls.find(([path]) => path === CARS)![1] as { body: string }).body)).toEqual(
      { outcome: "progress", current: true, sort: "feed", direction: 1, pictures: false, offset: 0, limit: 40 });
    await reply(CARS, { change_version: "ea.01", total: 5, next_offset: null, submissions: [
      { id: "s1", status: "pending", year: 2021, make_name: "Ford", model_name: "Ranger", derivative_name: "Ranger 2.0 Bi-Turbo", last_cover_at: "2026-12-11T08:07:00Z", last_cover_activity: "raised" },
      { id: "s2", status: "pending", reference: "TA-12345" },
      // Either side of midnight in SAST, both on 10 December in UTC.
      { id: "s3", status: "pending", last_cover_at: "2026-12-10T21:30:00Z", last_cover_activity: "new" },
      { id: "s4", status: "pending", last_cover_at: "2026-12-10T22:30:00Z", last_cover_activity: "new" },
      { id: "s5", status: "pending", last_cover_at: "2026-12-11T08:30:00Z", last_cover_activity: "declined" },
    ] });
    await reply("/api/drafts", { drafts: [] });
    await act(async () => mockWatch("ea.01"));
    expect(calls(CARS)).toBe(1);
    const ford = screen.getByTestId("current-row-s1");
    expect(within(ford).getByText("2021 Ford Ranger")).toBeTruthy();
    expect(within(ford).getByText("2.0 Bi-Turbo")).toBeTruthy();
    expect(within(ford).getByText("Price raised")).toBeTruthy();
    expect(within(ford).getByText("10:07 SAST")).toBeTruthy();
    expect(within(screen.getByTestId("current-row-s3")).getByText("10 Dec · 23:30 SAST")).toBeTruthy();
    expect(within(screen.getByTestId("current-row-s4")).getByText("00:30 SAST")).toBeTruthy();
    expect(within(screen.getByTestId("current-row-s5")).getByText("Cover declined")).toBeTruthy();
    expect(screen.getByText("Awaiting cover")).toBeTruthy();
    const older = within(screen.getByTestId("current-row-s2")).getByTestId("vehicle-list-name");
    expect(within(older).getByText("TA-12345")).toBeTruthy();
    expect(within(older).queryByTestId("vehicle-list-make-logo", { includeHiddenElements: true })).toBeNull();
    await fireEvent.press(ford);
    expect(mockPush).toHaveBeenCalledWith("/vehicle/s1");
  });

  it("sends once however fast it is pressed", async () => {
    await render(<GetCoverDesktop />);
    await lists();
    await act(async () => {
      const b = screen.getByTestId("send-scan-link");
      await fireEvent.press(b);
      await fireEvent.press(b);
    });
    expect(calls("/api/scan-links")).toBe(1);
  });

  it("ignores a late poll for a replaced link, and polls one at a time", async () => {
    await render(<GetCoverDesktop />);
    await lists();
    await send("L1");
    await tick();
    await tick(); // the first poll hasn't answered: no second one overlaps it
    expect(calls(POLL)).toBe(1);
    await send("L2");
    await reply(POLL, { status: "scanned" }); // L1's answer, too late
    expect(mockPush).not.toHaveBeenCalled();
    await tick();
    expect(calls(POLL)).toBe(1);
    expect(calls("/api/scan-links/L2")).toBe(1);
  });

  it("does nothing after unmount: no route from a late poll, no polling from a late send", async () => {
    const first = await render(<GetCoverDesktop />);
    await lists();
    await send();
    await tick();
    await first.unmount();
    await reply(POLL, { status: "scanned" });
    expect(mockPush).not.toHaveBeenCalled();
    await tick();
    expect(calls(POLL)).toBe(1);

    const second = await render(<GetCoverDesktop />);
    await fireEvent.press(screen.getByTestId("send-scan-link"));
    await second.unmount();
    await reply("/api/scan-links", { id: "L9", url: "/scan?link=L9", sent: true, to: "" });
    await tick();
    expect(calls("/api/scan-links/L9")).toBe(0);
  });

  it("stops with a message when the link was used or expired", async () => {
    await render(<GetCoverDesktop />);
    await lists();
    await send();
    await tick();
    await reply(POLL, { status: "consumed" });
    expect(screen.getByText("This link was used. Send a new one to scan another car.")).toBeTruthy();
    await tick();
    expect(calls(POLL)).toBe(1);

    await send("L2");
    await tick();
    await reply("/api/scan-links/L2", status(410), true);
    expect(screen.getByText("This link expired. Send a new one.")).toBeTruthy();
    await tick();
    expect(calls("/api/scan-links/L2")).toBe(1);
  });

  it("keeps polling through a network error, and routes once when scanned", async () => {
    await render(<GetCoverDesktop />);
    await lists();
    await send();
    await tick();
    await reply(POLL, new Error("Network request failed"), true);
    expect(screen.getByText("Reconnecting…")).toBeTruthy();
    await tick();
    await reply(POLL, { status: "waiting" });
    expect(screen.queryByText("Reconnecting…")).toBeNull();
    await tick();
    await reply(POLL, { status: "scanned" });
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/submit?link=L1");
    await tick();
    expect(calls(POLL)).toBe(3);
  });
});
