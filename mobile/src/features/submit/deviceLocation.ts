/** Where this device is, on iOS and Android (the browser's is deviceLocation.web.ts). Never throws. */
import * as Location from "expo-location";

import type { DeviceLocation } from "./carLocation";

export async function readDeviceLocation(): Promise<DeviceLocation> {
  try {
    const { granted } = await Location.requestForegroundPermissionsAsync();
    if (!granted) return { status: "denied" };
    const { coords, timestamp } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    return { status: "ok", lat: coords.latitude, lng: coords.longitude,
      accuracy_m: coords.accuracy == null ? null : Math.round(coords.accuracy), read_at: new Date(timestamp).toISOString() };
  } catch { // silent-ok: location switched off or no signal is expected; the car keeps that reason
    return { status: "unavailable" };
  }
}
