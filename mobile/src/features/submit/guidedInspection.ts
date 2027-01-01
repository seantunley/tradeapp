/** #1350: local inspection guide and strict boundary for untrusted spoken observations.
 * Never infer missing observations, costs, or a mechanically sound vehicle. No provider or persistence here.
 */
import { PANELS, PHOTO_ORDER, statesFor, isDetail, OTHER_MAX, TREAD_MAX, otherParts, isOtherPart, DESCRIPTION_REMINDER, needsDescription, photoSlots, type OtherSection, type MarkedPanel, type PhotoKey } from "./options";

export const PHOTO_GUIDANCE: Record<(typeof PHOTO_ORDER)[number]["key"], string> = {
  front_quarter: "Stand diagonally in front of the vehicle. Include the complete front and side, with space around the edges.",
  front: "Stand directly in front. Include both headlights, bumper and bonnet.",
  driver_side: "Photograph the full driver's side, from bumper to bumper, with both wheels visible.",
  passenger_side: "Photograph the full passenger side, from bumper to bumper, with both wheels visible.",
  rear: "Stand directly behind the vehicle. Include both rear lights, bumper and boot or tailgate.",
  interior: "Show the dashboard, steering wheel and front seats clearly. Keep personal belongings and documents out of view.",
};
export function nextRequiredPhoto(photos: Partial<Record<(typeof PHOTO_ORDER)[number]["key"], string>>) {
  return PHOTO_ORDER.find(({ key }) => !photos[key]) ?? null;
}
export const INSPECTION_STAGES = [
  { title: "Bodywork", instruction: "Walk around the vehicle. Check panels, glass, lights and mirrors. Record only damage you actually observe." },
  { title: "Interior", instruction: "Check seats, trim, carpets, dashboard, steering wheel and controls." },
  { title: "Tyres & rims", instruction: "Check each tyre and rim separately. For tyres, record whether replacement is needed; do not request a tread measurement." },
  { title: "Mechanical", instruction: "Record observed symptoms in suspension, gearbox, drivetrain, engine, electrical and brakes. Do not certify untested systems." },
  { title: "Detailing", instruction: "Record any cleaning or detailing needed and known repair costs." },
] as const;

const ids = new Set(PANELS.map(([id]) => id));
const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const maxCost = 10_000_000;

/** All-or-nothing validation. Missing optional fields stay missing; existing marks are never overwritten. */
export function validateInspectionMarks(value: unknown): MarkedPanel[] {
  if (!Array.isArray(value) || value.length > PANELS.length) throw new Error("Invalid observations");
  const seen = new Set<string>();
  return value.map(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid observation");
    const p = raw as Record<string, unknown>;
    const panel = p.panel;
    if (typeof panel !== "string" || !ids.has(panel) || seen.has(panel)) throw new Error("Unknown or repeated vehicle part");
    seen.add(panel);
    if (typeof p.state !== "string" || !statesFor(panel).includes(p.state)) throw new Error("Unknown condition");
    const extra = own(p, "additional_states") ? p.additional_states : [];
    if (!Array.isArray(extra) || extra.some(v => typeof v !== "string" || !statesFor(panel).includes(v))
      || new Set([p.state, ...extra]).size !== extra.length + 1) throw new Error("Invalid additional conditions");
    if ([p.state, ...extra].includes("No issues found")) throw new Error("Conflicting observations");
    const mark: MarkedPanel = { panel, state: p.state, microns: null };
    if (extra.length) mark.additional_states = extra as string[];
    if ([p.state, ...extra].includes("Other")) {
      if (typeof p.other !== "string" || !p.other.trim() || p.other.length > OTHER_MAX || Array.from(p.other).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new Error("Describe other condition");
      mark.other = p.other.trim().replace(/</g, "‹").replace(/>/g, "›");
    }
    if (own(p, "note")) {
      if (!isDetail(panel) || typeof p.note !== "string" || !p.note.trim() || p.note.length > OTHER_MAX || Array.from(p.note).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new Error("Invalid detailing note");
      mark.note = p.note.trim().replace(/</g, "‹").replace(/>/g, "›");
    }
    if (own(p, "recon_zar")) {
      if (typeof p.recon_zar !== "number" || !Number.isSafeInteger(p.recon_zar) || p.recon_zar < 0 || p.recon_zar > maxCost) throw new Error("Invalid repair cost");
      mark.recon_zar = p.recon_zar;
    }
    if (own(p, "tread_mm")) {
      if (!panel.endsWith("_tyre") || typeof p.tread_mm !== "number" || !Number.isFinite(p.tread_mm) || p.tread_mm < 0 || p.tread_mm > TREAD_MAX || Math.round(p.tread_mm * 10) / 10 !== p.tread_mm) throw new Error("Invalid tread measurement");
      mark.tread_mm = p.tread_mm;
    }
    return mark;
  });
}

/** Preserve dealer-entered data, even when an observation refers to the same panel. */
export function appendNewInspectionMarks(existing: MarkedPanel[], proposed: unknown): MarkedPanel[] {
  const next = validateInspectionMarks(proposed);
  const occupied = new Set(existing.map(m => m.panel));
  return [...existing, ...next.filter(m => !occupied.has(m.panel))];
}

export type InspectionFragment = { speaker: "dealer" | "guide"; delta: string; startMs?: number; endMs?: number; session: number; newTurn?: boolean };
export const INSPECTION_TRANSCRIPT_MAX = 12000;
export function formatInspectionConversation(fragments: readonly InspectionFragment[]): string {
  const sorted = fragments.map((fragment, i) => ({ ...fragment, i })).sort((a,b) =>
    a.session - b.session || (a.startMs ?? a.i) - (b.startMs ?? b.i) || a.i - b.i);
  const turns: { speaker: InspectionFragment["speaker"]; text: string; session: number; end?: number }[] = [];
  for (const f of sorted) {
    const prev = turns.at(-1);
    if (!f.newTurn && prev && prev.session === f.session && prev.speaker === f.speaker &&
      (prev.end === undefined || f.startMs === undefined || f.startMs - prev.end < 1800)) {
      prev.text += f.delta; prev.end = f.endMs;
    } else turns.push({ speaker: f.speaker, text: f.delta, session: f.session, end: f.endMs });
  }
  return turns.map(t => (t.speaker === "dealer" ? "Dealer: " : "Guide: ") + t.text.trim()).join("\n");
}
export function validateInspectionResult(value: unknown): { marks: MarkedPanel[]; unresolved: string[]; skipped: number } {
  if (!value || typeof value !== "object") throw new Error("Invalid findings");
  const result = value as { marks?: unknown; unresolved?: unknown; unresolved_count?: unknown };
  const unresolved = result.unresolved ?? [];
  if (!Array.isArray(unresolved) || unresolved.length > 24 || unresolved.some(x => typeof x !== "string" || !x.trim() || x.length > 240)) throw new Error("Invalid clarifications");
  const skipped = result.unresolved_count ?? unresolved.length;
  if (typeof skipped !== "number" || !Number.isInteger(skipped) || skipped < unresolved.length || skipped > PANELS.length + 24)
    throw new Error("Invalid observation count");
  return { marks: validateInspectionMarks(result.marks), unresolved: unresolved as string[], skipped };
}

/** Add compatible observations to existing panels, without replacing manual values.
 * Conflicting findings stay visible for manual reconciliation. The original panel's photos/readings survive.
 */
export function mergeReviewedInspectionMarks(existing: MarkedPanel[], proposed: unknown, photos: Record<string, string> = {}): { marks: MarkedPanel[]; conflicts: string[]; changed: string[] } {
  const next = validateInspectionMarks(proposed);
  const marks = [...existing];
  const conflicts: string[] = [];
  const changed: string[] = [];
  for (const finding of next) {
    let proposal = finding;
    if (isOtherPart(finding.panel)) {
      // A new dictation starts numbering again. Match the item by its description,
      // never by a slot that might belong to an earlier note or a manual entry.
      const slots = otherParts(finding.panel.split("_")[0] as OtherSection);
      // A generated description number is local to this dictation. Never use
      // it to identify an older item or attach a price to an unrelated photo.
      const same = needsDescription(finding) ? undefined :
        marks.find(m => slots.includes(m.panel) && m.other && spokenKey(m.other) === spokenKey(finding.other!));
      const panel = same?.panel ?? slots.find(id => !marks.some(m => m.panel === id) && !photoSlots(id).some(key => photos[key]));
      if (!panel) { conflicts.push(finding.panel); continue; }
      let other = same?.other ?? finding.other!;
      if (DESCRIPTION_REMINDER.test(other)) {
        let number = 1;
        while (marks.some(m => m.other === other)) {
          other = finding.other!.replace(DESCRIPTION_REMINDER, "Check description " + (++number));
        }
      }
      proposal = { ...finding, panel, other };
    }
    const index = marks.findIndex(m => m.panel === proposal.panel);
    if (index === -1) { marks.push(proposal); changed.push(proposal.panel); continue; }
    const prior = marks[index];
    const states = [...new Set([prior.state, ...(prior.additional_states ?? []), proposal.state, ...(proposal.additional_states ?? [])].filter((s): s is string => !!s))];
    const fields = ["other", "note", "recon_zar", "tread_mm"] as const;
    // A reminder is not an item identity. Keep the old entry intact and
    // surface the new proposal for review, even if the two numbers match.
    if (needsDescription(prior) || (needsDescription(proposal) && (prior.state != null || prior.recon_zar != null)) ||
      (states.includes("No issues found") && states.length > 1) ||
      fields.some(field => prior[field] != null && proposal[field] != null && prior[field] !== proposal[field])) {
      conflicts.push(finding.panel);
      continue;
    }
    const state = prior.state ?? proposal.state;
    const additional = states.filter(s => s !== state);
    const combined: MarkedPanel = { ...proposal, ...prior, state, additional_states: additional };
    for (const field of fields) {
      if (prior[field] == null && proposal[field] != null) Object.assign(combined, { [field]: proposal[field] });
    }
    if (!additional.length) delete combined.additional_states;
    if (additional.length !== (prior.additional_states?.length ?? 0) || combined.state !== prior.state ||
        fields.some(field => prior[field] !== combined[field])) {
      marks[index] = combined; changed.push(proposal.panel);
    }
  }
  return { marks, conflicts, changed };
}

/** #1360: best-effort cues from complete spoken guide sentences, not authoritative findings.
 * No cue writes the form, opens a device picker or certifies a system. Finishing applies validated extraction results only.
 */
export type InspectionMode = "guided" | "notes";
export type InspectionSectionState = "pending" | "reviewed" | "skipped";
export const emptyInspectionCoverage = (): InspectionSectionState[] => Array.from({ length: 5 }, () => "pending");
/** A voice inspection that hasn't filled the form yet: kept with the form while the dealer is on another step (#1499).
 *  In memory only. Never part of a draft or a submission: the words themselves are not stored. */
export type InspectionNotes = { text: string; stage: number; coverage: InspectionSectionState[]; marks: MarkedPanel[] };
/** Written with every word heard, so it is a holder and not state: only a tap ever reads it. */
export function notesHolder() {
  let held: InspectionNotes | null = null;
  return { get: () => held, set: (notes: InspectionNotes | null) => { held = notes; } };
}
export type InspectionResumeContext = {
  stage: number;
  coverage: InspectionSectionState[];
  next_photo: PhotoKey | null;
  history: { role: "user" | "assistant"; text: string }[];
};
export function inspectionResumeContext(text: string, stage: number, coverage: InspectionSectionState[]): InspectionResumeContext {
  const history: InspectionResumeContext["history"] = [];
  for (const line of text.split("\n")) {
    const match = /^(Dealer|Guide):\s*(.*)$/.exec(line);
    const body = (match?.[2] ?? line).trim();
    if (!body) continue;
    if (match || !history.length) history.push({ role: match?.[1] === "Guide" ? "assistant" : "user", text: body });
    else history[history.length - 1].text += "\n" + body;
  }
  // Original in-memory transcript remains intact for the final extraction.
  return { stage, coverage: coverage.slice(0, 5), next_photo: null, history: history.slice(-80) };
}
const spokenKey = (text: string) => text.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ");
const partNames = new Map(PANELS.map(([id,label]) => [spokenKey(label), id]));
partNames.set("boot", "boot"); partNames.set("tailgate", "boot");
partNames.set("other detailing", "detail_other");
export function inspectionPartName(id: string): string { return PANELS.find(([key]) => key === id)?.[1] ?? "Unknown part"; }
export type InspectionCue =
  | { kind: "stage"; stage: number }
  | { kind: "coverage"; stage: number; outcome: "reviewed" | "skipped" }
  | { kind: "finding"; mark: MarkedPanel; correction: boolean }
  | { kind: "withdraw"; panel: string }
  | { kind: "finish" };

export type LocalCues = ReadonlyMap<string, InspectionCue>;
const cueKey = (s: string) => spokenKey(s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[:,]/g, " "));

/** The same phrases go to the voice session and its browser. No dealer text or
 * model output can register a command. Older servers only send English cues. */
export function localInspectionCues(table: unknown): LocalCues {
  const cues = new Map<string, InspectionCue>();
  if (!table || typeof table !== "object" || Array.isArray(table)) return cues;
  const phrase = (s: unknown): s is string => typeof s === "string" && s.length <= 60 && /^[\p{L} ]+$/u.test(s) && !!s.trim();
  for (const row of Object.values(table).slice(0, 10)) {
    if (!Array.isArray(row) || !phrase(row[0]) || !row[0].trim().includes(" ")) continue;
    if (row.length === 5 && row.slice(1, 4).every(phrase) && Array.isArray(row[4]) && row[4].length === 5 && row[4].every(phrase)) {
      row[4].forEach((name: string, stage: number) => {
        cues.set(cueKey(row[1] + " " + name), { kind: "stage", stage });
        cues.set(cueKey(row[2] + " " + name), { kind: "coverage", stage, outcome: "reviewed" });
        cues.set(cueKey(row[3] + " " + name), { kind: "coverage", stage, outcome: "skipped" });
      });
    } else if (row.length !== 1) continue;
    cues.set(cueKey(row[0]), { kind: "finish" });
  }
  return cues;
}

function stageFor(text: string): number {
  const name = spokenKey(text).replace(/\band\b/g, "&");
  return INSPECTION_STAGES.findIndex(item => spokenKey(item.title) === name);
}
function partFor(text: string): string | undefined { return partNames.get(spokenKey(text).replace(/^the /, "")); }
export function parseInspectionCue(sentence: string, local?: LocalCues): InspectionCue | null {
  const text = sentence.trim().replace(/[.!?]+$/, "").trim();
  if (/[.!]$/.test(sentence.trim()) && !sentence.includes("?")) {
    const translated = local?.get(cueKey(text));
    if (translated) return translated;
  }
  let m = /^(?:moving to|returning to|let['’]s move to|let['’]s return to|let['’]s look at|let['’]s go back to|let['’]s check|let['’]s take a look at)\s+(?:the )?(.+?)(?:\s+next)?$/i.exec(text);
  if (m) { const stage = stageFor(m[1]); return stage >= 0 ? { kind: "stage", stage } : null; }
  m = /^(reviewed|skipping|we['’]ve covered|we['’]ll leave|let['’]s skip)\s+(?:the )?(.+?)(?:\s+for now)?$/i.exec(text);
  if (m) { const stage = stageFor(m[2]); return stage >= 0 && stage < 5 ? { kind: "coverage", stage, outcome: /^(reviewed|we['’]ve covered)$/i.test(m[1]) ? "reviewed" : "skipped" } : null; }
  m = /^that['’]s\s+(?:the )?(.+?)\s+done$/i.exec(text);
  if (m) { const stage = stageFor(m[1]); return stage >= 0 && stage < 5 ? { kind: "coverage", stage, outcome: "reviewed" } : null; }
  m = /^withdrawn[:,]\s*(.+)$/i.exec(text) ?? /^i['’]ll remove (?:the )?(.+?) finding$/i.exec(text);
  if (m) { const panel = partFor(m[1]); return panel ? { kind: "withdraw", panel } : null; }
  if (/^inspection finished[.!]$/i.test(sentence.trim())) return { kind: "finish" };
  const canonical = /^(noted|correction)[:,]\s*([^,]+),\s*(.+)$/i.exec(text);
  const natural = /^(?:i['’]ve got|got)\s+(?:the )?(.+?)\s+down for\s+(.+)$/i.exec(text);
  const changed = /^i['’]ll change\s+(?:the )?(.+?)\s+to\s+(.+)$/i.exec(text);
  const finding = canonical ? { name: canonical[2], detail: canonical[3], correction: spokenKey(canonical[1]) === "correction" }
    : natural ? { name: natural[1], detail: natural[2], correction: false }
    : changed ? { name: changed[1], detail: changed[2], correction: true } : null;
  if (!finding) return null;
  const panel = partFor(finding.name);
  if (!panel) return null;
  let detail = finding.detail, cost: number | undefined;
  const amount = /,\s*(?:R\s*([\d][\d, ]*)|([\d][\d, ]*)\s*rand)$/i.exec(detail);
  if (amount) {
    cost = Number((amount[1] ?? amount[2]).replace(/[, ]/g, ""));
    if (!Number.isSafeInteger(cost) || cost < 0 || cost > maxCost) return null;
    detail = detail.slice(0, amount.index).trim();
  }
  const allowed = statesFor(panel);
  const conditions = detail.split(/\s*,\s*|\s+and\s+/i).map(raw => allowed.find(state => spokenKey(state) === spokenKey(raw)));
  if (conditions.some(state => !state || state === "Other" || state === "No issues found")) return null;
  const states = [...new Set(conditions as string[])];
  if (!states.length) return null;
  try {
    const mark = validateInspectionMarks([{ panel, state: states[0], additional_states: states.slice(1), ...(cost === undefined ? {} : { recon_zar: cost }) }])[0];
    return { kind: "finding", mark, correction: finding.correction };
  } catch { return null; } // silent-ok: Noncanonical confirmations are retained in the conversation for review.
}
export function readInspectionCues(previous: string, delta: string, local?: LocalCues): { tail: string; cues: InspectionCue[] } {
  const text = previous + delta;
  const sentences = text.matchAll(/[^.!?]*[.!?](?=\s|$)/g);
  let end = 0;
  const cues: InspectionCue[] = [];
  for (const match of sentences) {
    end = (match.index ?? 0) + match[0].length;
    const cue = parseInspectionCue(match[0], local);
    if (cue) cues.push(cue);
  }
  const tail = text.slice(end);
  return { tail: tail.length <= 500 ? tail : "", cues };
}
export function updateSpokenFindings(existing: MarkedPanel[], cue: Extract<InspectionCue, { kind: "finding" | "withdraw" }>): MarkedPanel[] {
  if (cue.kind === "withdraw") return existing.filter(mark => mark.panel !== cue.panel);
  const prior = existing.find(mark => mark.panel === cue.mark.panel);
  const states = [...new Set([...(cue.correction ? [] : [prior?.state, ...(prior?.additional_states ?? [])]), cue.mark.state, ...(cue.mark.additional_states ?? [])].filter((s): s is string => !!s))];
  const updated: MarkedPanel = { ...cue.mark, state: states[0], additional_states: states.slice(1), recon_zar: cue.mark.recon_zar ?? prior?.recon_zar };
  if (updated.recon_zar === undefined) delete updated.recon_zar;
  return [...existing.filter(mark => mark.panel !== cue.mark.panel), updated];
}
