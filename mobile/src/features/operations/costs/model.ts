export const names = {
  vercel: "Vercel",
  railway: "Railway",
  neon: "Neon",
  cloudflare: "Cloudflare",
  aws: "AWS",
  postmark: "Postmark",
};
export type Key = keyof typeof names;
export type Preferences = {
  fx: number;
  budget: number | null;
  pro_fee: number;
  pro_credit: number;
  neon_rate: number;
  trial_usd: number | null;
  overrides: Partial<Record<Key, number>>;
  plans: Partial<Record<Key, string>>;
  extras: { name: string; usd: number }[];
  production_model: string;
  volume: number;
  subscription: number | null;
};
export type Day = { date: string; build: number; minutes: number; project: number; team: number; fee: number };
type Evidence = {
  start?: string;
  end?: string;
  days?: Day[];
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
  state: "ok" | "access" | "pending" | "failed" | "missing" | "stale";
  plan: string | null;
  at: string | null;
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
  rates: number[] | null;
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
export const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).replaceAll(",", " ");
export const usd = (n: number | null | undefined) => (n == null ? "—" : "$" + fmt(n, n > 0 && n < 0.01 ? 6 : 2));
export const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((a, x) => a + f(x), 0);
export const tasks: Record<string, string> = {
  licence_disc: "Licence disc",
  market_analysis: "Market analysis",
  tyre_estimate: "Tyre estimate",
  vehicle_insights: "Vehicle insights",
  ad_blurb: "Advert copy",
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
  missing: "Connection not configured",
  stale: "Reading older than 36 hours",
  ok: "",
};
export const subtotal = (b: CostBook, prod: boolean, trial: boolean) => {
  const tokens = prod ? b.ai.production : b.ai.monthly;
  const fee = prod ? 0 : (b.preferences.subscription ?? 0);
  const missingAI =
    tokens == null ||
    b.ai.missing > 0 ||
    b.ai.groups.some((g) => (prod ? g.production : g.actual) == null) ||
    (!prod && b.preferences.subscription == null && b.ai.groups.some((g) => g.provider === "chatgpt"));
  return {
    total: b.total + (tokens ?? 0) + fee + (trial ? (b.trial ?? 0) : 0),
    tokens,
    fee,
    missingAI,
    missing: b.missing + Number(missingAI) + Number(trial && b.trial == null),
  };
};
export function dailyForecast(b: CostBook, fraction: number) {
  const days = b.rows.find((r) => r.key === "vercel")?.data.days ?? [];
  if (!days.length) return null;
  const scale = b.days / days.length;
  const delta = sum(days, (d) => d.build) * (1 - fraction) * scale;
  const project = sum(days, (d) => d.project) * scale - delta;
  const team = sum(days, (d) => d.team) * scale - delta;
  return team > 0
    ? ((b.preferences.pro_fee + Math.max(0, team - b.preferences.pro_credit)) * Math.max(0, project)) / team
    : 0;
}
export function evidence(r: Row) {
  const d = r.data;
  if (r.state !== "ok" && r.state !== "stale") return issues[r.state];
  switch (r.key) {
    case "vercel":
      return (
        fmt(
          sum(d.days ?? [], (x) => x.minutes),
          0,
        ) + " build CPU min"
      );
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
      g.actual,
      g.production,
    ]),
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
