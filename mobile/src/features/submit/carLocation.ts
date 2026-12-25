/** Where a car is loaded (#1563). The device is asked once, when the dealer moves past the vehicle step: at the car, and
 *  long before Submit, which waits a moment at most. No answer, or a no, is sent as its reason and never stops the car. */
import { useEffect } from "react";

import { readDeviceLocation } from "./deviceLocation";

export type DeviceLocation =
  | { status: "ok"; lat: number; lng: number; accuracy_m: number | null; read_at: string }
  | { status: "denied" | "unavailable" | "timeout" };

const SUBMIT_WAITS_MS = 3_000;
let reading: Promise<DeviceLocation> | null = null;

/** Reads the position for the car in the form. `on`: past the vehicle step of a new car; back on it, or with another
 *  draft opened, the next car's position is read afresh. */
export function useCarLocation(on: boolean, draftId: string | null) {
  useEffect(() => { reading = null; }, [draftId]);
  useEffect(() => {
    if (on) reading ??= readDeviceLocation();
    else reading = null;
  }, [on, draftId]);
}

/** The position to send with the car, or null when none was asked for. */
export async function carLocation(): Promise<DeviceLocation | null> {
  if (!reading) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<DeviceLocation>((resolve) => { timer = setTimeout(() => resolve({ status: "timeout" }), SUBMIT_WAITS_MS); });
  try { return await Promise.race([reading, late]); } finally { clearTimeout(timer); }
}
