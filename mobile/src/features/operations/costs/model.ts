import { capeDev } from "../cape";

export const names = {
  railway: capeDev ? "Railway · recovery" : "Railway",
  neon: capeDev ? "Neon · recovery" : "Neon",
  cloudflare: "Cloudflare",
  aws: capeDev ? "AWS · primary" : "AWS",
  postmark: "Postmark",
};
export type Key = keyof typeof names;
/** Suppliers that charge for each call. The page is private to the owner, so it names them. */
export const supplierNames = {
  tu_value: "TransUnion values",
  ownership_report: "CarTrust ownership reports",
  accident_report: "Accident and claims history",
  service_report: "Service history",
  vin_report: "OutVIN factory options",
  bmw_options: "BMW factory options",
  sms: "SMS messages",
  market_search: "Market searches",
};
export type Supplier = keyof typeof supplierNames;
export type SupplierRow = {
  key: Supplier;
  answered: number;
  failed: number;
  zar: number | null;
  spent: number | null;
  monthly: number | null;
};
export type Preferences = {
  fx: number;
  budget: number | null;
  neon_rate: number;
  trial_usd: number | null;
  overrides: Partial<Record<Key, number>>;
  plans: Partial<Record<Key, string>>;
  extras: { name: string; usd: number }[];
  production_model: string;
  volume: number;
  subscription: number | null;
  supplier_prices?: Partial<Record<Supplier, number>>;
};
type Evidence = {
  start?: string;
  end?: string;
  app?: number;
  trial?: number | null;
  workspace?: number;
  projects?: Record<string, number>[];
  requests?: number;
  peak?: number;
  errors?: number;
  r2?: { buckets: number; peak_gb: number; operations: number } | null;
  usage?: number;
  sent?: number;
};
export type Row = {
  key: Key;
  state: "ok" | "kept" | "access" | "pending" | "failed" | "missing" | "stale";
  plan: string | null;
  at: string | null;
  problem_at?: string | null;
  data: Evidence;
  manual: boolean;
  base: number | null;
  usd: number | null;
};
export type Group = {
  provider: string;
  model: string;
  purpose: string;
  input: number;
  output: number;
  cached: number;
  write5: number;
  write60: number;
  actual: number | null;
  production: number | null;
  missing: number;
  calls: number;
  web_search_calls?: number;
  rates: number[] | null;
  seconds?: number;
  active_seconds?: number;
  paused_seconds?: number;
  unclassified_seconds?: number;
};
type Past = {
  total: number;
  trial: number | null;
  fx: number;
  ai: number | null;
  production: number | null;
  subscription: number | null;
  partial: boolean;
  missing: number;
  at: string;
  suppliers?: number | null;
  supplier_gaps?: number;
  volume?: number;
};
export type CostBook = {
  commercial: boolean;
  long_text_rates: Record<string, number[]>;
  text_rates: Record<string, number[]>;
  month: string;
  days: number;
  revision: number;
  checked: string | null;
  preferences: Preferences;
  total: number;
  trial: number | null;
  rows: Row[];
  missing: number;
  history: Record<string, Past>;
  /** Missing from a server that doesn't count supplier calls yet. */
  suppliers?: { rows: SupplierRow[]; from: string | null; spent: number; monthly: number | null; unpriced: number };
  ai: {
    start?: string;
    last?: string;
    elapsed?: number;
    monthly: number | null;
    production: number | null;
    groups: Group[];
    missing: number;
  };
};
const numberFormats = new Map<number, Intl.NumberFormat>();
function fixed(n: number, digits: number) {
  let format = numberFormats.get(digits);
  if (!format) {
    format = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    numberFormats.set(digits, format);
  }
  return format.format(n);
}

export const fmt = (n: number, d = 2) =>
  fixed(n, d).replaceAll(",", " ");
/** A server time in South African time, such as "22 Dec 14:05". */
export function sast(value: string | number | null | undefined) {
  const at = value == null ? NaN : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(at)) return "an unknown time";
  const iso = new Date(at + 7200000).toISOString();
  const month = "JanFebMarAprMayJunJulAugSepOctNovDec".slice(Number(iso.slice(5, 7)) * 3 - 3, Number(iso.slice(5, 7)) * 3);
  return Number(iso.slice(8, 10)) + " " + month + " " + iso.slice(11, 16);
}
export const usd = (n: number | null | undefined) => (n == null ? "—" : "$" + fmt(n, n > 0 && n < 0.01 ? 6 : 2));
export const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((a, x) => a + f(x), 0);
export const tasks: Record<string, string> = {
  recon_research: "Recon research",
  recon_photo: "Recon photo advice",
  licence_disc: "Licence disc",
  market_analysis: "Market analysis",
  tyre_estimate: "Tyre estimate",
  vehicle_insights: "Vehicle insights",
  ad_blurb: "Advert copy",
  inspection_conditions: "Inspection conditions",
  inspection_photo: "Inspection photo advice",
  inspection_live: "Guided inspection voice",
};
export const providers: Record<string, string> = {
  chatgpt: "ChatGPT subscription",
  openai_api: "OpenAI API",
  anthropic_api: "Anthropic API",
  gemini: "Gemini API",
};
export const issues = {
  access: "Billing access denied",
  pending: "Awaiting first collection",
  failed: "Reading failed or incomplete",
  kept: "Last check failed",
  missing: "Connection not configured",
  stale: "Reading older than 36 hours",
  ok: "",
};
export const subtotal = (b: CostBook, prod: boolean, trial: boolean) => {
  const tokens = prod ? b.ai.production : b.ai.monthly;
  const fee = prod ? 0 : (b.preferences.subscription ?? 0);
  const suppliers = (b.suppliers?.monthly ?? 0) * (prod ? b.preferences.volume : 1);
  const missingSuppliers = !!b.suppliers?.unpriced;
  const missingAI =
    tokens == null ||
    b.ai.missing > 0 ||
    b.ai.groups.some((g) => (prod ? g.production : g.actual) == null) ||
    (!prod && b.preferences.subscription == null && b.ai.groups.some((g) => g.provider === "chatgpt"));
  return {
    total: b.total + (tokens ?? 0) + fee + suppliers + (trial ? (b.trial ?? 0) : 0),
    // Nothing has a price yet. That is not the same as costing nothing.
    unpriced:
      b.rows.every((r) => r.usd == null) && !b.preferences.extras.length && !tokens && !fee && !suppliers && !(trial && b.trial),
    suppliers,
    missingSuppliers,
    tokens,
    fee,
    missingAI,
    missing: b.missing + Number(missingAI) + Number(missingSuppliers) + Number(trial && b.trial == null),
  };
};
export function evidence(r: Row) {
  const d = r.data;
  if (!["ok", "kept", "stale"].includes(r.state)) return issues[r.state];
  switch (r.key) {
    case "railway":
      return usd(d.app) + " API usage · " + usd(d.trial) + " trial";
    case "neon":
      return (
        fmt(sum(d.projects ?? [], (p) => p.compute_unit_seconds) / 3600) +
        " compute hours · " +
        (d.projects ?? []).length +
        " projects"
      );
    case "cloudflare":
      return fmt(d.requests ?? 0, 0) + " requests · " + (d.r2 ? fmt(d.r2.peak_gb, 3) + " GB R2" : "R2 unverified");
    case "aws":
      return usd(d.usage) + " tagged usage";
    case "postmark":
      return fmt(d.sent ?? 0, 0) + " emails sent";
  }
}
export function csv(b: CostBook, prod: boolean, trial: boolean) {
  const view = subtotal(b, prod, trial);
  const rows: unknown[][] = [
    ["TradeApp", b.month, prod ? "API projection" : "Current mix", "ZAR per USD", b.preferences.fx],
    ["Service", "Plan", "Reading", "State", "Source", "Monthly USD", "Monthly ZAR"],
    ...b.rows.map((r) => [
      names[r.key],
      r.plan,
      evidence(r),
      r.state,
      r.manual ? "Manual" : "Provider",
      r.usd,
      r.usd == null ? null : r.usd * b.preferences.fx,
    ]),
    ...b.preferences.extras.map((x) => [x.name, "", "", "", "Manual", x.usd, x.usd * b.preferences.fx]),
    ...(!prod && b.preferences.subscription != null
      ? [["AI subscription", "", "", "", "Manual", view.fee, view.fee * b.preferences.fx]]
      : []),
    [
      "AI tokens",
      prod ? b.preferences.production_model : "Actual model",
      "",
      view.missingAI ? "Partial" : "Measured",
      "Estimate",
      view.tokens,
      view.tokens == null ? null : view.tokens * b.preferences.fx,
    ],
    ...(b.suppliers
      ? [
          [
            "Paid supplier calls",
            "",
            sum(b.suppliers.rows, (r) => r.answered) + " answered calls",
            view.missingSuppliers ? "Partial" : "Measured",
            "Estimate",
            view.suppliers,
            view.suppliers * b.preferences.fx,
          ],
        ]
      : []),
    ...(trial
      ? [
          [
            "Railway trial",
            "",
            "",
            "",
            "Incremental",
            b.trial,
            b.trial == null ? null : b.trial * b.preferences.fx,
          ],
        ]
      : []),
    ["Subtotal", "", "", view.missing + " incomplete", "", "" + view.total, view.total * b.preferences.fx],
    [],
    [
      "Provider",
      "Model",
      "Task",
      "Calls",
      "Missing",
      "Input",
      "Cached",
      "Write 5m",
      "Write 1h",
      "Output",
      "Voice seconds",
      "Active seconds",
      "Standby seconds",
      "Unclassified seconds",
      "MTD API USD",
      "Equivalent API USD at 1x",
    ],
    ...b.ai.groups.map((g) => [
      g.provider,
      g.model,
      g.purpose,
      g.calls,
      g.missing,
      g.input,
      g.cached,
      g.write5,
      g.write60,
      g.output,
      g.seconds ?? null,
      g.active_seconds ?? null,
      g.paused_seconds ?? null,
      g.unclassified_seconds ?? null,
      g.actual,
      g.production,
    ]),
    ...(b.suppliers
      ? [
          [],
          ["Supplier", "Answered calls", "No answer", "ZAR per call", "MTD USD", "Monthly USD"],
          ...b.suppliers.rows.map((r) => [supplierNames[r.key] ?? r.key, r.answered, r.failed, r.zar, r.spent, r.monthly]),
        ]
      : []),
    [],
    [
      "Month",
      "Base USD",
      "Trial USD",
      "API USD",
      "Subscription USD",
      "Production API USD",
      "Incomplete cloud rows",
      "Partial AI",
      "Rate",
      "Supplier USD",
      "Unpriced suppliers",
    ],
    ...Object.entries(b.history).map(([m, x]) => [
      m,
      x.total,
      x.trial,
      x.ai,
      x.subscription,
      x.production,
      x.missing,
      x.partial || x.ai == null,
      x.fx,
      x.suppliers ?? null,
      x.supplier_gaps ?? null,
    ]),
  ];
  return rows
    .map((row) =>
      row
        .map((v) => {
          const s = String(v ?? "");
          return '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}
