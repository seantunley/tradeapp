/** Where this device is, from the browser. Never rejects. The site's Permissions-Policy must allow geolocation
 *  (infrastructure/cloudflare/web/policy.json), or every read is refused as "denied" without asking. */
import type { DeviceLocation } from "./carLocation";

export function readDeviceLocation(): Promise<DeviceLocation> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) { resolve({ status: "unavailable" }); return; }
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords, timestamp }) => resolve({ status: "ok", lat: coords.latitude, lng: coords.longitude,
          accuracy_m: Math.round(coords.accuracy), read_at: new Date(timestamp).toISOString() }),
        (e) => resolve({ status: e.code === 1 ? "denied" : e.code === 3 ? "timeout" : "unavailable" }),
        { enableHighAccuracy: true, timeout: 20_000, maximumAge: 60_000 },
      );
    } catch { // silent-ok: a browser that refuses the call has no position; the car keeps that reason
      resolve({ status: "unavailable" });
    }
  });
}
