/** #440: modules the server switches on (GET /api/app-config `features`): off when it can't be reached (tried again
 *  next time), off when the server names none, and on only when the server says so. */
import { expect, jest, test } from "@jest/globals";

function load(...replies: unknown[]) {
  const fetchMock = jest.fn<any>();
  for (const r of replies) {
    if (r instanceof Error) fetchMock.mockRejectedValueOnce(r);
    else fetchMock.mockResolvedValueOnce({ ok: true, json: async () => r });
  }
  (globalThis as any).fetch = fetchMock;
  let mod: any;
  jest.isolateModules(() => { mod = require("@/src/utils/features"); });
  return { loadFeatures: mod.loadFeatures as () => Promise<{ rewards: boolean }>, fetchMock };
}

test("unreachable is off and asked again; the server's answer is kept", async () => {
  const { loadFeatures, fetchMock } = load(new Error("offline"), { features: { rewards: true } });
  expect(await loadFeatures()).toEqual({ rewards: false });
  expect(await loadFeatures()).toEqual({ rewards: true });
  expect(await loadFeatures()).toEqual({ rewards: true });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("a server that names no features has rewards off", async () => {
  const { loadFeatures } = load({ min_app_version: "1.0.0" });
  expect(await loadFeatures()).toEqual({ rewards: false });
});
