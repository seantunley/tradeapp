/**
 * #714, review of PR #717: what keeps a quiet renewal honest. A late renewal answer is never written over a newer sign-in;
 * only changes that are still on their way hold a sign-out off (a slow read never does, and a hung write stops counting
 * after two minutes); and a change the person sends is work, while signing in and renewing are not.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

let mockToken = "";
jest.mock("@/src/utils/storage", () => ({
  storage: {
    secureGet: async () => mockToken,
    secureSet: async (_k: string, v: string) => { mockToken = v; return true; },
    secureRemove: async () => { mockToken = ""; return true; },
  },
}));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));

/* eslint-disable @typescript-eslint/no-require-imports */
const api = require("@/src/api");
const { authGeneration } = require("@/src/context/authGeneration");
const { lastActivityAt, markActivity } = require("@/src/features/session/activity");
/* eslint-enable @typescript-eslint/no-require-imports */

let replies: (() => void)[] = [];
(globalThis as any).fetch = jest.fn(() => new Promise((resolve) => {
  replies.push(() => resolve({ ok: true, status: 200, text: async () => "{}" }));
}));
const flush = () => new Promise((r) => setTimeout(r, 0));
const MIN = 60_000;

beforeEach(async () => {
  replies = [];
  await api.keepSession("tokA");
  await flush();
  replies.forEach((r) => r());
  replies = [];
  await flush();
});

describe("a renewal is fenced by the session it was asked under", () => {
  test("a late answer for the old sign-in is dropped and never written over the new one", async () => {
    const asked = authGeneration();
    await api.keepSession("tokB");                                   // someone signed in again while the renewal was on its way
    expect(await api.renewSession("tokOld", asked)).toBe(false);
    expect(mockToken).toBe("tokB");
  });

  test("a late answer after sign-out does not bring the session back", async () => {
    const asked = authGeneration();
    await api.endSession();
    expect(await api.renewSession("tokOld", asked)).toBe(false);
    expect(mockToken).toBe("");
  });

  test("an answer for the current session is kept, without moving the session generation", async () => {
    const asked = authGeneration();
    expect(await api.renewSession("tokNew", asked)).toBe(true);
    expect(mockToken).toBe("tokNew");
    expect(authGeneration()).toBe(asked);                             // nothing the person has open goes stale
  });

  test("changes to the credentials are applied in the order asked", async () => {
    const asked = authGeneration();
    const late = api.renewSession("tokNew", asked);
    const out = api.endSession();                                     // asked after the renewal, so it wins
    await Promise.all([late, out]);
    expect(mockToken).toBe("");
  });
});

describe("what counts as a request on its way", () => {
  test("a change counts, a read does not, and neither once it has been answered", async () => {
    expect(api.requestsInFlight()).toBe(0);
    const read = api.apiFetch("/api/cars");
    await flush();
    expect(api.requestsInFlight()).toBe(0);                          // a slow list never holds a sign-out off
    const write = api.apiFetch("/api/cars/1", { method: "PATCH", body: "{}" });
    await flush();
    expect(api.requestsInFlight()).toBe(1);
    replies.forEach((r) => r());
    await Promise.all([read, write]);
    expect(api.requestsInFlight()).toBe(0);
  });

  test("a change that never gets an answer stops counting after two minutes", async () => {
    void api.apiFetch("/api/cars/2", { method: "POST", body: "{}" }).catch(() => undefined);
    await flush();
    expect(api.requestsInFlight()).toBe(1);
    expect(api.requestsInFlight(Date.now() + 119_000)).toBe(1);
    expect(api.requestsInFlight(Date.now() + 121_000)).toBe(0);
    replies.forEach((r) => r());
    await flush();
  });
});

describe("what counts as work", () => {
  test("a change the person sends is work; signing in and renewing are not", async () => {
    jest.useFakeTimers({ doNotFake: ["setTimeout", "setImmediate", "nextTick"] });
    try {
      jest.setSystemTime(new Date("2026-12-09T10:00:00Z"));
      const t0 = Date.now();
      markActivity();                                                // work at t0
      jest.setSystemTime(t0 + 5 * MIN);
      void api.apiFetch("/api/auth/renew", { method: "POST" }).catch(() => undefined);
      await flush();
      expect(lastActivityAt()).toBe(t0);                            // a renewal is not work
      void api.apiFetch("/api/cars/3", { method: "PUT", body: "{}" }).catch(() => undefined);
      await flush();
      expect(lastActivityAt()).toBe(t0 + 5 * MIN);                  // a save is
    } finally {
      jest.useRealTimers();
      replies.forEach((r) => r());
      await flush();
    }
  });
});
