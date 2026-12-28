/** #1563: the device is asked for its position once per car, and Submit doesn't noticeably wait for it. */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

const mockRead = jest.fn<() => Promise<any>>();
jest.mock("@/src/features/submit/deviceLocation", () => ({ readDeviceLocation: () => mockRead() }));
// eslint-disable-next-line import/first
import { useCarLocation } from "@/src/features/submit/carLocation";
// eslint-disable-next-line import/first
import { readDeviceLocation as readInBrowser } from "../src/features/submit/deviceLocation.web";
// eslint-disable-next-line import/first
import { loadedAt } from "@/src/features/admin-dashboard/sections/car/model";

const HERE = { status: "ok", lat: -26.1, lng: 28.05, accuracy_m: 12, read_at: "2026-12-25T10:00:00.000Z" };
beforeEach(() => { mockRead.mockReset(); mockRead.mockResolvedValue(HERE); });
afterEach(() => { jest.useRealTimers(); });
const VIN_A = "AHTFR22G106012345", VIN_B = "WVWZZZ1KZAW123456";
const form = async () => (await renderHook(() => useCarLocation({ vin: VIN_A, plate: "AAA111GP", make: "Toyota", model: "Hilux" }))).result;

it("asks when told to, once per car, and again for the next one", async () => {
  const car = await form();
  expect(await car.current.carLocation()).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
  for (let press = 0; press < 3; press += 1) await act(async () => { car.current.askLocation(); });
  expect(car.current.locationAsked).toBe(true);
  expect(await car.current.carLocation()).toEqual(HERE);
  expect(mockRead).toHaveBeenCalledTimes(1);
  await act(async () => { car.current.forgetLocation(); });
  expect(car.current.locationAsked).toBe(false);
  expect(await car.current.carLocation()).toBeNull();
  await act(async () => { car.current.askLocation(); });
  expect(mockRead).toHaveBeenCalledTimes(2);
});

it("counts the wait from when the device was asked, and uses an answer that came late", async () => {
  jest.useFakeTimers();
  let answer: (v: unknown) => void = () => {};
  mockRead.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const car = await form();
  await act(async () => { car.current.askLocation(); });
  const early = car.current.carLocation();
  let settled = false;
  void early.then(() => { settled = true; });
  await jest.advanceTimersByTimeAsync(90);
  expect(settled).toBe(false);
  await jest.advanceTimersByTimeAsync(10);
  expect(await early).toEqual({ status: "timeout" });
  // A second try, and one a minute later: no timer runs, so these would hang if they waited.
  expect(await car.current.carLocation()).toEqual({ status: "timeout" });
  await jest.advanceTimersByTimeAsync(60_000);
  expect(await car.current.carLocation()).toEqual({ status: "timeout" });
  answer(HERE);
  await jest.advanceTimersByTimeAsync(0);
  expect(await car.current.carLocation()).toEqual(HERE);
  expect(mockRead).toHaveBeenCalledTimes(1);
});

it("gives a draft only a position it has, and takes the last car's off when the form takes another", async () => {
  const car = await form();
  expect(car.current.draftLocation()).toBeUndefined();
  await act(async () => { car.current.askLocation(); });
  expect(car.current.draftLocation()).toEqual(HERE);
  await act(async () => { car.current.forgetLocation(); }); // a draft opened, or the form cleared
  expect(car.current.draftLocation()).toBeUndefined();
  await act(async () => { car.current.forgetLocation(true); }); // another car's disc in the same form
  expect(car.current.draftLocation()).toBeNull();
  expect(car.current.tookAnotherCar()).toBe(true);
  mockRead.mockResolvedValue({ status: "denied" });
  await act(async () => { car.current.askLocation(); });
  expect(car.current.draftLocation()).toBeNull();
  // Submit says so too: the draft may still hold the last car's, when the save that clears it failed.
  expect(await car.current.carLocation()).toEqual({ status: "denied", another_car: true });
  await act(async () => { car.current.forgetLocation(true); });
  mockRead.mockResolvedValue(HERE);
  await act(async () => { car.current.askLocation(); });
  expect(car.current.draftLocation()).toEqual({ ...HERE, another_car: true });
  await act(async () => { car.current.forgetLocation(); });
  expect(car.current.tookAnotherCar()).toBe(false);
});

it("notices another car typed over this one, and keeps the position of one that is only corrected (#1564)", async () => {
  const { result: car, rerender } = await renderHook(({ vin, plate }: { vin: string; plate: string }) => useCarLocation({ vin, plate, make: "Toyota", model: "Hilux" }),
    { initialProps: { vin: "TBC", plate: "AAA111GP" } });
  const press = () => act(async () => { car.current.askLocation(); });
  await press();
  // The VIN added, corrected on the same registration, then the registration on the same VIN: one car.
  for (const typed of [{ vin: VIN_A, plate: "AAA111GP" }, { vin: "AHTFR22G106012346", plate: "aaa 111 gp" },
    { vin: "AHTFR22G106012346", plate: "AAA112GP" }, { vin: "AHTFR22G106012346", plate: "" }]) {
    await rerender(typed);
    expect(car.current.draftLocation()).toEqual(HERE);
    await press();
  }
  expect(mockRead).toHaveBeenCalledTimes(1);
  expect(car.current.tookAnotherCar()).toBe(false);
  // Another car typed in: its form shows the notice again, and no save before the next press carries or clears a position.
  await rerender({ vin: VIN_B, plate: "BBB222GP" });
  expect(car.current.locationAsked).toBe(false);
  expect(car.current.draftLocation()).toBeUndefined();
  const there = { ...HERE, lat: -33.9 };
  mockRead.mockResolvedValue(there);
  await press();
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(car.current.locationAsked).toBe(true);
  expect(await car.current.carLocation()).toEqual({ ...there, another_car: true });
  expect(car.current.draftLocation()).toEqual({ ...there, another_car: true });
});

it("tells a car that had no VIN or registration by its make and model (#1564)", async () => {
  const hilux = { vin: "TBC", plate: "", make: "Toyota" as string | null, model: "Hilux" as string | null };
  const { result: car, rerender } = await renderHook((now: typeof hilux) => useCarLocation(now), { initialProps: hilux });
  const press = () => act(async () => { car.current.askLocation(); });
  await press();
  // Its VIN and registration filled in, or its model picked again: the same car.
  for (const typed of [{ ...hilux, model: null }, { ...hilux, plate: "AAA111GP" }, { ...hilux, vin: VIN_A, plate: "AAA111GP" }]) {
    await rerender(typed);
    await press();
    expect(car.current.draftLocation()).toEqual(HERE);
  }
  expect(mockRead).toHaveBeenCalledTimes(1);
  await act(async () => { car.current.forgetLocation(); });
  await rerender(hilux);
  await press();
  await rerender({ vin: VIN_B, plate: "BBB222GP", make: "Volkswagen", model: "Golf" });
  expect(car.current.locationAsked).toBe(false);
  await press();
  expect(mockRead).toHaveBeenCalledTimes(3);
  expect(car.current.draftLocation()).toEqual({ ...HERE, another_car: true });
});

it("takes a device call that fails as no position", async () => {
  mockRead.mockImplementation(() => { throw new Error("blocked"); });
  const car = await form();
  await act(async () => { car.current.askLocation(); });
  expect(await car.current.carLocation()).toEqual({ status: "unavailable" });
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
    browser({ getCurrentPosition: () => { throw new Error("blocked"); } });
    expect(await readInBrowser()).toEqual({ status: "unavailable" });
    browser(undefined);
    expect(await readInBrowser()).toEqual({ status: "unavailable" });
  } finally {
    if (had) Object.defineProperty(globalThis, "navigator", had);
  }
});

it("tells an admin the place, or why there is none", () => {
  expect(loadedAt({ loaded_location: HERE })).toEqual({
    text: "-26.10000, 28.05000 (within 12 m), 25 Dec, 12:00", map: "https://www.google.com/maps/search/?api=1&query=-26.1,28.05" });
  expect(loadedAt({ loaded_location: { status: "denied", lat: null, lng: null } })).toEqual({ text: "The dealer didn’t allow location", map: null });
  expect(loadedAt({})).toEqual({ text: "Not recorded", map: null });
});
