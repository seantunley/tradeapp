import type { ImagePickerResult } from "expo-image-picker";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

// The browser needs a tap to open a file chooser. Carry its result to Scan in
// memory once. Native opens the picker on Scan instead. Only the key may travel
// in a URL, and a restored route has no pending request to replay.
const lifetime = 30_000;
let requested: { key: string; generation: number; expires: number; photo?: ImagePickerResult } | null = null;
let sequence = 0;
let cleanup: (() => void) | undefined;

function clearRequest() {
  requested = null;
  cleanup?.();
  cleanup = undefined;
}

export function requestDiscPhoto(photo?: ImagePickerResult) {
  clearRequest();
  const key = String(++sequence);
  requested = { key, generation: authGeneration(), expires: Date.now() + lifetime, photo };
  if (photo) {
    // Drop even an unclaimed image if navigation fails or the account or dealership changes.
    const timer = setTimeout(clearRequest, lifetime);
    const unsubscribe = subscribeAuthGeneration(clearRequest);
    cleanup = () => { clearTimeout(timer); unsubscribe(); };
  }
  return key;
}

export function wantsDiscPhoto(key?: string) {
  return (
    !!requested &&
    requested.key === key &&
    Date.now() < requested.expires &&
    requested.generation === authGeneration()
  );
}

export function takeDiscPhotoRequest(key?: string) {
  if (!wantsDiscPhoto(key)) return null;
  const visit = requested;
  clearRequest();
  return visit;
}
