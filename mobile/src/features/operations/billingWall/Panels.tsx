import React, { useState } from "react";
import { Icon, type Glyph } from "../wall/Icon";
import {
  type Reading, type Select, type Tone, type AlertRow, bands, change, count, exact, exceptions,
  labels, monthLabel, pendingMarks, rand, share, topItems, units, usage,
} from "./model";

export type BoardProps = { d: Reading; open: Select };

function Segment({ names, second, toggle }: { names: string[]; second: boolean; toggle: (v: boolean) => void }) {
  return <div className="seg">{names.map((name, i) =>
    <button key={name} aria-pressed={second === !!i} onClick={() => toggle(!!i)}>{name}</button>)}</div>;
}
export function Panel({ title, icon, extra, meta, children, kind = "" }: {
  title: string; icon: Glyph; extra?: React.ReactNode; meta?: string; children: React.ReactNode; kind?: string;
}) {
  return <section className="panel">
    <div className="ph"><h2><Icon name={icon} />{title}</h2>{meta && <small>{meta}</small>}<div className="end">{extra}</div></div>
    <div className={"body " + kind}>{children}</div>
  </section>;
}
export function Empty({ title, note, off = false }: { title: string; note: string; off?: boolean }) {
  return <div className="clear"><span className={"halo " + (off ? "dim" : "mint")}>
    <Icon name={off ? "CirclePause" : "CircleCheck"} /></span><b>{title}</b><p>{note}</p></div>;
}
function Spark({ points, tone }: { points: number[]; tone: Tone }) {
  const min = Math.min(...points), scale = Math.max(...points) - min || 1;
  const line = points.map((v, i) => (i * 14 + 2) + "," + (26 - (v - min) / scale * 21)).join(" ");
  return <svg className={"spark " + tone} viewBox="0 0 79 32" aria-hidden="true">
    <path d={`M${line} L72 32 H2 Z`} fill="currentColor" opacity=".12" />
    <polyline points={line} fill="none" strokeWidth="2.3" stroke="currentColor" strokeLinejoin="round" />
    <circle cx="72" cy={26 - (points[5] - min) / scale * 21} r="3" fill="currentColor" />
  </svg>;
}

const metrics: [string, string, Glyph][] = [
  ["issued", "Invoiced", "FileText"], ["collection", "Collected", "CircleCheck"], ["outstanding", "Outstanding", "Timer"],
  ["plans", "Monthly recurring", "RefreshCw"], ["mix", "Reports billed", "BookOpen"], ["accounts", "Active payers", "UsersRound"],
];
export function Metrics({ d, open }: { d: Reading | null; open: Select }) {
  const values = d ? [rand(d.invoices.gross), rand(d.invoices.collected), rand(d.debt.total),
    rand(d.plans.mrr), count(units(d)), count(d.plans.active)] : [];
  const notes = d ? ["", "", count(d.debt.open) + " open · all cycles", "Current fees · excl. VAT",
    "Invoice units · excl. plans", count(d.plans.sites) + " dealerships today"] : [];
  return <section id="kpis" aria-label="Billing indicators">
    {metrics.map(([key, name, icon], i) => {
      const points = d && i < 2 ? d.history.map(h => i ? h.collected : h.gross) : null;
      const delta = d && points ? change(d, i ? "collected" : "gross") : null;
      return <button key={key} className="metric" onClick={() => open(d ? key : "off")}>
        <span className="mlabel"><Icon name={icon} />{name}</span>
        <span className="mval"><strong className={!d ? "dim" : i === 1 ? "mint" : i === 2 && d.debt.total ? "gold" : ""}>{values[i] || "—"}</strong>
          {points && <Spark points={points} tone={i ? "mint" : "sky"} />}</span>
        <span className="ksub">{!d ? "Billing off" : !points ? notes[i] : delta == null ?
          "No prior base · incl. VAT" : <><span className={delta.by >= 0 ? "mint" : "gold"}>
            {delta.by > 0 ? "+" : ""}{(delta.by * 100).toFixed(1)}%</span>vs {delta.label} · incl. VAT</>}</span>
      </button>;
    })}
  </section>;
}

function Trends({ d, open }: BoardProps) {
  const [daily, toggle] = useState(false);
  const days = d.cycle === d.today.slice(0, 7) ? +d.today.slice(8) : new Date(Date.UTC(+d.cycle.slice(0, 4), +d.cycle.slice(5), 0)).getUTCDate();
  const values = daily ? Array.from({ length: days }, (_, i) => {
    const day = d.cycle + "-" + String(i + 1).padStart(2, "0");
    return { label: String(i + 1), a: d.daily[day] || 0, b: 0, target: "day/" + day };
  }) : d.history.map(h => ({ label: monthLabel(h.month).slice(0, 3), a: h.gross, b: h.collected, target: "month/" + h.month }));
  const peak = Math.max(0, ...values.map(p => p.a));
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, peak / 4)));
  const max = Math.ceil(peak / 4 / magnitude) * magnitude * 4 || 400;
  const line = values.map((p, i) => [(i + .5) * 100 / values.length, 100 - p.a / max * 100].join(",")).join(" ");
  const tick = (c: number) => c >= 100000000 ? "R" + c / 100000000 + "m" : c >= 100000 ? "R" + c / 100000 + "k" : rand(c);
  return <Panel title="Invoices & collections" icon="ChartNoAxesCombined" kind="pad"
    extra={<Segment names={["6 months", "Daily"]} second={daily} toggle={toggle} />}>
    <div className="caption"><div className="legend">
      {!daily && <span className="ind"><i className="dash sky" />Invoiced</span>}
      <span className="ind"><i className="dash mint" />{daily ? "Manual receipts" : "Collected"}</span>
    </div><span>{daily ? monthLabel(d.cycle) : "To date · incl. VAT"}</span></div>
    <div className="plot">
      <div className="axis">{[0, 1, 2, 3, 4].map(i => <span key={i} style={{ top: 100 - i * 25 + "%" }}>{i ? tick(max * i / 4) : "0"}</span>)}</div>
      <div className="graph">
        {[0, 1, 2, 3, 4].map(i => <i className="gridline" key={i} style={{ top: i * 25 + "%" }} />)}
        {daily && <svg className="daily" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline points={line} stroke="var(--mint)" strokeWidth="2.5" fill="none" vectorEffect="non-scaling-stroke" /></svg>}
        {values.map(({ target, label, a, b }, i) => {
          const hint = label + " · " + exact(a) + (daily ? " received" : " invoiced · " + exact(b) + " collected");
          return <button className="point" key={target} title={hint} aria-label={hint} onClick={() => open(target)}>
            {daily ? <i className="dailyDot" style={{ top: 100 - a / max * 100 + "%" }} /> : <>
              <i className="bar sky" style={{ height: a / max * 100 + "%" }} /><i className="bar mint" style={{ height: b / max * 100 + "%" }} />
            </>}
            {(!daily || i === days - 1 || (i % Math.ceil(days / 7) === 0 && i < days - 2)) && <small>{label}</small>}
          </button>;
        })}
      </div>
    </div>
  </Panel>;
}

function Collection({ d, open }: BoardProps) {
  const v = d.invoices, colors = ["mint", "gold", "rose"];
  const values = [v.collected || 0, v.partial_due || 0, v.unpaid_due || 0];
  const recent = d.cycle === d.today.slice(0, 7);
  const payments = recent ? d.daily[d.today] : Object.values(d.daily).reduce((a, b) => a + b, 0);
  return <Panel title="Collection rate" icon="CircleCheck"
    extra={<button className="mini" onClick={() => open("collection")}>Details</button>}>
    <div className="ringbody">
      <button className="ring" onClick={() => open("collection")}>
        <svg viewBox="0 0 180 180" aria-hidden="true">
          <circle cx="90" cy="90" r="75" fill="none" stroke="var(--border)" strokeWidth="13" />
          {values.map((n, i) => n > 0 && <circle key={i} cx="90" cy="90" r="75" fill="none" pathLength="100"
            stroke="currentColor" strokeWidth="13" className={colors[i]} transform="rotate(-90 90 90)"
            strokeDasharray={Math.max(.01, n / v.gross * 100 - (n === v.gross ? 0 : .32)) + " 100"}
            strokeDashoffset={-100 * values.slice(0, i).reduce((a, b) => a + b, 0) / v.gross} />)}
          {Array.from({ length: 60 }, (_, i) => <path key={i} d={i % 5 ? "M90 27v3" : "M90 27v6"}
            stroke="#56636d" transform={`rotate(${i * 6} 90 90)`} />)}
        </svg><span><b className="longNumber">{share(v.collected, v.gross)}</b><small>collected</small></span>
      </button>
      <div className="legendRows"><div className="caption">Invoice status <b className="text">{v.count || 0}</b></div>
        {["paid", "partial", "unpaid"].map((k, i) => <button key={k} className="statline" onClick={() => open("list/" + k)}>
          <span className="ind"><i className={"dot " + colors[i]} />{["Paid in full", "Part paid", "Unpaid"][i]}</span><b>{v[k] || 0}</b>
        </button>)}</div>
    </div>
    <button className="subbar" onClick={() => open(recent ? "day/" + d.today : "receipts")}>
      <span>Manual receipts · {recent ? "today" : monthLabel(d.cycle)}</span><b>{rand(payments)}</b>
    </button>
  </Panel>;
}

export function Case({ row, open }: { row: AlertRow; open: Select }) {
  const [key, tone, icon, label, sub, value] = row;
  return <button className="case" onClick={() => open(key)}>
    <span className={"halo " + tone}><Icon name={icon} /></span><span><b>{label}</b><small>{sub}</small></span>
    <strong className={tone}>{value}</strong><Icon name="ChevronLeft" />
  </button>;
}

function Breakdown({ d, open }: BoardProps) {
  const peak = Math.max(1, ...d.mix.map(r => r.amount));
  const glyphs: Record<string, Glyph> = { subscription: "Layers3", trust_report: "FileText", ownership_report: "UsersRound",
    vin_report: "CarFront", accident_report: "ShieldCheck", service_report: "History", finance_history: "BookOpen", tyres_recall: "ClipboardCheck" };
  return <Panel title="Invoice breakdown" icon="Layers3" kind="table"
    extra={<button className="mini" onClick={() => open("mix")}>View all</button>}>
    <div className="rrow label"><span>Item</span><span>Units</span><span>Mix</span><span>Excl. VAT</span></div>
    {topItems(d).map((key) => {
      const r = d.mix.find(m => m.code === key);
      return <button key={key} className="rrow" onClick={() => open("item/" + key)}>
        <span className="name"><Icon name={glyphs[key]} />{labels[key]}</span><span>{count(r?.units)}</span>
        <span className={"rail " + (key === "subscription" ? "sky" : "mint")}><i style={{ width: Math.max(0, r?.amount || 0) / peak * 100 + "%" }} /></span>
        <b>{rand(r?.amount)}</b>
      </button>;
    })}
  </Panel>;
}

function Pipeline({ d, open }: BoardProps) {
  const [pdf, toggle] = useState(false);
  const total = usage(d, "total"), sent = usage(d, "sent");
  const stages: [string, string, number, Tone][] = pdf ? [
    ["pdf", "Sealed", d.pdf.sealed, "mint"], ["pdf", "Waiting", d.pdf.waiting, "gold"], ["pdf", "Blocked", d.pdf.blocked, "rose"],
  ] : [
    ["sent", "Accepted", sent, "mint"], ["pending", "Pending", usage(d, "pending"), "gold"],
    ["rejected", "Refused", usage(d, "rejected"), "rose"],
  ];
  return <Panel title="Lago pipeline" icon="Network" extra={<Segment names={["Usage", "PDFs"]} second={pdf} toggle={toggle} />}>
    <div className="network">
      <svg className="connections" preserveAspectRatio="none" viewBox="0 0 100 100" aria-hidden="true">
        {stages.map((s, i) => {
          const y = [19, 50, 81][i];
          return <path key={i} d={`M34 50 H41 C48 50 47 ${y} 55 ${y} H61`} fill="none" stroke={`var(--${s[2] ? s[3] : "border"})`}
            strokeDasharray={s[2] ? undefined : "5 4"} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />;
        })}
      </svg>
      <button className="node hub" onClick={() => open(pdf ? "pdf" : "sync")}><Icon name={pdf ? "FileText" : "Database"} />
        <b>{count(pdf ? d.invoices.count : total)}</b><small>{pdf ? "Invoices issued" : "Usage charges"}</small>
      </button>
      <div className="routes">{stages.map(([key, label, n, tone]) =>
        <button key={label} className={"node " + (n ? tone : "dim")} onClick={() => open(key)}>
          <span><i className="dot" /><strong>{label}</strong></span><b>{count(n)}</b></button>)}</div>
    </div>
    <button className="subbar" onClick={() => open(pdf ? "pdf" : "sync")}>
      <span>{monthLabel(d.cycle)} · {pdf ? "Invoices" : "Usage"}</span>
      <b>{pdf ? count(d.pdf.sealed) + " sealed" : total ? share(sent, total) + " accepted" : "No charges"}</b>
    </button>
  </Panel>;
}
function Balances({ d, open }: BoardProps) {
  const { total, open: n, buckets, payers } = d.debt;
  return <Panel title="Outstanding" icon="Timer" extra={<div className="seg"><button aria-pressed={true}
    onClick={() => open("outstanding")}>Age</button><button onClick={() => open("balances")}>Payers</button></div>}>
    {!n ? <Empty title="No open balances" note="No outstanding ZAR invoices across all cycles." /> :
      <><div className="ageblock"><div className="caption"><span>Days past due</span><span>{payers} payers · {n} invoices</span></div>
        <div className="agebar">{bands.map(([key, label, tone]) => buckets[key].amount > 0 &&
          <button key={key} className={tone} aria-label={label} style={{ flex: buckets[key].amount }} onClick={() => open("age/" + key)} />)}</div>
        <div className="agegrid">{bands.filter(([k]) => buckets[k].count || !["current", "unknown"].includes(k)).map(([key, label, tone]) =>
          <button key={key} className="statline" onClick={() => open("age/" + key)}>
            <span className="ind"><i className={"dot " + tone} />{label}</span>
            <small>{buckets[key].count} {buckets[key].count === 1 ? "invoice" : "invoices"}</small>
            <b>{rand(buckets[key].amount)}</b></button>)}</div>
      </div><button className="subbar" onClick={() => open("list/open")}><span>All cycles · incl. VAT</span><b className="gold">{rand(total)}</b></button></>}
  </Panel>;
}

const services: [string, Glyph, string][] = [
  ["sync", "Cloud", "Lago sync"], ["hooks", "Webhook", "Webhooks"], ["recon", "ClipboardCheck", "Reconciliation"],
  ["pdf", "LockKeyhole", "Invoice PDFs"], ["marks", "RefreshCw", "Paid in Lago"], ["mail", "Mail", "Billing emails"],
  ["schedule", "Clock3", "Billing jobs"],
];
function jobState(status: string): [string, Tone] {
  return status === "failed" ? ["Failed", "rose"] : status === "healthy" ? ["Healthy", "mint"] : ["Unverified", "dim"];
}
export function Services({ d, open }: { d: Reading | null; open: Select }) {
  const items: [string, Tone][] = d ? [
    d.jobs.circuit_open ? ["Circuit open", "rose"] : jobState(d.jobs.sync.health),
    !d.jobs.webhook_ready ? ["Setup needed", "gold"] : d.hooks.available ? [count(d.hooks.received) + " received", "sky"] : ["Unavailable", "dim"],
    d.backlog.late_failed ? [count(d.backlog.late_failed) + " refused", "rose"] : d.backlog.late ? [d.backlog.late + " pending", "gold"] :
      d.checks.incomplete ? [count(d.checks.incomplete) + " incomplete", "gold"] : d.checks.pending ? [count(d.checks.pending) + " waiting", "gold"] :
      [(d.checks.done || 0) + " checked", "sky"],
    d.pdf.blocked ? [count(d.pdf.blocked) + " blocked", "rose"] : !d.jobs.seller_ready ? ["Setup needed", "gold"] :
      d.pdf.waiting ? [count(d.pdf.waiting) + " waiting", "gold"] : [count(d.pdf.sealed) + " sealed", "mint"],
    d.marks.refused ? [count(d.marks.refused) + " refused", "rose"] : pendingMarks(d) ? [pendingMarks(d) + " waiting", "gold"] :
      [count(d.invoices.paid) + " settled", "mint"],
    d.mail.failed ? [count(d.mail.failed) + " failed", "rose"] : d.mail.pending ? [count(d.mail.pending) + " queued", "gold"] : ["Queue clear", "mint"],
    jobState(d.jobs.checks.health),
  ] : [];
  return <footer id="monitors" aria-label="Billing service monitors">
    {services.map(([key, icon, name], i) => <button key={key} className={"monitor " + (items[i]?.[1] || "dim")} onClick={() => open(d ? key : "off")}>
      <Icon name={icon} /><span><small>{name}</small><b>{items[i]?.[0] || "Off"}</b></span></button>)}
  </footer>;
}
const disabled: [string, Glyph, string, string][] = [
  ["Invoices & collections", "ChartNoAxesCombined", "Billing is off", "No invoice history was requested."],
  ["Collection rate", "CircleCheck", "No current reading", "Collection percentages are hidden while billing is off."],
  ["Needs attention", "BellRing", "Monitoring paused", "Disabled services do not raise billing alerts."],
  ["Invoice breakdown", "Layers3", "Charges disabled", "Subscriptions and reports are not being billed."],
  ["Lago pipeline", "Network", "Sync stopped", "No usage or invoice requests are sent from this wall."],
  ["Outstanding", "Timer", "Balances unavailable", "Past balances are not checked while billing is off."],
];
export function Panels({ d, open }: { d: Reading | null; open: Select }) {
  const alerts = d ? exceptions(d) : [];
  return <div id="panels">{d ? <>
    <Trends d={d} open={open} /><Collection d={d} open={open} />
    <Panel title="Needs attention" icon="BellRing" kind="queue" meta={alerts.length + " open"}
      extra={<button className="mini" onClick={() => open("queue")}>Review</button>}>
      {alerts.length ? alerts.slice(0, 4).map(row => <Case key={row[0]} row={row} open={open} />) :
        <Empty title="No flagged exceptions" note="Check worker readings below for monitoring coverage." />}
    </Panel>
    <Breakdown d={d} open={open} /><Pipeline d={d} open={open} /><Balances d={d} open={open} />
  </> : disabled.map(([title, icon, label, note]) =>
    <Panel key={title} title={title} icon={icon} kind="queue" extra={<button className="mini" onClick={() => open("off")}>Details</button>}>
      <Empty title={label} note={note} off /></Panel>)}</div>;
}
