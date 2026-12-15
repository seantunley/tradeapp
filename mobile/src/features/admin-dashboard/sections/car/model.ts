/**
 * What the admin car page says, worked out from the car's record (#1126). Pure functions: no screens, no clock reads
 * (callers pass `now`), so every figure is labelled with its true source and can be tested alone.
 */
import { PANELS, panelConditions, type MarkedPanel } from "@/src/features/submit/options";
import { dayMonthYear, dayMonthTime } from "@/src/redesign/format";
import { FEED_DAYS, feedUntil, needsSubmissionCheck, submissionStatusOf } from "@/src/redesign/carStatus";
import { parseTime, sastParts } from "@/src/utils/sast";

/** The car's record as the admin detail returns it, plus fields the typed record does not list. */
export type Car = Record<string, any>;

/** The days a car stays on the server before it archives (backend core.config.ARCHIVE_AFTER_DAYS). */
export const ARCHIVE_AFTER_DAYS = 30;
const DAY = 86_400_000;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** "15 Dec 2026, 12:31" (SAST). */
export function fullTime(iso?: string | null): string {
  const d = parseTime(iso);
  if (!d) return "—";
  const { hours, minutes } = sastParts(d);
  return `${dayMonthYear(iso)}, ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}
/** "15 Dec, 17:12" (SAST). */
export const shortTime = (iso?: string | null) => dayMonthTime(iso).replace(" · ", ", ");

// ---- TransUnion --------------------------------------------------------------------------------------------------

export type TuCard = {
  /** found: TransUnion has a trade value. none: it has not. */
  state: "found" | "none";
  trade: number | null;
  retail: number | null;
  listPrice: number | null;
  mmCode: string | null;
  foundBy: "M&M code" | "VIN" | null;
  fetchedAt: string | null;
  /** TransUnion answered "no car for this VIN" (result code MSG039). */
  noCarForVin: boolean;
};

/** The M&M code a stored value holds, never the placeholder for a typed-in car. */
const code = (v: unknown) => {
  const t = text(typeof v === "number" ? String(v) : v);
  return t && t.toUpperCase() !== "FREETEXT" ? t : null;
};

/**
 * The TransUnion card: only TransUnion's own fields, never `market_values` (the market guide is another source, #1121).
 * `tu_values_attempt.mm_used` (from #1122; absent before it) says the answer came from the M&M code; otherwise the VIN.
 */
export function tuCard(s: Car): TuCard {
  const trade = num(s.tu_values_trade);
  const attempt = s.tu_values_attempt && typeof s.tu_values_attempt === "object" ? s.tu_values_attempt : null;
  const resultCode = text(attempt?.result_code) ?? text(s.tu_values_result_code);
  return {
    state: trade != null ? "found" : "none",
    trade,
    retail: num(s.tu_values_retail),
    listPrice: num(s.tu_values_list_price),
    mmCode: code(s.tu_values_mm_code) ?? code(s.mm_code),
    foundBy: trade == null ? null : attempt?.mm_used ? "M&M code" : "VIN",
    fetchedAt: text(s.tu_values_fetched_at),
    noCarForVin: trade == null && resultCode === "MSG039",
  };
}

/** The M&M code chosen at loading against TransUnion's: a badge only when they are the same, else what differs. */
export function mmBadge(s: Car): { kind: "matches" } | { kind: "differs"; tuCode: string } | null {
  const chosen = code(s.mm_code);
  const tu = code(s.tu_values_mm_code);
  if (!chosen || !tu) return null;
  return chosen === tu ? { kind: "matches" } : { kind: "differs", tuCode: tu };
}

// ---- Valuation, My Offer, market guide ---------------------------------------------------------------------------

export type ValuationInfo = {
  price: number | null;
  /** Where the figure comes from, in words. */
  source: string;
  setAt: string | null;
  /** The newest change in `price_history`, when there is one. */
  lastChange: { from: number | null; to: number; at: string | null } | null;
};

export function valuationInfo(s: Car): ValuationInfo {
  const price = num(s.price);
  const history = Array.isArray(s.price_history) ? s.price_history : [];
  const newest = [...history].sort((a, b) => String(b?.at ?? "").localeCompare(String(a?.at ?? "")))[0];
  const tu = tuCard(s);
  const source = price == null
    ? tu.state === "found" ? "No valuation set on the car; TransUnion's trade value is in the TransUnion card" : "No valuation set on the car"
    : s.price_source === "transunion"
      ? `TransUnion trade${tu.foundBy === "M&M code" ? ", found by M&M code" : ""}`
      : "An earlier TradeAPP offer";
  return {
    price,
    source,
    setAt: text(s.priced_at),
    lastChange: newest && num(newest.new_price) != null
      ? { from: num(newest.previous_price), to: newest.new_price, at: text(newest.at) } : null,
  };
}

export type OfferInfo = { current: number | null; at: string | null; by: string | null; earlier: { price: number; at: string | null } | null };

export function offerInfo(s: Car): OfferInfo {
  const deal = s.deal && typeof s.deal === "object" ? s.deal : {};
  const current = num(deal.dealer_offer_zar) ?? num(s.dealer_offer_zar);
  const history: { price_zar: number; at?: string; by_name?: string }[] = Array.isArray(deal.dealer_offer_history)
    ? deal.dealer_offer_history.filter((h: any) => num(h?.price_zar) != null) : [];
  const sorted = [...history].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
  const earlier = sorted.slice(1).find((h) => h.price_zar !== current);
  return {
    current,
    at: text(deal.dealer_offer_at) ?? text(s.dealer_offer_at) ?? text(sorted[0]?.at),
    by: text(sorted[0]?.by_name),
    earlier: earlier ? { price: earlier.price_zar, at: text(earlier.at) } : null,
  };
}

export function marketGuide(s: Car) {
  const m = s.market_values && typeof s.market_values === "object" ? s.market_values : null;
  return { trade: num(m?.trade_price_zar), retail: num(m?.retail_price_zar), at: text(m?.fetched_at) };
}

// ---- Feed, outcome, badges ---------------------------------------------------------------------------------------

export const OUTCOME_LABEL = { progress: "In progress", done: "Deal done", nodeal: "No deal" } as const;

export type HeaderState = { outcome: string; check: boolean; unseen: boolean };
export const headerState = (s: Car): HeaderState => ({
  outcome: OUTCOME_LABEL[submissionStatusOf(s)],
  check: needsSubmissionCheck(s),
  unseen: s.unseen === true,
});

/** The car's days in the live feed, and when they end. */
export function feedFacts(s: Car, now: number) {
  const until = feedUntil(s);
  const chosen = typeof s.feed_days === "number" ? s.feed_days : FEED_DAYS;
  return {
    until: until == null ? null : new Date(until).toISOString(),
    chosen,
    left: until == null ? null : Math.max(0, Math.ceil((until - now) / DAY)),
  };
}

/** When the car archives: the server's date when it sends one, else loaded + ARCHIVE_AFTER_DAYS. */
export function archivesOn(s: Car): string | null {
  const sent = text(s.valuation_valid_until);
  if (sent && parseTime(sent)) return sent;
  const made = parseTime(s.created_at ?? s.submitted_at);
  return made ? new Date(made.getTime() + ARCHIVE_AFTER_DAYS * DAY).toISOString() : null;
}

// ---- Covers and the outcome --------------------------------------------------------------------------------------

export type CoverRow = {
  id: string;
  price_zar: number;
  status?: string | null;
  created_at?: string;
  agent_name?: string | null;
  agent_phone?: string | null;
  agent_dealership_name?: string | null;
  last_price_change?: { previous?: number | null } | null;
  history?: { price_zar?: number | null }[];
  [k: string]: any;
};

/** A cover's state in words. A cover with no status reads as open (older covers). */
export function coverStatus(c: { status?: string | null }): { label: string; tone: "info" | "ok" | "neutral" | "danger" | "warn" } {
  switch (c.status ?? "active") {
    case "accepted": return { label: "Accepted", tone: "ok" };
    case "closed": return { label: "Closed", tone: "neutral" };
    case "declined": return { label: "Declined by owner", tone: "danger" };
    case "cancelled": return { label: "Cancelled: car changed", tone: "warn" };
    case "expired": return { label: "Expired (earlier rule)", tone: "neutral" };
    default: return { label: "Open", tone: "info" };
  }
}

/** The amount before a re-price, when the cover was re-priced. */
export function coverEarlier(c: CoverRow): number | null {
  const was = num(c.last_price_change?.previous) ?? num(c.history?.[c.history.length - 1]?.price_zar);
  return was != null && was !== c.price_zar ? was : null;
}

export const isOpenCover = (c: { status?: string | null }) => (c.status ?? "active") === "active";

export function coverFacts(covers: CoverRow[]) {
  const open = covers.filter(isOpenCover);
  const declined = covers.filter((c) => c.status === "declined").length;
  const highest = [...open].sort((a, b) => b.price_zar - a.price_zar)[0] ?? null;
  const parts = [`${open.length} open`, ...(declined ? [`${declined} declined`] : [])];
  const closed = covers.length - open.length - declined;
  if (closed > 0) parts.push(`${closed} closed`);
  return { total: covers.length, open: open.length, note: covers.length ? parts.join(", ") : "none yet", highest };
}

export const coverDealership = (c: Partial<CoverRow>) => c.agent_dealership_name || c.agent_name || "A covering dealer";

export type Outcome = { state: "progress" | "done" | "nodeal"; label: string; buyer: string | null; price: number | null; reason: string | null };

/** The recorded outcome (#211): who bought and for how much, or why there was no deal. */
export function outcomeOf(deal: Car | null | undefined, covers: CoverRow[]): Outcome {
  const state = submissionStatusOf({ deal });
  if (state === "done") {
    const b = deal?.buyer ?? {};
    const buyer = b.kind === "cover" ? coverDealership(covers.find((c) => c.id === b.cover_id) ?? {})
      : b.kind === "outside" ? "Sold elsewhere" : b.kind === "stock" ? "Into stock" : null;
    return { state, label: OUTCOME_LABEL.done, buyer, price: num(deal?.sale_price_zar), reason: null };
  }
  if (state === "nodeal") {
    return { state, label: OUTCOME_LABEL.nodeal, buyer: null, price: null, reason: text(deal?.no_deal_reason) ?? "No reason recorded" };
  }
  return { state, label: OUTCOME_LABEL.progress, buyer: null, price: null, reason: null };
}

export const IN_PROGRESS_TEXT =
  "Not recorded yet. When the dealer records it, this shows the buyer (a covering dealer, sold elsewhere, or stock) and the agreed price, or the reason there was no deal.";

// ---- Vehicle -----------------------------------------------------------------------------------------------------

const PANEL_NAME = new Map(PANELS);
export const panelLabel = (key?: string | null) => (key ? PANEL_NAME.get(key) ?? key.replace(/_/g, " ") : "");

export function conditionRatings(s: Car): { label: string; value: number | null }[] {
  const four = typeof s.mechanical_condition === "number";
  const pick = (v: unknown) => (typeof v === "number" && v > 0 ? v : null);
  return four
    ? [["Cosmetic", s.cosmetic_condition], ["Interior", s.interior_condition], ["Mechanical", s.mechanical_condition], ["History", s.history_condition]]
        .map(([label, v]) => ({ label: label as string, value: pick(v) }))
    : [["Exterior", s.exterior_condition], ["Interior", s.interior_condition], ["Tyres", s.tyre_condition]]
        .map(([label, v]) => ({ label: label as string, value: pick(v) }));
}

const isBodyPart = (panel: string) => !/_(tyre|rim)$/.test(panel) && !panel.startsWith("detail_")
  && !["suspension", "gearbox", "drivetrain", "engine", "electrical", "brakes"].includes(panel);

/** Marked panels (not wheels, mechanical parts or detailing): the panel, what is wrong, the paint reading. */
export function panelRows(s: Car): { key: string; panel: string; state: string; microns: number | null }[] {
  const marks: MarkedPanel[] = Array.isArray(s.marked_panels) ? s.marked_panels : [];
  return marks.filter((m) => isBodyPart(m.panel)).map((m) => ({
    key: m.panel,
    panel: panelLabel(m.panel),
    state: panelConditions(m).map((c) => (c === "Other" && m.other ? `Other: ${m.other}` : c)).join(", ") || "Marked",
    microns: num(m.microns),
  }));
}

export function tyreRows(s: Car): { key: string; wheel: string; tread: number | null; state: string }[] {
  const marks: MarkedPanel[] = Array.isArray(s.marked_panels) ? s.marked_panels : [];
  return marks.filter((m) => m.panel.endsWith("_tyre")).map((m) => ({
    key: m.panel,
    wheel: panelLabel(m.panel).replace(/ tyre$/i, ""),
    tread: num(m.tread_mm),
    state: panelConditions(m).join(", "),
  }));
}

export type ReconLine = { key: string; line: string; area: string; photos: number; amount: number };
export function reconLines(s: Car): { lines: ReconLine[]; total: number } {
  const items: Car[] = Array.isArray(s.reconditioning_items) ? s.reconditioning_items : [];
  const lines = items.map((r, i) => {
    const photos = Array.isArray(r?.photos) && r.photos.length ? r.photos.filter(Boolean).length : r?.photo ? 1 : 0;
    const label = text(r?.category) ?? text(r?.label) ?? "Reconditioning";
    const extra = text(r?.label) && text(r?.label) !== label ? ` · ${r.label}` : "";
    return {
      key: `${i}`,
      line: label + extra,
      area: r?.body_panel ? panelLabel(r.body_panel) : text(r?.area) ?? "",
      photos,
      amount: num(r?.amount_zar) ?? 0,
    };
  });
  const total = num(s.reconditioning_total_zar) ?? lines.reduce((sum, l) => sum + l.amount, 0);
  return { lines, total };
}

export const planWord = (v: unknown) => (v === "active" ? "Active" : v === "expired" ? "Expired" : "Not recorded");

/** Factory warranty from its status, or from the older yes/no answer. */
export const warrantyStatus = (s: Car) =>
  s.factory_warranty_status ?? (s.factory_warranty === true ? "active" : s.factory_warranty === false ? "expired" : null);

// ---- Reports -----------------------------------------------------------------------------------------------------

export type ReportRow = { key: string; label: string; delivered: boolean; stateLabel: string; detail: string; at: string | null };

const HANDLED_ORDERS = new Set(["kredo_cartrust", "kredo_vin_history", "outvin_spec", "bmw_options", "landrover_osh"]);

/** What an ownership report's state means (#468). */
export function ownershipState(report: { status?: string } | null | undefined): { label: string; tone: "ok" | "info" | "danger" | "neutral"; ready: boolean } {
  switch (report?.status) {
    case "completed": return { label: "Completed", tone: "ok", ready: true };
    case "pending": case "ordering": return { label: "Ordered, waiting for the report", tone: "info", ready: false };
    case "failed": return { label: "Failed", tone: "danger", ready: false };
    default: return { label: "Not ordered", tone: "neutral", ready: false };
  }
}

/** The owners on record, when the server sends the history opened (an object); a sealed one gives no names here. */
export function ownershipSummary(report: Car | null | undefined) {
  const sum = report?.ownership_summary;
  const open = sum && typeof sum === "object" ? sum : null;
  const timeline: { name: string | null; kind: string | null; role: string | null; date_iso: string | null }[] =
    Array.isArray(open?.timeline) ? open.timeline : [];
  return {
    status: text(report?.ownership_status),
    count: num(open?.count),
    atLeast: open?.complete === false,
    lastChange: text(open?.last_change),
    sealed: typeof sum === "string",
    timeline,
  };
}

export function claimsOf(s: Car): { fetchedAt: string | null; claims: number | null } {
  const h = s.kredo_vin_history;
  if (h?.status !== "ok") return { fetchedAt: null, claims: null };
  const list = h.data?.["claim-history"];
  return { fetchedAt: text(h.fetched_at), claims: Array.isArray(list) ? list.length : 0 };
}

export function optionsOf(s: Car): { source: string; list: string[]; total: number; at: string | null } | null {
  const o = s.outvin_spec;
  if (o && o.status !== "error" && Array.isArray(o.options)) {
    return { source: "OutVIN", list: o.options.map((x: any) => x?.description || x?.code).filter(Boolean), total: num(o.options_total) ?? o.options.length, at: text(o.report_date) ?? text(o.captured_at) };
  }
  const b = s.bimmer_spec;
  if (b?.status === "ok" && Array.isArray(b.options)) {
    return { source: "Bimmervin", list: b.options.map((x: any) => x?.description || x?.code).filter(Boolean), total: b.options.length, at: text(b.captured_at) };
  }
  return null;
}

export function serviceOf(s: Car) {
  const o = s.landrover_osh;
  if (!o || o.status === "error") return null;
  const services: Car[] = Array.isArray(o.services) ? o.services : [];
  const last = o.last_service ?? services[0] ?? null;
  return { count: services.length, lastDate: text(last?.date ?? last?.job_date), lastKm: text(last?.distance ?? last?.odometer), alerts: num(o.alert_count) ?? (Array.isArray(o.alerts) ? o.alerts.length : 0), at: text(o.captured_at) };
}

/** The Summary's table of the reports on the car and their state. */
export function reportRows(s: Car): ReportRow[] {
  const rows: ReportRow[] = [];
  const own = s.reports?.kredo_cartrust;
  if (own) {
    const st = ownershipState(own);
    const sum = ownershipSummary(own);
    const detail = st.ready
      ? sum.count != null ? `${sum.atLeast ? "At least " : ""}${sum.count} owner${sum.count === 1 ? "" : "s"} on record`
        : sum.status === "no_record" ? "No ownership record returned" : sum.status === "not_included" ? "Ownership history not included" : ""
      : "";
    rows.push({ key: "ownership", label: "Ownership report", delivered: st.ready, stateLabel: st.ready ? "Delivered" : st.label, detail, at: text(own.completed_at) ?? text(own.ordered_at) });
  }
  const claims = claimsOf(s);
  if (claims.claims != null) {
    rows.push({ key: "claims", label: "Accident and claim history", delivered: true, stateLabel: "Delivered", detail: claims.claims ? `${claims.claims} claim${claims.claims === 1 ? "" : "s"} on file` : "No claims", at: claims.fetchedAt });
  }
  const opts = optionsOf(s);
  if (opts) rows.push({ key: "options", label: "Factory options", delivered: true, stateLabel: "Delivered", detail: `${opts.total} option${opts.total === 1 ? "" : "s"}`, at: opts.at });
  const svc = serviceOf(s);
  if (svc) {
    rows.push({ key: "service", label: "Land Rover / Jaguar service history", delivered: true, stateLabel: "Delivered",
      detail: `${svc.count} service${svc.count === 1 ? "" : "s"}${svc.lastDate ? `, last ${svc.lastDate}${svc.lastKm ? ` at ${svc.lastKm}` : ""}` : ""}`, at: svc.at });
  }
  for (const r of Array.isArray(s.report_orders) ? s.report_orders : []) {
    if (!r || HANDLED_ORDERS.has(r.type)) continue;
    const done = r.status === "delivered" || r.status === "completed";
    rows.push({ key: `order-${r.id ?? r.type}`, label: r.name || String(r.type).replace(/_/g, " "), delivered: done, stateLabel: done ? "Delivered" : r.status === "failed" ? "Failed" : "Ordered", detail: "", at: text(r.delivered_at) ?? text(r.completed_at) ?? text(r.ordered_at) });
  }
  return rows;
}

// ---- Records and history -----------------------------------------------------------------------------------------

export type CarRecords = {
  documents: { kind: string; edition?: string | null; audience?: string | null; for_name?: string | null; version?: number | null; versions?: number | null; created_at?: string | null; size_bytes?: number | null }[];
  charges: { item: string; at?: string | null; payer_name?: string | null }[];
  shares: { created_at?: string | null; expires_at?: string | null; status?: string | null }[];
  tu_lookups?: { at?: string | null; by?: string | null; mm_used?: string | null; result?: string | null; trade_zar?: number | null; retail_zar?: number | null; who?: string | null }[];
};

/** What the server sends for a car's records; anything missing is an empty list, and `tu_lookups` stays absent. */
export function readRecords(raw: any): CarRecords {
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return { documents: list(raw?.documents), charges: list(raw?.charges), shares: list(raw?.shares), ...(Array.isArray(raw?.tu_lookups) ? { tu_lookups: raw.tu_lookups } : {}) };
}

/** A copy's name and the PDF route an admin opens for it; covering dealers' copies have none. */
export function documentOpen(d: CarRecords["documents"][number], id: string): { title: string; path: string | null } {
  const base = `/api/submissions/${encodeURIComponent(id)}`;
  const aud = d.audience ?? "owner";
  if (d.kind === "valuation" && aud === "owner") {
    switch (d.edition) {
      case "customer-offer": return { title: "Trust Report + Offer", path: `${base}/valuation-with-offer.pdf` };
      case "dealer-file": return { title: "Dealer File", path: `${base}/valuation-dealer-file.pdf` };
      default: return { title: "Trust Report", path: `${base}/valuation.pdf` };
    }
  }
  if (d.kind === "valuation") return { title: "Cover copy", path: null };
  return { title: String(d.kind).replace(/[:_]/g, " "), path: null };
}

export type AuditEntry = { seq?: number; at?: string; event?: string; summary?: string; actor_name?: string | null; actor_role?: string | null; details?: Car | null; changed_fields?: string[] | null };

/** What a changed field of the car is, in words (the audit trail records every write with the fields it changed). */
const FIELD_WORDS: [RegExp, string][] = [
  [/^tu_values/, "TransUnion values"], [/^market_values/, "market guide figures"], [/^deal/, "outcome or My Offer"],
  [/^price/, "valuation"], [/^(thumbnail|photos|front_photo|panel_photo|license_disk_photo)/, "photos"],
  [/^billing_/, "billing"], [/^(reports|report_orders|kredo_|outvin_|bimmer_|landrover_)/, "reports"],
  [/^(marked_panels|body_panels)/, "body panels"], [/^recondition/, "reconditioning"],
  [/(^condition|_condition$)/, "condition"], [/(^reference|_reference$)/, "reference"],
  [/^(feed_days|cover_relisted_at)/, "days in the live feed"],
  [/^(market_analysis|vehicle_insights|tyre_estimate)/, "market analysis"], [/^status$/, "status"],
];

export function changedWords(fields?: string[] | null): string[] {
  const words = (fields ?? []).map((f) => FIELD_WORDS.find(([re]) => re.test(f))?.[1] ?? f.replace(/_/g, " "));
  return [...new Set(words)];
}

/** A TransUnion lookup's result in words (the records route sends found, no_match or error). */
export const lookupResult = (r?: string | null) =>
  r === "found" ? "Found" : r === "no_match" ? "No car found" : r === "error" ? "Failed" : "No answer";

/** A history line's dot colour from its event name. */
export function eventTone(event?: string): "ok" | "info" | "warn" | "neutral" {
  const e = event ?? "";
  if (/declin|delet|fail|error|cancel|retract/.test(e)) return "warn";
  if (/placed|created|submitted|delivered|accepted|valued|found/.test(e)) return "ok";
  if (/cover|offer|price|report|document|updated|edit/.test(e)) return "info";
  return "neutral";
}

/** The sentence for a history line: the server's own plain summary, with who did it when it does not say. */
export function eventText(e: AuditEntry): string {
  const kind = (e.event ?? "").split(".").pop();
  const words = changedWords(e.changed_fields);
  const plain = kind === "insert" ? "Car loaded" : kind === "delete" ? "Car deleted"
    : kind === "update" ? (words.length ? `Changed: ${words.join(", ")}` : "Record updated") : null;
  const base = text(e.summary) ?? plain ?? text(e.event)?.replace(/[._]/g, " ") ?? "Changed";
  const who = text(e.actor_name);
  return who && !base.includes(who) ? `${base} · ${who}` : base;
}

// ---- Earlier valuations of the same VIN --------------------------------------------------------------------------

/** The rows of the compare card: the current car against one earlier valuation, and whether they differ. */
export function compareRows(cur: Car, other: Car): { label: string; a: string; b: string; differs: boolean }[] {
  const dealer = (c: Car) => c.company_name || c.dealer_name || c.submitted_by_name || "—";
  const overall = (c: Car) => text(c.overall_condition) ?? (c.mechanical_condition != null ? `${c.mechanical_condition}/10 mechanical` : "—");
  const accident = (c: Car) => (c.accident_damage == null ? "—" : c.accident_damage ? (Array.isArray(c.accident_damage_types) && c.accident_damage_types.length ? c.accident_damage_types.join(", ") : "Yes") : "None");
  const money = (v: unknown) => (num(v) != null ? `R ${Math.round(v as number).toLocaleString("en-ZA")}` : "—");
  const outcome = (c: Car) => (c.deal ? OUTCOME_LABEL[submissionStatusOf(c)] : OUTCOME_LABEL.progress);
  const rows: [string, string, string][] = [
    ["Loaded", dayMonthYear(cur.created_at ?? cur.submitted_at), dayMonthYear(other.created_at ?? other.submitted_at)],
    ["Dealer", dealer(cur), dealer(other)],
    ["Mileage", num(cur.mileage) != null ? `${cur.mileage.toLocaleString("en-ZA")} km` : "—", num(other.mileage) != null ? `${other.mileage.toLocaleString("en-ZA")} km` : "—"],
    ["Colour", text(cur.colour) ?? "—", text(other.colour) ?? "—"],
    ["Overall condition", overall(cur), overall(other)],
    ["Accident damage", accident(cur), accident(other)],
    ["TransUnion trade", money(cur.tu_values_trade), money(other.tu_values_trade ?? (other.price_source === "transunion" ? other.price : null))],
    ["Highest cover", money(cur.highest_cover_zar), money(other.highest_cover_zar)],
    ["Outcome", outcome(cur), outcome(other)],
  ];
  // The load date always differs between two loadings: not a difference worth flagging.
  return rows.map(([label, a, b]) => ({ label, a, b, differs: label !== "Loaded" && a !== b }));
}
