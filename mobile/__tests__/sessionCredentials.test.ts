/**
 * #714, review of PR #717: what keeps a quiet renewal honest. A late renewal answer is never written over a newer sign-in;
 * only changes that are still on their way hold a sign-out off (a slow read never does, and a hung write stops counting
 * after two minutes); and a change the person sends is work, while signing in and renewing are not.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockStore = new Map<string, string>();
let mockFailSet = "";
let mockFailRemove = "";
const tokenNow = () => mockStore.get("app.auth.token") ?? "";
jest.mock("@/src/utils/storage", () => ({
  storage: {
    secureGet: async (k: string) => mockStore.get(k) ?? "",
    secureSet: async (k: string, v: string) => { if (k === mockFailSet) return false; mockStore.set(k, v); return true; },
    secureRemove: async (k: string) => { if (k === mockFailRemove) return false; mockStore.delete(k); return true; },
  },
}));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));

/* eslint-disable @typescript-eslint/no-require-imports */
const api = require("@/src/api");
const { authGeneration, personGeneration } = require("@/src/context/authGeneration");
const { lastActivityAt, markActivity } = require("@/src/features/session/activity");
/* eslint-enable @typescript-eslint/no-require-imports */

let replies: ((status?: number, body?: unknown) => void)[] = [];
(globalThis as any).fetch = jest.fn(() => new Promise((resolve) => {
  replies.push((status = 200, body: unknown = {}) => resolve({ ok: status < 400, status, text: async () => JSON.stringify(body) }));
}));
const flush = () => new Promise((r) => setTimeout(r, 0));
const MIN = 60_000;

beforeEach(async () => {
  mockFailSet = ""; mockFailRemove = "";
  replies = [];
  await api.keepSession("tokA");
  await flush();
  replies.forEach((r) => r(200));
  replies = [];
  await flush();
});

afterEach(async () => {                                              // nothing left waiting when the test ends
  mockFailSet = ""; mockFailRemove = "";
  replies.forEach((r) => r(200));
  replies = [];
  await flush();
});

test("a new sign-in or another dealership is a new person for an open form. A confirmed sign-in is not (#1499)", async () => {
  await api.keepSession("tokB");
  const signedIn = personGeneration();
  expect(signedIn).toBe(authGeneration());
  await api.keepSession("tokC", { samePerson: true });
  expect(personGeneration()).toBe(signedIn);
  expect(authGeneration()).toBe(signedIn + 1);
  api.setActingDealership("d2");
  expect(personGeneration()).toBe(authGeneration());
  api.setActingDealership(null);
  await api.endSession();
  expect(personGeneration()).toBe(authGeneration());
});

describe("a renewal is fenced by the session it was asked under", () => {
  test("a late answer for the old sign-in is dropped and never written over the new one", async () => {
    const asked = authGeneration();
    await api.keepSession("tokB");                                   // someone signed in again while the renewal was on its way
    expect(await api.renewSession("tokOld", asked)).toBe(false);
    expect(tokenNow()).toBe("tokB");
  });

  test("a late answer after sign-out does not bring the session back", async () => {
    const asked = authGeneration();
    await api.endSession();
    expect(await api.renewSession("tokOld", asked)).toBe(false);
    expect(tokenNow()).toBe("");
  });

  test("an answer for the current session is kept, without moving the session generation", async () => {
    const asked = authGeneration();
    expect(await api.renewSession("tokNew", asked)).toBe(true);
    expect(tokenNow()).toBe("tokNew");
    expect(authGeneration()).toBe(asked);                             // nothing the person has open goes stale
  });

  test("changes to the credentials are applied in the order asked", async () => {
    const asked = authGeneration();
    const late = api.renewSession("tokNew", asked);
    const out = api.endSession();                                     // asked after the renewal, so it wins
    await Promise.all([late, out]);
    expect(tokenNow()).toBe("");
  });
});

describe("signing out reaches the server, and is kept until it has", () => {
  const logoutCalls = () => (globalThis as any).fetch.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/api/auth/logout"));

  test("the token is sent to the server to revoke, the person is signed out here at once, and the kept copy goes once it is confirmed", async () => {
    (globalThis as any).fetch.mockClear();
    await api.endSession();                                          // not held up by the network
    expect(tokenNow()).toBe("");
    expect(JSON.parse(mockStore.get("app.auth.pendingLogout") ?? "[]")).toEqual(["tokA"]);        // kept before anything was forgotten
    await flush();
    expect(logoutCalls()).toHaveLength(1);
    expect(logoutCalls()[0][1].headers.Authorization).toBe("Bearer tokA");
    replies.forEach((r) => r(200));
    await flush();
    expect(JSON.parse(mockStore.get("app.auth.pendingLogout") ?? "[]")).toEqual([]);          // revoked: nothing to send again
  });

  test("a sign-out the server did not confirm is kept, and sent again when the server next answers", async () => {
    await api.endSession();
    await flush();
    replies.forEach((r) => r(500));                                   // the database could not write it
    await flush();
    expect(JSON.parse(mockStore.get("app.auth.pendingLogout") ?? "[]")).toEqual(["tokA"]);
    (globalThis as any).fetch.mockClear();
    await api.keepSession("tokB");
    const read = api.apiFetch("/api/cars");
    await flush();
    replies.forEach((r) => r(200));                                   // the server answers: the pending sign-out goes
    await read;
    await flush();
    expect(logoutCalls()).toHaveLength(1);
    expect(logoutCalls()[0][1].headers.Authorization).toBe("Bearer tokA");   // the OLD token, never the new session's
    replies.forEach((r) => r(200));
    await flush();
    expect(JSON.parse(mockStore.get("app.auth.pendingLogout") ?? "[]")).toEqual([]);
  });
});

describe("shared storage, stale screens and several sign-outs (third review of PR #717)", () => {
  const sentTo = (path: string) => (globalThis as any).fetch.mock.calls.filter((c: any[]) => String(c[0]).endsWith(path));

  test("a renewal is stored only if the stored token is still the one it was made from", async () => {
    await api.keepSession("tokA");
    const gen = authGeneration();
    expect(await api.renewSession("tokNew", gen, "tokOther")).toBe(false);   // another tab replaced it since: left alone
    expect(tokenNow()).toBe("tokA");
    expect(await api.renewSession("tokNew", gen, "tokA")).toBe(true);
    expect(tokenNow()).toBe("tokNew");
  });

  test("reads, writes and auth requests name the sign-in their screen belongs to", async () => {
    await api.keepSession("tokA");
    api.setSessionFamily("F1");
    (globalThis as any).fetch.mockClear();
    const jobs = [api.apiFetch("/api/cars/1", { method: "PATCH", body: "{}" }), api.apiFetch("/api/cars"),
      api.apiFetch("/api/auth/renew", { method: "POST" })];
    await flush(); await flush();
    replies.forEach((r) => r(200));
    await Promise.all(jobs);
    expect(sentTo("/api/cars/1")[0][1].headers["X-Session-Family"]).toBe("F1");
    expect(sentTo("/api/cars")[0][1].headers["X-Session-Family"]).toBe("F1");
    expect(sentTo("/api/auth/renew?split=1")[0][1].headers["X-Session-Family"]).toBe("F1");
    api.setSessionFamily(null);
  });

  test("a second sign-out never replaces one still waiting for the server", async () => {
    await api.endSession();                                            // tokA signs out
    await flush();
    replies.forEach((r) => r(500));                                    // not confirmed
    await flush();
    await api.keepSession("tokB");
    await api.endSession();                                            // tokB signs out
    await flush();
    replies.forEach((r) => r(500));
    await flush();
    expect(JSON.parse(mockStore.get("app.auth.pendingLogout") ?? "[]")).toEqual(["tokA", "tokB"]);
  });

  test("a sign-in step is checked against the session when it is sent, not when it was asked", async () => {
    await api.keepSession("tokA");
    const first = api.apiFetch("/api/auth/mfa/verify", { method: "POST", body: "{}" }).catch((e: any) => e);
    await flush();
    const asked = authGeneration();
    const queued = api.apiFetch("/api/auth/renew", { method: "POST", generation: asked }).catch((e: any) => e);  // waits its turn
    await flush();
    await api.keepSession("tokB");                                     // someone signed in while it waited
    replies.shift()!(200);                                             // the first answers; the queued one's turn comes
    const result = await queued;
    expect(result.name).toBe("SessionChanged");                        // never sent under the new sign-in
    await first;
  });
});

describe("a 401 for a token that was renewed meanwhile is not a sign-out", () => {
  test("the renewed session stays; a 401 for the token still stored signs out as before", async () => {
    const out = jest.fn();
    api.setUnauthorizedHandler(out);
    const stale = api.apiFetch("/api/cars").catch((e: any) => e);
    await flush();
    await api.renewSession("tokRenewed", authGeneration());          // renewed while the request was on its way
    replies.shift()!(401);
    expect((await stale).status).toBe(401);
    expect(out).not.toHaveBeenCalled();
    const real = api.apiFetch("/api/cars").catch((e: any) => e);     // now a request with the stored token is refused
    await flush();
    replies.shift()!(401);
    await real;
    expect(out).toHaveBeenCalledTimes(1);
    api.setUnauthorizedHandler(null);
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
    replies.forEach((r) => r(200));
    await Promise.all([read, write]);
    expect(api.requestsInFlight()).toBe(0);
  });

  test("a change that never gets an answer stops counting after two minutes", async () => {
    void api.apiFetch("/api/cars/2", { method: "POST", body: "{}" }).catch(() => undefined);
    await flush();
    expect(api.requestsInFlight()).toBe(1);
    expect(api.requestsInFlight(Date.now() + 119_000)).toBe(1);
    expect(api.requestsInFlight(Date.now() + 121_000)).toBe(0);
    replies.forEach((r) => r(200));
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
      replies.forEach((r) => r(200));
      await flush();
    }
  });
});


describe("a different shared credential cannot take over an existing tab", () => {
  test("old tab reads and writes are refused before fetch; logout revokes only its own token", async () => {
    await api.keepSession("tokA");
    mockStore.set("app.auth.token", "tokB"); // another tab signed in
    (globalThis as any).fetch.mockClear();
    await expect(api.apiFetch("/api/cars")).rejects.toMatchObject({ name: "SessionChanged" });
    await expect(api.apiFetch("/api/cars/1", { method: "PATCH", body: "{}" })).rejects.toMatchObject({ name: "SessionChanged" });
    expect((globalThis as any).fetch).not.toHaveBeenCalled();
    await api.endSession();
    expect(tokenNow()).toBe("tokB");
    await flush();
    const call = (globalThis as any).fetch.mock.calls.find((c: any[]) => String(c[0]).endsWith("/api/auth/logout"));
    expect(call[1].headers.Authorization).toBe("Bearer tokA");
  });

  test("signed out in another tab: this tab is told why and ends like a 401, it does not start the page again", async () => {
    const ended: (string | undefined)[] = [];
    api.setUnauthorizedHandler((reason?: string) => ended.push(reason));
    await api.keepSession("tokA");
    const late = api.apiFetch("/api/cars"); // on its way when the other tab signs out
    await flush();
    mockStore.delete("app.auth.token");
    (globalThis as any).fetch.mockClear();
    await expect(api.apiFetch("/api/cars/1")).rejects.toMatchObject({ name: "SessionChanged" });
    expect((globalThis as any).fetch).not.toHaveBeenCalled();
    expect(ended).toEqual(["You were signed out in another window. Please sign in again."]);
    replies.shift()!(200, { cars: ["private"] });
    await expect(late).rejects.toMatchObject({ name: "SessionChanged" }); // never shown on a signed-out screen
    api.setUnauthorizedHandler(null);
  });

  test("another sign-in in another tab is not a sign-out: nobody is told they were signed out", async () => {
    const ended = jest.fn();
    api.setUnauthorizedHandler(ended);
    await api.keepSession("tokA");
    mockStore.set("app.auth.token", "tokB");
    await expect(api.apiFetch("/api/cars")).rejects.toMatchObject({ name: "SessionChanged" });
    expect(ended).not.toHaveBeenCalled();
    api.setUnauthorizedHandler(null);
  });
});


describe("credential commit receipts and failed storage", () => {
  async function stepUp(token: string) {
    const result = api.apiFetch("/api/auth/step-up", { method: "POST", body: "{}" });
    await flush();
    replies.shift()!(200, { token });
    return result;
  }

  test("a successful step-up cannot be committed after another tab replaces the credential", async () => {
    const answer = await stepUp("stepA");
    mockStore.set("app.auth.token", "tokB");
    await expect(api.keepSession(answer.token)).rejects.toMatchObject({ name: "SessionChanged" });
    expect(tokenNow()).toBe("tokB");
  });

  test("a successful step-up cannot overwrite a later renewal or a later local sign-in", async () => {
    const answer = await stepUp("stepA");
    await api.renewSession("newA", authGeneration(), "tokA");
    await expect(api.keepSession(answer.token)).rejects.toMatchObject({ name: "SessionChanged" });
    expect(tokenNow()).toBe("newA");
    await api.keepSession("tokA");
    const second = await stepUp("stepB");
    await api.keepSession("tokB");
    await expect(api.keepSession(second.token)).rejects.toMatchObject({ name: "SessionChanged" });
    expect(tokenNow()).toBe("tokB");
  });

  test("a credential is committed once only and storage failure is not success", async () => {
    const answer = await stepUp("stepA");
    const generation = authGeneration();
    mockFailSet = "app.auth.token";
    await expect(api.keepSession(answer.token)).rejects.toThrow("Could not securely");
    expect(tokenNow()).toBe("tokA");
    expect(authGeneration()).toBe(generation);
    await expect(api.renewSession("renewA", generation, "tokA")).rejects.toThrow("Could not securely");
    mockFailSet = "";
    await api.keepSession(answer.token);
    expect(tokenNow()).toBe("stepA");
    await expect(api.keepSession(answer.token)).rejects.toMatchObject({ name: "SessionChanged" });
  });

  test("failed local token deletion is disclosed and the pending proof blocks authenticated use", async () => {
    mockFailRemove = "app.auth.token";
    await expect(api.endSession()).rejects.toThrow("Could not securely");
    expect(tokenNow()).toBe("tokA");
    expect(JSON.parse(mockStore.get("app.auth.pendingLogout") || "[]")).toContain("tokA");
    expect((await api.withSession()).headers.Authorization).toBeUndefined();
    await flush();
    replies.forEach((r) => r(500)); // do not acknowledge a failed server logout
    await flush();
    expect(JSON.parse(mockStore.get("app.auth.pendingLogout") || "[]")).toContain("tokA");
  });

  test("failed durable pending write is disclosed even though local credential is removed", async () => {
    mockFailSet = "app.auth.pendingLogout";
    await expect(api.endSession()).rejects.toThrow("Could not securely");
    expect(tokenNow()).toBe("");
    await flush();
    expect((globalThis as any).fetch.mock.calls.some((c: any[]) =>
      String(c[0]).endsWith("/api/auth/logout") && c[1].headers.Authorization === "Bearer tokA")).toBe(true);
  });
});

test.each(["login", "mfa/verify", "mfa/enrol/confirm", "passkey/verify", "mfa/enrol/start", "renew"])(
  "requests compact dealer data only on a sign-in result (%s)", async (step) => {
    const path = "/api/auth/" + step;
    const request = api.apiFetch(path, { method: "POST", body: "{}" });
    await flush();
    const end = ["mfa/enrol/start", "renew"].includes(step) ? path + "?split=1" : path + "?startup=1&split=1";
    expect(globalThis.fetch).toHaveBeenLastCalledWith(expect.stringMatching(end.replace("?", "\\?") + "$"), expect.anything());
    replies.shift()!(200);
    await request;
  },
);
