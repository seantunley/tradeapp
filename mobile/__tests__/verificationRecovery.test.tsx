/** @jest-environment jsdom */
import React, { act } from "react";
import { expect, jest, test } from "@jest/globals";
import { ensureScriptLoaded } from "@/src/components/TurnstileWidget";
import { VerificationPanel } from "@/src/features/operations/securityWall/VerificationPanel";
import type { Dataset } from "@/src/features/operations/securityWall/model";

jest.mock("@/src/features/operations/wall/Icon", () => ({ Icon: () => null }));
jest.mock("react-native", () => ({ StyleSheet: { create: (x: unknown) => x }, Platform: { OS: "web" } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRoot } = require("react-dom/client") as { createRoot: (el: Element) => { render: (node: React.ReactNode) => void; unmount: () => void } };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("failed scripts and stalled downloads are removed before a shared retry", async () => {
  jest.useFakeTimers();
  try {
    const first = ensureScriptLoaded();
    expect(ensureScriptLoaded()).toBe(first);
    const script = document.getElementById("cf-turnstile-script")!;
    script.dispatchEvent(new Event("error"));
    await expect(first).rejects.toThrow();
    expect(script.isConnected).toBe(false);
    const stalled = ensureScriptLoaded();
    jest.advanceTimersByTime(10000);
    await expect(stalled).rejects.toThrow();
    const last = ensureScriptLoaded();
    window.turnstile = { render: () => "widget", remove: () => undefined, reset: () => undefined };
    document.getElementById("cf-turnstile-script")!.dispatchEvent(new Event("load"));
    await expect(last).resolves.toBeUndefined();
  } finally {
    delete window.turnstile;
    document.getElementById("cf-turnstile-script")?.remove();
    jest.useRealTimers();
  }
});

test("the live wall distinguishes browser recovery, server refusal and stale data", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const d = { end: 1000, current: { verification: { since: 100, forms: {
    onboarding: { load: 1, recovered: 1, last: 905 }, login: { rejected: 1, verified: 3 },
  } } } } as unknown as Dataset;
  await act(async () => root.render(<VerificationPanel d={d} paused={false} stale={false} />));
  expect(host.textContent).toContain("2 failures");
  await act(async () => host.querySelector("button")!.click());
  expect(host.textContent).toContain("Start application");
  expect(host.textContent).toContain("1 recovered");
  expect(host.textContent).toContain("1 refused");
  await act(async () => root.render(<VerificationPanel d={d} paused={false} stale />));
  expect(host.textContent).toContain("Stale");
  await act(async () => root.unmount());
});
