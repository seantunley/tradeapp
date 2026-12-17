import { redoPriority, type GiveCar } from "./filters";

const aliases = new Map([["vw", "volkswagen"], ["mercedes", "mercedes-benz"],
  ["mercedes benz", "mercedes-benz"], ["citroën", "citroen"]]);
export function makeKey(name: string) {
  const key = name.trim().toLowerCase();
  return aliases.get(key) ?? key;
}

// Only search is fuzzy. Never use a partial name to assign a vote or a badge.
function searchKey(name: string) {
  return name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f\s._-]/g, "");
}

export function matchMakes(makes: string[], query: string) {
  const term = searchKey(query);
  if (!term) return makes;
  const also = new Set(Array.from(aliases).filter(([alias]) => searchKey(alias).startsWith(term)).map(([, key]) => key));
  return makes.filter(name => searchKey(name).includes(term) || also.has(makeKey(name)));
}

export function orderMakes(makes: string[], cars: GiveCar[]) {
  const counts = new Map<string, number>();
  for (const car of cars) {
    const key = makeKey(car.make_name ?? "");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...makes].sort((a, b) => (counts.get(makeKey(b)) ?? 0) - (counts.get(makeKey(a)) ?? 0)
    || a.localeCompare(b, "en"));
}

export const bodies = ["Bakkie", "SUV", "Hatchback", "Sedan"];
export const bands = ["Under 50k", "50–100k", "100–150k", "150–200k", "200k+"];
export const pickKey = (name: string) => bands.includes(name) ? "km" + bands.indexOf(name) : makeKey(name);
const otherKeys = new Set([...bodies, ...bands].map(pickKey));
export type Picks = Record<string, -1 | 1 | 2>;

export function availablePicks(picks: Picks, makes: string[]): Picks {
  const keys = new Set(makes.map(makeKey));
  return Object.fromEntries(Object.entries(picks).filter(([key]) => otherKeys.has(key) || keys.has(key)));
}

export function changePick(picks: Picks, key: string, pass: boolean): Picks {
  const next = { ...picks };
  const old = picks[key];
  if (pass ? old === -1 : old === 2) delete next[key];
  else next[key] = pass ? -1 : old === 1 ? 2 : 1;
  return next;
}

// Mirror core.cover_picks for instant previews, including during a refresh after saving.
function attributes(car: GiveCar) {
  const make = car.make_name?.trim();
  const km = car.mileage;
  return [
    make && !otherKeys.has(pickKey(make)) ? make : undefined,
    bodies.find(b => b.toLowerCase() === car.body_type?.trim().toLowerCase()),
    typeof km === "number" && km >= 0 ? bands[Math.min(4, Math.floor(km / 50000))] : undefined,
  ].filter((v): v is string => !!v);
}

function rate(car: GiveCar, picks: Picks, learning: boolean) {
  const favourites: string[] = [], likes: string[] = [];
  let passes = 0;
  for (const name of attributes(car)) {
    const vote = picks[pickKey(name)];
    if (vote === 2) favourites.push(name);
    else if (vote === 1) likes.push(name);
    else if (vote === -1) passes++;
  }
  const stars = favourites.length;
  const score = stars ? (passes ? 16 : 32) + 4 * stars + likes.length - passes : 4 * likes.length - passes;
  const history = learning && Number.isFinite(car.preference_bonus) ? Number(car.preference_bonus) : 0;
  return { car, score, history, passes, favourites, likes };
}

export function points(car: GiveCar, picks: Picks) {
  return rate(car, picks, false).score;
}

type Rated = ReturnType<typeof rate>;
type Badge = { top: boolean; title: string; detail: string };

// One covered car can contribute at most 12 (4 each for make, body and mileage).
const strongHistory = 16;
function qualifies({ passes, favourites, likes, history }: Rated) {
  return !passes && (favourites.length + likes.length >= 2 || history >= strongHistory);
}

function badge({ favourites, likes }: Rated): Badge {
  const names = [...favourites, ...likes];
  const top = favourites.length >= 2 || (favourites.length === 1 && names.length === 3);
  const details = names.map(n => bands.includes(n) ? n + " km" : n);
  if (names.length < 2) details.push("Similar to cars you’ve viewed or covered");
  return { top, title: top ? "Top pick for you" : "We think you’ll like this", detail: details.join(" · ") };
}

function byPreference(a: Rated, b: Rated) {
  return b.score - a.score || b.history - a.history;
}

export function preferred(cars: GiveCar[], picks: Picks, learning = true) {
  const rated = cars.map(car => rate(car, picks, learning));
  // Cap the filtered feed once, before paging. A request for another price never earns a badge.
  const limit = Math.floor(cars.length * 15 / 100);
  const recommendations = new Map<string, Badge>();
  if (limit) {
    const strongest = rated.filter(qualifies).sort((a, b) => byPreference(a, b)
      || a.car.id.localeCompare(b.car.id)).slice(0, limit);
    for (const match of strongest) recommendations.set(match.car.id, badge(match));
  }
  const res = rated.sort((a, b) => redoPriority(b.car) - redoPriority(a.car) || byPreference(a, b))
    .map(item => item.car);
  const matches = rated.filter(item => item.score > 0 && !item.passes).length;
  return { res, recommendations, matches };
}
