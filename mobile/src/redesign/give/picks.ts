import type { GiveCar } from "./filters";

export const makes = ["BMW", "Toyota", "Volkswagen", "Ford", "Mercedes-Benz", "Hyundai", "Suzuki", "Nissan", "Audi", "Kia"];
export const bodies = ["Bakkie", "SUV", "Hatchback", "Sedan"];
export const bands = ["Under 50k", "50–100k", "100–150k", "150–200k", "200k+"];
export const pickKey = (name: string) => bands.includes(name) ? "km" + bands.indexOf(name) : name.toLowerCase();
export type Picks = Record<string, -1 | 1 | 2>;

export function changePick(picks: Picks, key: string, pass: boolean): Picks {
  const next = { ...picks };
  const old = picks[key];
  if (pass ? old === -1 : old === 2) delete next[key];
  else next[key] = pass ? -1 : old === 1 ? 2 : 1;
  return next;
}

// Mirror core.cover_picks for instant previews, including during a refresh after saving.
function attributes(car: GiveCar) {
  const make = car.make_name?.trim().toLowerCase();
  const km = car.mileage;
  const brand = make === "vw" ? "volkswagen" : make === "mercedes" || make === "mercedes benz" ? "mercedes-benz" : make;
  return [
    makes.find(m => m.toLowerCase() === brand),
    bodies.find(b => b.toLowerCase() === car.body_type?.trim().toLowerCase()),
    typeof km === "number" && km >= 0 ? bands[Math.min(4, Math.floor(km / 50000))] : undefined,
  ].filter((v): v is string => !!v);
}

export function points(car: GiveCar, picks: Picks) {
  const votes = attributes(car).map(name => picks[pickKey(name)]);
  let stars = 0, likes = 0, passes = 0;
  for (const vote of votes) {
    if (vote === 2) stars++;
    else if (vote === 1) likes++;
    else if (vote === -1) passes++;
  }
  return stars ? (passes ? 16 : 32) + 4 * stars + likes - passes : 4 * likes - passes;
}

export function reason(car: GiveCar, picks: Picks, learning: boolean) {
  const names = attributes(car);
  const vote = (n: string) => picks[pickKey(n)];
  const label = (n: string) => bands.includes(n) ? n + " km" : n;
  const positives = names.filter(n => vote(n) > 0).sort((a, b) => vote(b) - vote(a));
  const passed = names.filter(n => vote(n) === -1);
  const favourite = positives.some(n => vote(n) === 2);
  if (!positives.length && (passed.length || !learning || !(car.preference_bonus > 0))) return null;
  return {
    favourite,
    title: passed.length ? (favourite ? "Favourite match" : "Liked match") : "We think you’ll like this",
    detail: positives.length ? positives.map(label).join(" · ") + (passed.length ? " · Passed on " + passed.map(label).join(", ") : "")
      : "Similar to cars you’ve viewed or covered",
  };
}

export function preferred(cars: GiveCar[], picks: Picks, learning = true) {
  return cars.map(car => ({ car, score: points(car, picks) }))
    .sort((a, b) => b.score - a.score || (learning ? (b.car.preference_bonus ?? 0) - (a.car.preference_bonus ?? 0) : 0))
    .map(item => item.car);
}
