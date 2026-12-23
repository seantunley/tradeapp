/** What GET /api/operations/panels sends (#1468, backend core/noc_status.py). The server decides every colour. */
export type Tone = "red" | "amber" | "green" | "unknown" | "off";
export type PanelId = "operations" | "security" | "billing" | "costs" | "backups";
export type Problem = { key: string; tone: "red" | "amber"; title: string; detail: string | null };
export type Panel = {
  id: PanelId;
  name: string;
  tone: Tone;
  headline: string;
  note: string | null;
  problems: Problem[];
  figures: { label: string; value: string }[];
};
export type Reading = { panels: Panel[] };

/** Colour is never the only sign: every panel also has these words and its own icon shape. */
export const WORD: Record<Tone, string> = {
  red: "Needs attention",
  amber: "Worth a look",
  green: "All clear",
  unknown: "No reading",
  off: "Not checked",
};
const ORDER: Tone[] = ["red", "unknown", "amber", "green", "off"];

export const worstFirst = (panels: Panel[]) => [...panels].sort((a, b) => ORDER.indexOf(a.tone) - ORDER.indexOf(b.tone));

/** The one line at the top: the worst thing that is true. */
export function summary(panels: Panel[]): { tone: Tone; text: string } {
  const n = (tone: Tone) => panels.filter((p) => p.tone === tone).length;
  if (n("red")) return { tone: "red", text: n("red") === 1 ? "1 panel needs attention" : `${n("red")} panels need attention` };
  if (n("unknown")) return { tone: "unknown", text: n("unknown") === 1 ? "1 panel can't be read" : `${n("unknown")} panels can't be read` };
  if (n("amber")) return { tone: "amber", text: n("amber") === 1 ? "1 panel is worth a look" : `${n("amber")} panels are worth a look` };
  return n("green") ? { tone: "green", text: "All clear" } : { tone: "off", text: "Nothing is being checked" };
}

export const POLL_MS = 60_000;
/** Older than this, a colour is only the last known one. On demand (economy mode) it lasts longer, as on the panels. */
export const oldAfter = (manual: boolean) => (manual ? 300_000 : 120_000);

export const pathOf = (id: PanelId) => (id === "backups" ? "/backups" : `/operations?panel=${id}`);

/** Five panels: two large, then three. Four (Running costs is private to its owner): two and two. */
export function rows<T>(items: T[]): T[][] {
  const first = items.length > 3 ? 2 : items.length;
  return [items.slice(0, first), items.slice(first)].filter((row) => row.length);
}
