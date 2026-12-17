import { beforeEach, expect, jest, test } from "@jest/globals";

const mockStore = new Map<string, string>();
let mockTokenReads = 0;
jest.mock("@/src/utils/storage", () => ({
  storage: {
    secureGet: async (key: string) => {
      if (key === "app.auth.token") mockTokenReads++;
      return mockStore.get(key) ?? "";
    },
    secureSet: async (key: string, value: string) => { mockStore.set(key, value); return true; },
    secureRemove: async (key: string) => { mockStore.delete(key); return true; },
  },
}));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const api: typeof import("@/src/api") = require("@/src/api");
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const mine = "/api/cover/mine";
const replies: { signal?: AbortSignal | null; reply: () => void }[] = [];
beforeEach(async () => {
  replies.length = 0;
  globalThis.fetch = (_, init) => new Promise<Response>(resolve => {
    replies.push({ signal: init?.signal, reply: () => resolve({
      ok: true, status: 200, text: async () => JSON.stringify({ submissions: [{ id: "one" }] }),
    } as Response) });
  });
  await api.keepSession("tokA");
  mockTokenReads = 0;
});

test("one credential lookup for a burst, fresh validation per answer and independent rows", async () => {
  const requests = [api.apiFetch(mine), api.apiFetch(mine), api.apiFetch("/api/other")];
  await flush();
  expect(mockTokenReads).toBe(1);
  expect(replies).toHaveLength(2);
  const fresh = api.apiFetch(mine);
  await flush();
  expect(replies).toHaveLength(3);
  replies.forEach(r => r.reply());
  const [first, second] = await Promise.all([...requests, fresh]);
  first.submissions[0].id = "edited";
  expect(second.submissions[0].id).toBe("one");
  expect(mockTokenReads).toBe(5);
});

test("a cancelled reader does not cancel another, and the final one stops transport", async () => {
  const a = new AbortController(), b = new AbortController();
  const first = api.apiFetch(mine, { signal: a.signal });
  const second = api.apiFetch(mine, { signal: b.signal });
  await flush();
  expect(replies).toHaveLength(1);
  a.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(replies[0].signal?.aborted).toBe(false);
  b.abort();
  await expect(second).rejects.toMatchObject({ name: "AbortError" });
  expect(replies[0].signal?.aborted).toBe(true);
  replies[0].reply();
  await flush();
});

test("visits, custom headers and changes never borrow a response", async () => {
  const visit = "/api/cover/submissions?worklist=1&personal=1&visit=1";
  const requests = [api.apiFetch(visit), api.apiFetch(visit), api.apiFetch(mine),
    api.apiFetch(mine, { headers: { Accept: "application/json; thumbs=v1" } }),
    api.apiFetch(mine, { method: "POST" }), api.apiFetch(mine)];
  await flush();
  expect(replies).toHaveLength(requests.length);
  replies.forEach(r => r.reply());
  await Promise.all(requests);
});

test("a dealership switch fences both readers and forces a new request", async () => {
  const old = [api.apiFetch(mine), api.apiFetch(mine)];
  await flush();
  api.setActingDealership("other");
  const current = api.apiFetch(mine);
  await flush();
  expect(replies).toHaveLength(2);
  replies.forEach(r => r.reply());
  await Promise.all(old.map(read => expect(read).rejects.toMatchObject({ name: "SessionChanged" })));
  await expect(current).resolves.toHaveProperty("submissions");
  api.setActingDealership(null);
});

test("aborting before dispatch costs no network request and a new read may proceed", async () => {
  const stop = new AbortController();
  const first = api.apiFetch(mine, { signal: stop.signal });
  stop.abort();
  const second = api.apiFetch(mine);
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  await flush();
  expect(replies).toHaveLength(1);
  replies[0].reply();
  await expect(second).resolves.toHaveProperty("submissions");
});
