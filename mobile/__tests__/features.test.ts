/** #440 and the review of #441: modules the server switches on (GET /api/app-config `features`). Off while loading
 *  and whenever the server can't be reached (fail closed, asked again next time); a server answer is reused for a
 *  while, then asked again; a change on the server reaches screens already open, on and off, without a reload. */
import { expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

function fresh(...replies: unknown[]) {
  const fetchMock = jest.fn<any>();
  for (const r of replies) {
    if (r instanceof Error) fetchMock.mockRejectedValueOnce(r);
    else fetchMock.mockResolvedValueOnce({ ok: true, json: async () => r });
  }
  (globalThis as any).fetch = fetchMock;
  let mod: any;
  jest.isolateModules(() => { mod = require("@/src/utils/features"); });
  return { mod, fetchMock };
}

test("unreachable is off and asked again; an answer is reused until it is old", async () => {
  const { mod, fetchMock } = fresh(new Error("offline"), { features: { rewards: true } }, { min_app_version: "1" });
  expect(await mod.refreshFeatures()).toEqual({ rewards: false, tradingDesk: false, feedDays: false, billingOff: false, loaded: true });
  expect(await mod.refreshFeatures()).toEqual({ rewards: true, tradingDesk: false, feedDays: false, billingOff: false, loaded: true });
  expect(await mod.refreshFeatures()).toEqual({ rewards: true, tradingDesk: false, feedDays: false, billingOff: false, loaded: true });   // reused: not asked again
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const now = Date.now();
  jest.spyOn(Date, "now").mockReturnValue(now + mod.TTL_MS + 1);
  expect(await mod.refreshFeatures()).toEqual({ rewards: false, tradingDesk: false, feedDays: false, billingOff: false, loaded: true });  // old: asked; names none: off
  jest.restoreAllMocks();
});

test("open screens follow the server on and off without a reload", async () => {
  // The shared module (not an isolated copy): its hook must use the same React as renderHook.
  const { fetchMock } = fresh();
  for (const on of [true, false, true]) {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ features: { rewards: on, trading_desk: on } }) });
  }
  const mod = require("@/src/utils/features");
  const hook = await renderHook(() => mod.useFeatures());
  await act(async () => { await mod.refreshFeatures(); });
  expect(hook.result.current).toEqual({ rewards: true, tradingDesk: true, feedDays: false, billingOff: false, loaded: true });
  await act(async () => { await mod.refreshFeatures(true); });                     // as when the app comes back
  expect(hook.result.current).toEqual({ rewards: false, tradingDesk: false, feedDays: false, billingOff: false, loaded: true });
  await act(async () => { await mod.refreshFeatures(true); });
  expect(hook.result.current).toEqual({ rewards: true, tradingDesk: true, feedDays: false, billingOff: false, loaded: true });
});


test("a car's own days count as kept only on the server's word, asked again before a number is sent (#1063)", async () => {
  const { mod } = fresh({ features: { rewards: true, feed_days: true } }, new Error("offline"), { features: { rewards: true } },
    { features: { feed_days: true } });
  expect((await mod.refreshFeatures()).feedDays).toBe(true);
  expect(await mod.feedDaysConfirmed()).toBe(false);                         // not reached: nothing confirmed
  expect(await mod.refreshFeatures()).toEqual({ rewards: true, tradingDesk: false, feedDays: false, billingOff: false, loaded: true }); // an older server
  expect(await mod.feedDaysConfirmed()).toBe(true);
});

test("billing counts as off only on the server's word; unknown or unreachable still asks for the account (#924)", async () => {
  const { mod } = fresh({ features: { billing: false } }, new Error("offline"), { features: { rewards: true } });
  expect((await mod.refreshFeatures()).billingOff).toBe(true);
  expect((await mod.refreshFeatures(true)).billingOff).toBe(false);  // unreachable
  expect((await mod.refreshFeatures(true)).billingOff).toBe(false);  // an older server that doesn't say
});

test("a failed check keeps the choice on screen and turns the switched modules off", async () => {
  const { mod } = fresh({ features: { rewards: true, feed_days: true } }, new Error("offline"));
  await mod.refreshFeatures();
  expect(await mod.refreshFeatures(true)).toEqual({ rewards: false, tradingDesk: false, feedDays: true, billingOff: false, loaded: true });
});

test("startup config and feature readers join one request, then a later check reads again", async () => {
  const fetchMock = jest.fn<any>();
  let release: (value: unknown) => void = () => {};
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ features: { rewards: false } }) });
  (globalThis as any).fetch = fetchMock;
  let mod: any, config: any;
  jest.isolateModules(() => {
    mod = require("@/src/utils/features");
    config = require("@/src/utils/appConfig");
  });
  const flags = mod.refreshFeatures();
  const update = config.readAppConfig();
  await Promise.resolve();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  release({ ok: true, json: async () => ({ features: { rewards: true, trading_desk: true }, min_app_version: "1.2.3" }) });
  expect(await flags).toEqual({ rewards: true, tradingDesk: true, feedDays: false, billingOff: false, loaded: true });
  expect((await update).min_app_version).toBe("1.2.3");
  await config.readAppConfig();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
