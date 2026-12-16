import React from "react";
import { Dot, Head } from "../wall/parts";
import { Icon, type Glyph } from "../wall/Icon";
import { Micro } from "../wall/Charts";
import type { Tone } from "../wall/readings";
import type { WallProps } from "./panels";
import { clock, number, type WorkerSample } from "./model";
import { readWorker, workerDetail } from "./worker";

type Props = WallProps & { sample: WorkerSample };

export function WorkerMetrics({ sample, d, open }: Props) {
  const m = readWorker(sample, d.end);
  const items: [string, Glyph, string, Tone, (number | null)[], string][] = [
    ["Worker requests", "Cloud", number(m.requests), m.surge ? "amber" : "blue", m.traffic,
      m.requests == null ? m.trafficLabel : m.previous == null ? "15 min · no baseline" : "Previous 15m · " + number(m.previous)],
    ["Worker errors", "TriangleAlert", number(m.errors), m.errors ? "red" : "blue", m.failures,
      m.errors == null ? m.trafficLabel : "Execution · 15 min"],
    ["Rate limited", "ShieldBan", m.outcome(m.throttled), "amber", m.limited,
      m.partial ? m.decisionLabel + " · 15 min" : "Worker 429 · 15 min"],
  ];
  return <>{items.map(([title, icon, value, tone, values, note]) =>
    <button className="metric" key={title} onClick={() => open(workerDetail(sample, d, title))}>
      <span className="mlab"><Icon name={icon} />{title}</span>
      <span className="stat"><b className={value === "—" ? "grey" : value.length > 7 ? "long" : tone}>{value}</b>
        {value === "—" ? <Icon name="CloudOff" /> : <Micro values={values} tone={tone} bars />}</span>
      <small>{m.delays ? "Reading delayed" : note}</small>
    </button>)}</>;
}

export function WorkerTraffic({ sample, d, open }: Props) {
  const m = readWorker(sample, d.end);
  const show = () => open(workerDetail(sample, d));
  const tone = m.errors || m.failed ? "red" : m.attention || m.delays || m.partial ? "amber" : "blue";
  return <section className="panel mp">
    <Head title="Cloudflare Worker" icon="Cloud" action="Inspect" onClick={show} />
    <button className="worker-summary" onClick={show}>
      <span className="worker-line"><b className={tone}><Dot tone={tone} /> {m.status}</b><small>{m.window}</small></span>
      <span className="worker-plot">{m.peak ? <Micro values={m.traffic} tone="blue" bars /> : <small>No traffic sample</small>}</span>
      <span className="worker-line"><span>Peak per minute</span><b>{m.peak ? number(m.peak[1]) + " at " + clock(m.peak[0], false) : "—"}</b></span>
      <span className="worker-line"><span>Previous 15 min</span><b>{m.previous == null ? "No samples" : number(m.previous) + " requests"}</b></span>
      <span className="worker-domain">Firewall &amp; crawlers · Awaiting domain</span>
    </button>
  </section>;
}

export function WorkerDecisions({ sample, d, open }: Props) {
  const m = readWorker(sample, d.end);
  const inspect = () => open(workerDetail(sample, d, "Worker screening"));
  const items: [string, number | null][] = [
    ["General API limits", m.count(["api"])], ["Sign-in & MFA limits", m.count(["auth"])],
    ["Account change limits", m.count(["sensitive"])], ["Early refusals", m.screened], ["Screening failures", m.failed],
  ];
  return <>
    <Head title="Worker screening" icon="ShieldCheck" action="Details" onClick={inspect} />
    <button className="worker-decisions" onClick={inspect}>
      {items.map(([label, value]) => <span key={label} className="worker-line">
        <span>{label}</span><b className={value ? "amber" : ""}>{m.outcome(value)}</b>
      </span>)}
      <small>{m.partial ? m.decisionLabel + " · Check coverage" : "15 min · Worker decisions only"}</small>
    </button>
  </>;
}

export function WorkerMinutes({ sample, at }: { sample: WorkerSample; at: number }) {
  const m = readWorker(sample, at);
  return <details className="worker-minutes">
    <summary>Inspect each minute · SAST</summary>
    <table><thead><tr><th>Time</th><th>Requests</th><th>Errors</th><th>Limited</th></tr></thead>
      <tbody>{m.times.map((time, i) => <tr key={time}>
        <td>{clock(time, false)}</td><td>{number(m.traffic[i])}</td>
        <td>{number(m.failures[i])}</td><td>{m.outcome(m.limited[i])}</td>
      </tr>)}</tbody></table>
    <p>A gap means no sample. CPU p99 is the processing time that 99% of calls stayed within. It excludes waiting for the app.</p>
  </details>;
}
