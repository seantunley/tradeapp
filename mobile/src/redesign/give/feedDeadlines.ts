import { apiFetch } from "@/src/api";
import { parseTime } from "@/src/utils/sast";
import type { GiveCar } from "./filters";

export type DeadlineCar = GiveCar & {
  submitted_at?: string;
  my_cover: { id?: string; price_zar: number; created_at?: string; updated_at?: string; status?: string };
};

type CoverList = { submissions?: DeadlineCar[]; has_more?: boolean; truncated?: boolean };
const day = 86_400_000;

function coverKey(car: DeadlineCar) {
  return car.my_cover.id ?? car.id;
}

async function loadHistory(signal: AbortSignal) {
  const cars = new Map<string, DeadlineCar>();
  let page = 0;
  let more = true;
  while (more) {
    const result: CoverList = await apiFetch(`/api/cover/mine?all=1&page=${page}&limit=200`, { signal });
    for (const car of result.submissions ?? []) if (car.my_cover) cars.set(coverKey(car), car);
    more = result.has_more === true;
    page += 1;
  }
  return cars;
}

export async function loadFeedDeadlines(signal: AbortSignal) {
  const [history, given]: [Map<string, DeadlineCar>, CoverList] = await Promise.all([
    loadHistory(signal),
    apiFetch("/api/cover/mine", { signal }),
  ]);
  const standing = new Set<string>();
  for (const car of given.submissions ?? []) {
    if (!car.my_cover) continue;
    const key = coverKey(car);
    standing.add(key);
    history.set(key, car);
  }
  return { cars: [...history.values()], standing, truncated: !!given.truncated };
}

export type DeadlineGroup = "soon" | "later" | "off" | "unknown" | "history";

export function deadlineRows(data: Awaited<ReturnType<typeof loadFeedDeadlines>>, now: number) {
  return data.cars.map(car => {
    const id = coverKey(car);
    const standing = data.standing.has(id);
    const end = parseTime(car.open_until)?.getTime();
    const start = parseTime(car.created_at ?? car.submitted_at)?.getTime();
    const left = end === undefined ? null : end - now;
    const earlyClose = car.can_place_cover === false && left != null && left > 0;
    const elapsed = start === undefined || end === undefined || earlyClose ? null : Math.max(0, Math.min(now, end) - start);
    const unavailable = !standing && data.truncated && (!car.my_cover.status || car.my_cover.status === "active");
    const group: DeadlineGroup = unavailable || (standing && left == null) ? "unknown" : !standing ? "history" :
      left! <= 0 || earlyClose ? "off" : left! <= day ? "soon" : "later";
    return { id, car, standing, end, left, earlyClose, elapsed, group };
  }).sort((a, b) => (a.end ?? Infinity) - (b.end ?? Infinity));
}

export type DeadlineRow = ReturnType<typeof deadlineRows>[number];

export function duration(ms: number | null) {
  if (ms == null) return "—";
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}
