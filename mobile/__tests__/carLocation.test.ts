/** #1563: the device is asked for its position once per car, and Submit never waits long for it. */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { renderHook } from "@testing-library/react-native";

const mockRead = jest.fn<() => Promise<any>>();
jest.mock("@/src/features/submit/deviceLocation", () => ({ readDeviceLocation: () => mockRead() }));
// eslint-disable-next-line import/first
import { carLocation, useCarLocation } from "@/src/features/submit/carLocation";
// eslint-disable-next-line import/first
import { readDeviceLocation as readInBrowser } from "../src/features/submit/deviceLocation.web";
// eslint-disable-next-line import/first
import { loadedAt } from "@/src/features/admin-dashboard/sections/car/model";

const HERE = { status: "ok", lat: -26.1, lng: 28.05, accuracy_m: 12, read_at: "2026-12-25T10:00:00.000Z" };
type Props = { on: boolean; draft: string | null };
const form = (initialProps: Props) => renderHook(({ on, draft }: Props) => useCarLocation(on, draft), { initialProps });

beforeEach(() => { mockRead.mockReset(); mockRead.mockResolvedValue(HERE); });
afterEach(() => { jest.useRealTimers(); });

it("asks past the vehicle step only, once per car, and again for the next one", async () => {
  const view = await form({ on: false, draft: null });
  expect(await carLocation()).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
  await view.rerender({ on: true, draft: null });
  expect(await carLocation()).toEqual(HERE);
  expect(await carLocation()).toEqual(HERE);
  expect(mockRead).toHaveBeenCalledTimes(1);
  await view.rerender({ on: true, draft: "another" }); // a draft opened over it is another car
  expect(await carLocation()).toEqual(HERE);
  expect(mockRead).toHaveBeenCalledTimes(2);
  await view.rerender({ on: false, draft: "another" });
  expect(await carLocation()).toBeNull();
});

it("lets the car go after three seconds without an answer", async () => {
  jest.useFakeTimers();
  mockRead.mockReturnValue(new Promise(() => {}));
  await form({ on: true, draft: null });
  const sent = carLocation();
  await jest.advanceTimersByTimeAsync(3_000);
  expect(await sent).toEqual({ status: "timeout" });
});

it("turns the browser's answers into a position or a reason", async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const browser = (geolocation: unknown) => Object.defineProperty(globalThis, "navigator", { configurable: true, value: { geolocation } });
  try {
    browser({ getCurrentPosition: (ok: any) => ok({ coords: { latitude: -26.1, longitude: 28.05, accuracy: 11.7 }, timestamp: Date.parse(HERE.read_at) }) });
    expect(await readInBrowser()).toEqual(HERE);
    for (const [code, status] of [[1, "denied"], [2, "unavailable"], [3, "timeout"]] as const) {
      browser({ getCurrentPosition: (_: unknown, no: any) => no({ code }) });
      expect(await readInBrowser()).toEqual({ status });
    }
    browser(undefined);
    expect(await readInBrowser()).toEqual({ status: "unavailable" });
  } finally {
    if (had) Object.defineProperty(globalThis, "navigator", had);
  }
});

it("tells an admin the place, or why there is none", () => {
  expect(loadedAt({ loaded_location: HERE })).toEqual({
    text: "-26.10000, 28.05000 (within 12 m)", map: "https://www.google.com/maps/search/?api=1&query=-26.1,28.05" });
  expect(loadedAt({ loaded_location: { status: "denied", lat: null, lng: null } })).toEqual({ text: "The dealer didn’t allow location", map: null });
  expect(loadedAt({})).toEqual({ text: "Not recorded", map: null });
});
