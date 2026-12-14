/** Image bytes only, in memory for the current sign-in and acting dealership (#586). */
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

const PREFIX = "application/json; thumbs=v1";
const MAX_KEYS = 96;
const MAX_CHARS = 4 * 1024 * 1024;
type Entry = { id: string; image: string };
const images = new Map<string, Entry>();
let size = 0;

subscribeAuthGeneration(() => {
  images.clear();
  size = 0;
});

function remember(key: string, id: string, image: string) {
  const previous = images.get(key);
  if (previous) {
    size -= previous.image.length;
    images.delete(key);
  }
  images.set(key, { id, image });
  size += image.length;
  while (images.size > MAX_KEYS || size > MAX_CHARS) {
    const oldest = images.keys().next().value!;
    size -= images.get(oldest)!.image.length;
    images.delete(oldest);
  }
}

/** Always read fresh rows. Only the server can decide which pictures still match this request. */
export async function readDealerList(path: string, field: "front_photo" | "thumbnail", signal: AbortSignal) {
  const generation = authGeneration();
  // Pin the exact entries offered. A concurrent page may evict them while this one is in flight.
  const offered = new Map(images);
  const headers = { Accept: [PREFIX, ...offered.keys()].join(".") };
  const response = await apiFetch(path, { signal, generation, headers });
  if (signal.aborted || generation !== authGeneration()) {
    throw Object.assign(new Error("Dealer list read cancelled"), { name: "AbortError" });
  }
  if (!Array.isArray(response?.submissions)) return response;
  for (const row of response.submissions) {
    const key = row?.thumbnail_key;
    if (typeof key !== "string" || !/^[0-9a-f]{32}$/.test(key) || typeof row.id !== "string") continue;
    delete row.thumbnail_key;
    if (row[field] === null) {
      const cached = offered.get(key);
      if (!cached || cached.id !== row.id) throw new Error("Unrecognised list thumbnail");
      row[field] = cached.image;
    }
    const image = row[field];
    if (typeof image === "string" && image.length <= 256 * 1024 && image.startsWith("data:image/")) {
      remember(key, row.id, image);
    }
  }
  return response;
}
