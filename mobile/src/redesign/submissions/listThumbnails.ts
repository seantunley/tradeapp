/** Image bytes only, in memory for the current sign-in and acting dealership (#586). */
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

const PREFIX = "application/json; thumbs=v1";
const MAX_KEYS = 96;
const MAX_CHARS = 4 * 1024 * 1024;
type Entry = { id: string; image: string };
const groups = ["waiting", "shared", "given", "declined"] as const;
type Group = typeof groups[number];
type Images = Map<string, Entry>;
const empty = (): Record<Group, Images> => ({
  waiting: new Map(), shared: new Map(), given: new Map(), declined: new Map(),
});
let images = empty();

subscribeAuthGeneration(() => {
  images = empty();
});

// Reserve half of both budgets for Waiting and a sixth for each other group.
// Lend spare capacity to the front of Waiting first, regardless of response order.
function remember(group: Group, page: Images) {
  // Give lists are complete snapshots. Paged readers keep older pages behind the newest.
  if (group === "shared") {
    for (const [key, entry] of images.shared) if (!page.has(key)) page.set(key, entry);
  }
  const candidates = { ...images, [group]: page };
  const next = empty();
  let keys = MAX_KEYS, chars = MAX_CHARS;
  for (const reserved of [true, false]) {
    for (const name of groups) {
      const divisor = name === "waiting" ? 2 : 6;
      let allowance = reserved ? MAX_CHARS / divisor : chars;
      for (const [key, entry] of candidates[name]) {
        if (!keys || (reserved && next[name].size >= MAX_KEYS / divisor)) break;
        if (next[name].has(key) || entry.image.length > allowance) continue;
        next[name].set(key, entry);
        keys--;
        chars -= entry.image.length;
        allowance -= entry.image.length;
      }
    }
  }
  images = next;
}

/** Always read fresh rows. Only the server can decide which pictures still match this request. */
export async function readDealerList(path: string, field: "front_photo" | "thumbnail", signal: AbortSignal, group: Group = "shared", body?: string) {
  const generation = authGeneration();
  // Pin the exact entries offered. A concurrent page may evict them while this one is in flight.
  const offered = images[group];
  const headers = { Accept: [PREFIX, ...offered.keys()].join(".") };
  const response = await apiFetch(path, { signal, generation, headers, ...(body ? { method: "POST", body } : {}) });
  if (signal.aborted || generation !== authGeneration()) {
    throw Object.assign(new Error("Dealer list read cancelled"), { name: "AbortError" });
  }
  // Deal outcomes groups the same authorised car rows by outcome instead of
  // using one submissions array. Keep the response shape and pin one shared offer.
  const buckets = [response?.pending, response?.deal_done, response?.no_deal];
  const rows = path.split("?")[0] === "/api/stats/deal-outcomes/list" && buckets.every(Array.isArray)
    ? buckets.flat() : response?.submissions;
  if (!Array.isArray(rows)) return response;
  const page: Images = new Map();
  for (const row of rows) {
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
      page.set(key, { id: row.id, image });
    }
  }
  remember(group, page);
  return response;
}
