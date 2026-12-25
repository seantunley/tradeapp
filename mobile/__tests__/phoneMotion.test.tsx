/** @jest-environment jsdom */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import React, { act } from "react";

jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("@/src/redesign/fonts", () => ({ body: () => ({}) }));
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: {} }));
jest.mock("expo-router", () => ({ useRouter: () => null })); // the real one needs the phone runtime this file replaces
jest.mock("@/src/redesign/vehicle/completeOffer", () => ({ offerCompletion: () => {} })); // completeVehicle.test.tsx covers it
const mockApi = jest.fn<() => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: () => mockApi() }));

/* eslint-disable import/first */
import { PhoneMark } from "@/src/redesign/PhoneMark";
import { bookmarkPress, liftPanel, phoneMotion, tabPress } from "@/src/redesign/phoneMotion";
import { ToastPills } from "@/src/redesign/ToastPill";
import { subscribeToasts, toast, type Toast } from "@/src/components/feedback/toast";
import { useOutcome } from "@/src/redesign/vehicle/useOutcome";
/* eslint-enable import/first */

type Root = { render: (node: React.ReactNode) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRoot } = require("react-dom/client") as { createRoot: (el: Element) => Root };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const media = { matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() };
const match = jest.fn((query: string) => query.includes("no-preference") ? media : { ...media, matches: false });
const cancel = jest.fn();
const animate = jest.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({ cancel }));
function device(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, value: ua });
}

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(window, "fetch", { configurable: true, value: jest.fn() });
  media.matches = true;
  Object.defineProperty(window, "matchMedia", { configurable: true, value: match });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
  device("Mozilla/5.0 (iPhone) Mobile");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  expect(window.fetch).not.toHaveBeenCalled();
});

it("opts in phone tabs and installed phones, never desktop, tablet, reduced motion or missing support", () => {
  expect(phoneMotion()).toBe(true);
  expect(match).toHaveBeenCalledWith("(max-width: 959px) and (pointer: coarse) and (prefers-reduced-motion: no-preference)");
  device("Mozilla/5.0 (Linux; Android 15) Chrome Mobile Safari");
  Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
  expect(phoneMotion()).toBe(true);
  for (const ua of ["Windows NT 10.0", "Macintosh", "iPad Mobile", "Linux; Android 14 Chrome Safari"]) {
    device(ua);
    expect(phoneMotion()).toBe(false);
    tabPress(host);
  }
  device("iPhone");
  media.matches = false;
  act(() => root.render(<PhoneMark kind="sent" size={40} />));
  expect(host.childElementCount).toBe(0);
  expect(animate).not.toHaveBeenCalled();
  media.matches = true;
  Reflect.deleteProperty(Element.prototype, "animate");
  expect(phoneMotion()).toBe(false);
});

it("plays finite transform-only feedback on insertion and presses, with no replay on a normal refresh", () => {
  const marks = () => (["cover", "deal", "sent", "received", "report", "vin"] as const)
    .map(kind => <PhoneMark key={kind} kind={kind} size={42} />);
  act(() => root.render(marks()));
  act(() => root.render(marks()));
  expect(host.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(6);
  tabPress(host);
  bookmarkPress(host);
  liftPanel(document.createElementNS("http://www.w3.org/2000/svg", "path"));
  expect(animate.mock.calls.map(([, opts]) => opts.duration)).toEqual([260, 260, 340, 340, 320, 280, 250, 200, 120, 160, 150]);
  for (const [frames, opts] of animate.mock.calls) {
    expect(opts.iterations).toBeUndefined();
    expect(frames.every(f => Object.keys(f).join() === "transform")).toBe(true);
    expect(frames.at(-1)?.transform).toBe("none");
  }
  const change = media.addEventListener.mock.calls[0][1] as () => void;
  change();
  expect(cancel).toHaveBeenCalledTimes(1);
  const first = animate.mock.results[0].value as { oncancel: () => void };
  first.oncancel();
  expect(media.removeEventListener).toHaveBeenCalledWith("change", change);
});

it("keeps a single readable confirmation across sheet handoff and dismisses on tap", () => {
  const id = toast.success("Cover given · R 425 000", undefined, "cover");
  let items: Toast[] = [];
  const off = subscribeToasts(next => { items = next; });
  try {
    for (const key of ["sheet", "page"]) {
      act(() => root.render(<ToastPills key={key} items={items} top={18} />));
      expect(host.textContent).toContain("Cover given");
      expect(host.querySelectorAll('[data-phone-mark="cover"]')).toHaveLength(1);
    }
    expect(animate).toHaveBeenCalledTimes(2);
    act(() => host.querySelector<HTMLElement>('[data-testid="toast-success"]')!.click());
    expect(items).toHaveLength(0);
  } finally { off(); toast.dismiss(id); }
});

it("only confirms the requested deal when the server records it", async () => {
  let outcome!: ReturnType<typeof useOutcome>;
  function Deal() {
    outcome = useOutcome({ id: "s1" }, () => {}, []);
    return null;
  }
  act(() => root.render(<Deal />));
  let items: Toast[] = [];
  const off = subscribeToasts(next => { items = next; });
  const done = { outcome: "done" as const, buyer: "stock", final: 150000, reason: null };
  try {
    mockApi.mockRejectedValueOnce(new Error("Save failed"));
    await act(async () => { await outcome.record(done); });
    mockApi.mockResolvedValueOnce({ deal: { done: false } });
    await act(async () => { await outcome.record(done); });
    mockApi.mockResolvedValueOnce({ deal: { done: true } });
    await act(async () => { await outcome.addOffer(100); });
    expect(items.some(t => t.mark)).toBe(false);
    mockApi.mockResolvedValueOnce({ deal: { done: true } });
    await act(async () => { await outcome.record(done); });
    expect(items.filter(t => t.mark)).toEqual([expect.objectContaining({ title: "Deal done", mark: "deal" })]);
    device("Windows NT 10.0");
    mockApi.mockResolvedValueOnce({ deal: { done: true } });
    await act(async () => { await outcome.record(done); });
    expect(items.filter(t => t.mark)).toHaveLength(1);
  } finally { off(); items.forEach(t => toast.dismiss(t.id)); }
});
