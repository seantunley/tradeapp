import { authGeneration } from "@/src/context/authGeneration";

// Only the Upload photo button can ask Scan to launch the picker. A deep link or a
// restored route must never re-open it. No photo or vehicle data goes in the URL.
let requested: { key: string; generation: number; expires: number } | null = null;
let sequence = 0;

export function requestDiscPhoto() {
  requested = { key: String(++sequence), generation: authGeneration(), expires: Date.now() + 30_000 };
  return requested.key;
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
  if (!wantsDiscPhoto(key)) return false;
  requested = null;
  return true;
}
