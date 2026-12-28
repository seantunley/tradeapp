/** Where a car is loaded (#1563). The device is asked once per car, when the dealer first presses Continue or Submit with
 *  the notice on screen. No answer, or a no, is sent as its reason and never stops the car. */
import { useCallback, useRef, useState } from "react";

import { readDeviceLocation } from "./deviceLocation";

export type DeviceLocation =
  | { status: "ok"; lat: number; lng: number; accuracy_m: number | null; read_at: string }
  | { status: "denied" | "unavailable" | "timeout" };

/** How long after the device was asked a submit may still wait for it: enough for an answer the device already has (a
 *  refusal, a recent position), too short to notice. */
const WAIT_MS = 100;
type Reading = { asked: number; answer: DeviceLocation | null; done: Promise<unknown> };

function read(): Reading {
  const reading: Reading = { asked: Date.now(), answer: null, done: Promise.resolve() };
  reading.done = Promise.resolve().then(readDeviceLocation)
    .catch((): DeviceLocation => ({ status: "unavailable" })) // silent-ok: a device that can't answer is expected; the car keeps that reason
    .then((answer) => { reading.answer = answer; });
  return reading;
}

/** The position of the car in the form. `forgetLocation` belongs to every way the form is given to another car. */
export function useCarLocation() {
  const reading = useRef<Reading | null>(null);
  const [locationAsked, setLocationAsked] = useState(false);
  const askLocation = useCallback(() => {
    reading.current ??= read();
    setLocationAsked(true);
  }, []);
  const swapped = useRef(false);
  /** `anotherCar`: the form goes on with another car, so what its draft holds is the last one's. */
  const forgetLocation = useCallback((anotherCar = false) => {
    reading.current = null;
    swapped.current = anotherCar;
    setLocationAsked(false);
  }, []);
  /** What a save of the draft carries: the position, once the device has given one. Undefined leaves the draft's as it
   *  is, null takes it off. Never waits. */
  const draftLocation = useCallback((): DeviceLocation | null | undefined => {
    const answer = reading.current?.answer;
    return answer?.status === "ok" ? answer : swapped.current ? null : undefined;
  }, []);
  /** What to send with the car, or null when the device wasn't asked. The wait counts from when it was asked, so a try
   *  long after, or a second one, doesn't wait; an answer that came late is still used. */
  const carLocation = useCallback(async (): Promise<DeviceLocation | null> => {
    const now = reading.current;
    if (!now) return null;
    const left = now.asked + WAIT_MS - Date.now();
    if (!now.answer && left > 0) await Promise.race([now.done, new Promise((resolve) => { setTimeout(resolve, left); })]);
    return now.answer ?? { status: "timeout" };
  }, []);
  return { locationAsked, askLocation, forgetLocation, carLocation, draftLocation };
}
