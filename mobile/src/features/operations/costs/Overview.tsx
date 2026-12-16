import React, { useState } from "react";
import { type CostBook, type Key, type Row, type Day, evidence, names, sum, fmt, usd, subtotal } from "./model";
export type Money = (v: number | null | undefined) => string;
export type Pane =
  | Key
  | "ai"
  | "settings"
  | "model"
  | "missing"
  | "history"
  | "bills"
  | "method"
  | "extras"
  | "trial";
export type Context = { b: CostBook; prod: boolean; trial: boolean; money: Money; open: (key: Pane) => void };
const marks = {
  vercel: (
    <>
      <path fill="white" d="M12 3 23 21H1Z" />
    </>
  ),
  neon: (
    <>
      <path
        d="M4 19V5q0-2 2-2h12q2 0 2 2v14q0 2-2 1l-7-7v5l-4 3q-3 1-3-2Z"
        stroke="#40ecac"
        strokeWidth="3"
        fill="none"
        strokeLinejoin="round"
      />
      <path stroke="#77d2ff" strokeWidth="3" d="m11 13 7 7" />
    </>
  ),
  railway: (
    <>
      <circle cx="12" cy="12" r="10.4" fill="#eee" />
      <path fill="#12161a" d="M1 11h12l2 2H1zM1 14h15l1 1H1zM1 16h17l5 5h-2l-4-3H1zM2 9h9l1 1H2z" />
    </>
  ),
  aws: (
    <>
      <text x="1" y="14" fontSize="12" fontFamily="Arial" fontWeight="bold" fill="white">
        aws
      </text>
      <path stroke="#ffad36" strokeWidth="1.6" fill="none" d="M2 16q9 7 19 0m-4 0 4-.5-.5 3" />
    </>
  ),
  cloudflare: (
    <>
      <path fill="#f68523" d="M1 18v-4l3-1a4 4 0 0 1 4-4 6 6 0 0 1 11 4l-3 5Z" />
      <path fill="#ffba63" d="M15 18q2-9 8-3v3Z" />
      <path stroke="#171c1f" d="M8 14h10l-3 5" fill="none" />
    </>
  ),
  postmark: (
    <>
      <rect x="2" y="5" width="20" height="15" rx="2" fill="#ffd15a" />
      <path d="m3 7 9 7 9-7" stroke="#463616" fill="none" strokeWidth="2" />
    </>
  ),
};
const colors = {
  vercel: "#48dfaf",
  railway: "#c5a3fc",
  neon: "#85b6ff",
  aws: "#ffcb78",
  cloudflare: "#ffa958",
  postmark: "#f6dd75",
};
function Chart({ b, money, open }: Context) {
  const vercel = b.rows.find((r) => r.key === "vercel");
  const days = vercel?.data.days ?? [];
  const [date, select] = useState("");
  const max = Math.max(...days.map((x) => x.build), 0);
  const peak = days.find((x) => x.build === max);
  const active = days.find((x) => x.date === date) ?? peak;
  const label = (d: Day) => d.date + " · " + fmt(d.minutes, 0) + " CPU min · " + money(d.build);
  return (
    <section className="box">
      <div className="between">
        <span className="key">Vercel build costs</span>
        {vercel?.base != null && (
          <button className="soft" onClick={() => open("model")}>
            Model savings
          </button>
        )}
      </div>
      {active ? (
        <>
          <div className="between">
            <span className="cash">{money(sum(days, (x) => x.build))}</span>
            <span className="meta">
              {days[0].date.slice(5)} – {days[days.length - 1].date.slice(5)} · Before credit
            </span>
          </div>
          <div className="chart">
            {days.map((d) => (
              <button
                key={d.date}
                aria-label={label(d)}
                onClick={() => select(d.date)}
                onFocus={() => select(d.date)}
                onMouseEnter={() => select(d.date)}
                className={"bar " + (d === active ? "selected" : d === peak ? "hot" : "")}
              >
                <i style={{ height: Math.max(1, (73 * d.build) / (max || 1)) + "%" }} />
                {d.date.slice(-2)}
              </button>
            ))}
          </div>
          <div className="hint">
            {active === peak ? "Peak · " : ""}
            {label(active)}
          </div>
        </>
      ) : (
        <>
          <div className="empty">
            No complete build reading. Check team billing access and the project selected for monitoring.
          </div>
          <button className="soft" onClick={() => open("vercel")}>
            Review Vercel
          </button>
        </>
      )}
    </section>
  );
}
function Provider({ r, money, open }: { r: Row; money: Money; open: Context["open"] }) {
  const d = r.data;
  return (
    <button className="row col" onClick={() => open(r.key)}>
      <span className="provider flex">
        <span className="brand">
          <svg viewBox="0 0 24 24" aria-hidden>
            {marks[r.key]}
          </svg>
        </span>
        {names[r.key]}
      </span>
      <span className="plan">{r.plan ?? "Unconfirmed"}</span>
      <span className="evidence">
        {evidence(r)}
        <small>
          {d.start ? d.start + " – " + d.end : r.at ? "Checked " + r.at.slice(0, 10) : "Daily collection"}
        </small>
      </span>
      <span className="tag">
        <span className={"status " + (r.manual ? "neutral" : r.usd == null ? "warn" : "ok")}>
          {r.manual
            ? "Manual"
            : r.state === "stale"
              ? "Stale"
              : r.usd != null
                ? "Estimate"
                : r.state === "ok"
                  ? "Check plan"
                  : "Check feed"}
        </span>
      </span>
      <span className="num">{money(r.usd)}</span>
      <span className="edit">Edit</span>
    </button>
  );
}
export default function Overview(ctx: Context) {
  const { b, money, prod, trial, open } = ctx;
  const { total, tokens, fee, missingAI, missing } = subtotal(b, prod, trial);
  const { budget, fx, extras } = b.preferences;
  const calls = sum(b.ai.groups, (g) => g.calls);
  const parts = [
    ...b.rows.map((r) => ({ label: names[r.key], amount: r.usd ?? 0, color: colors[r.key] })),
    { label: "AI", amount: (tokens ?? 0) + fee, color: "#f290cd" },
    { label: "Other", amount: sum(extras, (x) => x.usd) + (trial ? (b.trial ?? 0) : 0), color: "#a4b1be" },
  ].sort((a, b) => b.amount - a.amount);
  const primary = parts[0];
  const missingLabels = [
    ...b.rows.filter((r) => r.usd == null).map((r) => names[r.key]),
    ...(missingAI ? ["AI"] : []),
    ...(trial && b.trial == null ? ["trial"] : []),
  ];
  const gap = (budget ?? 0) - total * fx;
  return (
    <>
      <div className="cards">
        <section className="box hero">
          <div className="between">
            <span className="key">{prod ? "Monthly estimate with API pricing" : "Monthly estimate"}</span>
            <button className="soft" aria-label="How costs work" onClick={() => open("method")}>
              ⓘ
            </button>
          </div>
          <div>
            <div className="big">{money(total)}</div>
            <div className="muted">
              {money(total) === usd(total) ? "R" + fmt(total * fx) : usd(total)} · Before tax
            </div>
          </div>
          <div>
            <div className="track">
              {parts
                .filter((x) => x.amount > 0)
                .map((x) => (
                  <i
                    key={x.label}
                    title={x.label}
                    style={{ width: (x.amount / total) * 100 + "%", background: x.color }}
                  />
                ))}
            </div>
            <div className="between under">
              <span className="meta">
                {total
                  ? primary.label + " accounts for " + fmt((primary.amount / total) * 100, 1) + "%"
                  : "No priced spend"}
              </span>
              <span className="meta">{missing ? missing + " incomplete" : "All rows priced"}</span>
            </div>
          </div>
          <div className="between base budget">
            <button className="soft" onClick={() => open("settings")}>
              {budget == null ? "Set monthly budget" : "Edit budget"}
            </button>
            {budget == null ? (
              <span className="meta">1 USD = R{fmt(fx, 4)}</span>
            ) : (
              <span className={gap < 0 ? "gold" : "green"}>
                {money(Math.abs(gap) / fx)} {gap < 0 ? "over" : "left"}
              </span>
            )}
          </div>
        </section>
        <Chart {...ctx} />
        <section className="box alert">
          <div className="key">AI token costs</div>
          <h2>{tokens != null ? money(tokens) + " / month" : "Awaiting token usage"}</h2>
          <p>
            {prod
              ? "Text priced as " +
                b.preferences.production_model +
                " at " +
                b.preferences.volume +
                "× volume. Licence discs stay on Gemini."
              : b.commercial
                ? "Based on measured production API usage."
                : "Metered APIs and the allocated subscription fee are separate."}{" "}
            {calls ? fmt(calls, 0) + " calls since " + b.ai.start + "." : "No usage recorded this month."}{" "}
            {missingAI ? "Coverage is incomplete." : ""}
          </p>
          <div className="base">
            <button className="soft" onClick={() => open("ai")}>
              View models and tasks
            </button>
          </div>
        </section>
      </div>
      <section className="box grid">
        <div className="between gridhead">
          <h2>Provider breakdown</h2>
          <button onClick={() => open("extras")}>＋ Add service</button>
        </div>
        <div className="col titles">
          <span>Provider</span>
          <span>Plan</span>
          <span>Usage &amp; evidence</span>
          <span>Cost basis</span>
          <span className="num">Per month</span>
          <span />
        </div>
        <button className="row col" onClick={() => open("ai")}>
          <span className="provider flex">
            <span className="brand" style={{ color: "#f290cd" }}>
              AI
            </span>
            AI services
          </span>
          <span className="plan">{prod ? "API forecast" : "Current mix"}</span>
          <span className="evidence">
            {fmt(
              sum(b.ai.groups, (g) => g.input + g.cached + g.write5 + g.write60 + g.output),
              0,
            )}{" "}
            measured tokens
            <small>
              {prod
                ? b.preferences.production_model + " · " + b.preferences.volume + "× volume"
                : fmt(calls, 0) +
                  " calls" +
                  (b.preferences.subscription == null
                    ? ""
                    : " · " + usd(b.preferences.subscription) + " subscription")}
            </small>
          </span>
          <span className="tag">
            <span className={"status " + (missingAI ? "warn" : "ok")}>
              {missingAI ? "Partial" : "Estimate"}
            </span>
          </span>
          <span className="num">{tokens == null && !fee ? "—" : money((tokens ?? 0) + fee)}</span>
          <span className="edit">Edit</span>
        </button>
        {b.rows.map((r) => (
          <Provider r={r} key={r.key} money={money} open={open} />
        ))}
        {trial && (
          <button className="row col" onClick={() => open("trial")}>
            <span className="provider">Billing trial</span>
            <span className="plan">Railway</span>
            <span className="evidence">Incremental cost after the shared minimum</span>
            <span className="tag">
              {b.trial == null ? "Check feed" : b.preferences.trial_usd != null ? "Manual" : "Estimate"}
            </span>
            <span className="num">{money(b.trial)}</span>
            <span className="edit">Edit</span>
          </button>
        )}
        {extras.map((x, i) => (
          <button key={i} className="row col" onClick={() => open("extras")}>
            <span className="provider">{x.name}</span>
            <span className="plan">Additional</span>
            <span className="evidence">Monthly allocation</span>
            <span className="tag">Manual</span>
            <span className="num">{money(x.usd)}</span>
            <span className="edit">Edit</span>
          </button>
        ))}
        <div className="bottom between">
          {missing ? (
            <button className="soft gold" onClick={() => open("missing")}>
              Check missing costs · {missingLabels.join(", ")}
            </button>
          ) : (
            <span>Open a provider to check its calculation.</span>
          )}
          <button className="soft" onClick={() => open("bills")}>
            Shared bills
          </button>
        </div>
      </section>
      <div className="foot">
        <span>
          Daily collection · Unpriced amounts excluded ·{" "}
          {b.checked
            ? "Last pass " + b.checked.slice(0, 16).replace("T", " ") + " UTC"
            : "Waiting for the first pass"}
        </span>
        <div className="flex">
          <button className="soft" onClick={() => open("history")}>
            Monthly history
          </button>
          <button className="soft" onClick={() => open("method")}>
            How costs work
          </button>
        </div>
      </div>
    </>
  );
}
