/**
 * SAMPLE DATA, NOT REAL FIGURES. The desktop Home rail's Market and Industry news panels (#477) are laid out with the
 * prototype's sample figures and headlines until real data sources are chosen (owner's decision, 7 December 2026).
 * The panels say "Sample figures" and "Sample headlines", so nothing here passes as real. Replace both lists with a real
 * source, or remove the panels, before the redesign flag is switched on for dealers.
 */

/** Label, value, change, direction ("up", "down" or none). */
export const SAMPLE_MARKET: [string, string, string, "up" | "down" | null][] = [
  ["Petrol 95, inland", "R 23.41 / litre", "+37c from Wed", "up"],
  ["Diesel 50ppm, inland", "R 21.06 / litre", "−12c from Wed", "down"],
  ["Prime lending rate", "10.50%", "Unchanged in Nov", null],
  ["Used-vehicle price index", "+4.1%", "Year on year, Q3", "up"],
];

/** Headline and how many days ago. */
export const SAMPLE_NEWS: [string, number][] = [
  ["New-vehicle sales up 9% in November, bakkies lead", 1],
  ["Fuel prices move on Wednesday: petrol up, diesel down", 2],
  ["Reserve Bank holds the repo rate at 7%", 13],
  ["Used-car prices rise 4.1% year on year", 16],
  ["Double cabs keep their value best after three years", 21],
];
