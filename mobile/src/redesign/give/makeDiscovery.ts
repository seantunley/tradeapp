import { makeKey, type Picks } from "./picks";

const core = ["BMW", "Volkswagen", "Mercedes-Benz", "Audi", "Toyota", "Ford"];
const familiar = ["Suzuki", "Hyundai", "Kia", "Nissan", "Renault", "Isuzu"];
const themes = [
  { title: "Premium", names: ["BMW", "Mercedes-Benz", "Audi", "Lexus", "Volvo", "Land Rover", "Porsche", "Jaguar", "MINI", "Maserati", "Alfa Romeo", "Bentley"] },
  { title: "Bakkies & work", names: ["Toyota", "Ford", "Isuzu", "Nissan", "Mitsubishi", "Mahindra", "GWM", "Volkswagen", "JAC", "Foton", "LDV", "Tata"] },
  { title: "Rising brands", names: ["Chery", "GWM", "Haval", "Omoda", "Jaecoo", "BAIC", "Jetour", "BYD", "MG", "Changan", "GAC Motor", "Geely"] },
  { title: "Electric & hybrid", names: ["BYD", "Volvo", "BMW", "Toyota", "Lexus", "Mercedes-Benz", "Kia", "Hyundai", "GAC Motor", "Porsche", "MINI", "Audi"] },
  { title: "Performance", names: ["Porsche", "Ferrari", "Lamborghini", "Aston Martin", "McLaren", "Lotus", "BMW", "Audi", "Mercedes-Benz", "Alfa Romeo", "Maserati", "Nissan"] },
];

export function related(a: string, b: string) {
  const left = makeKey(a), right = makeKey(b);
  return themes.some(theme => theme.names.some(n => makeKey(n) === left) && theme.names.some(n => makeKey(n) === right));
}

// Collections suggest makes only. The catalogue controls availability and exact spelling.
export function collections(makes: string[], popular: string[]) {
  const byKey = new Map(makes.map(n => [makeKey(n), n]));
  const available = (names: string[]) => [...new Set(names.map(n => byKey.get(makeKey(n))))]
    .filter((name): name is string => !!name);
  const opening = available([...core, ...popular, ...familiar, ...makes]);
  const trending = available(popular);
  return [
    { title: "Start here", names: opening },
    { title: "Most traded", names: trending },
    ...themes.map(({ title, names }) => ({ title, names: available(names) })),
  ].filter(({ names }, index) => index === 0 || names.length > 0);
}

export function nextMake(groups: ReturnType<typeof collections>, visible: string[], picks: Picks) {
  const related = new Map<string, number>();
  for (const group of groups.slice(1)) {
    if (group.title === "Most traded") continue;
    const weight = group.names.reduce((sum, n) => sum + Math.max(0, picks[makeKey(n)] ?? 0), 0);
    for (const n of group.names) related.set(n, (related.get(n) ?? 0) + weight);
  }
  return groups[0].names.filter(n => !visible.includes(n) && !picks[makeKey(n)])
    .sort((a, b) => (related.get(b) ?? 0) - (related.get(a) ?? 0))[0];
}
