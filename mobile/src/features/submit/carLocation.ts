/** Where a car is loaded (#1563). The device is asked once per car, when the dealer first presses Continue or Submit with
 *  the notice on screen. No answer, or a no, is sent as its reason and never stops the car. */
import { useCallback, useEffect, useRef, useState } from "react";

import { isVin, typedVin } from "@/src/utils/vin";
import { readDeviceLocation } from "./deviceLocation";

type Answer =
  | { status: "ok"; lat: number; lng: number; accuracy_m: number | null; read_at: string }
  | { status: "denied" | "unavailable" | "timeout" };
/** `another_car`: the form went on with another car, so the position its draft holds is the last one's. Without it the
 *  server keeps the first position a car's draft was saved with (owner, 28 December 2026). */
export type DeviceLocation = Answer & { another_car?: true };

/** How long after the device was asked a submit may still wait for it: enough for an answer the device already has (a
 *  refusal, a recent position), too short to notice. */
const WAIT_MS = 100;
type Car = { vin: string; plate: string; make: string | null; model: string | null };
type Reading = { car: Car; asked: number; answer: DeviceLocation | null; done: Promise<unknown> };

const bare = (plate: string) => plate.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Whether the form was typed over with another car. A VIN corrected on the same registration is a typing slip, and one
 *  that isn't whole yet says nothing. With neither to compare, the make and model tell. The server decides the same way
 *  (other_vehicle in submission_builder.py). */
function otherCar(was: Car, now: Car) {
  const before = bare(was.plate), after = bare(now.plate);
  if (before && before === after) return false;
  if (isVin(was.vin) && isVin(now.vin)) return typedVin(was.vin) !== typedVin(now.vin);
  return (!!before && !!after)
    || (!!was.make && !!was.model && !!now.make && !!now.model && (was.make !== now.make || was.model !== now.model));
}

function read(car: Car): Reading {
  const reading: Reading = { car, asked: Date.now(), answer: null, done: Promise.resolve() };
  reading.done = Promise.resolve().then(readDeviceLocation)
    .catch((): DeviceLocation => ({ status: "unavailable" })) // silent-ok: a device that can't answer is expected; the car keeps that reason
    .then((answer) => { reading.answer = answer; });
  return reading;
}

/** The position of the car in the form. `forgetLocation` belongs to every way the form is given to another car at once;
 *  one typed over by hand is noticed here, at the next press. */
export function useCarLocation(car: Car) {
  const reading = useRef<Reading | null>(null);
  const [asked, setAsked] = useState<Car | null>(null);
  const now = useRef(car);
  useEffect(() => { now.current = car; });
  const swapped = useRef(false);
  /** `anotherCar`: the form goes on with another car, so what its draft holds is the last one's. */
  const forgetLocation = useCallback((anotherCar = false) => {
    reading.current = null;
    swapped.current = anotherCar;
    setAsked(null);
  }, []);
  const askLocation = useCallback(() => {
    if (reading.current && otherCar(reading.current.car, now.current)) forgetLocation(true);
    const held = (reading.current ??= read(now.current));
    // The same car, with what was corrected or added since.
    const { vin, plate, make, model } = now.current, was = held.car;
    held.car = { vin: isVin(vin) ? vin : was.vin, plate: plate || was.plate, ...(make && model ? { make, model } : { make: was.make, model: was.model }) };
    setAsked(held.car);
  }, [forgetLocation]);
  const tookAnotherCar = useCallback(() => swapped.current, []);
  const marked = useCallback((answer: DeviceLocation): DeviceLocation => (swapped.current ? { ...answer, another_car: true } : answer), []);
  /** What a save of the draft carries: the position, once the device has given one. Undefined leaves the draft's as it
   *  is, null takes it off. Never waits. While another car is being typed over this one, neither. */
  const draftLocation = useCallback((): DeviceLocation | null | undefined => {
    if (reading.current && otherCar(reading.current.car, now.current)) return undefined;
    const answer = reading.current?.answer;
    return answer?.status === "ok" ? marked(answer) : swapped.current ? null : undefined;
  }, [marked]);
  /** What to send with the car, or null when the device wasn't asked. The wait counts from when it was asked, so a try
   *  long after, or a second one, doesn't wait; an answer that came late is still used. */
  const carLocation = useCallback(async (): Promise<DeviceLocation | null> => {
    const held = reading.current;
    if (!held) return null;
    const left = held.asked + WAIT_MS - Date.now();
    if (!held.answer && left > 0) await Promise.race([held.done, new Promise((resolve) => { setTimeout(resolve, left); })]);
    return marked(held.answer ?? { status: "timeout" });
  }, [marked]);
  const locationAsked = !!asked && !otherCar(asked, car);
  return { locationAsked, askLocation, forgetLocation, carLocation, draftLocation, tookAnotherCar };
}
