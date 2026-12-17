import React, { useId, useState } from "react";
import { type Action, type Check, type Evidence, type History, type Indicator, type Report,
  effect, outcome, remember, timeline, timeLabel } from "./diagnosticEvidence";
import { diagnosticStyles } from "./diagnosticStyles";

export type { Report };
export type CheckNow = () => Promise<Report>;

const colors = { ok: "#72dfbf", bad: "#ff9299", unknown: "#f5c277", info: "#8cc4ff" };

export function CheckRows({ checks, routes }: { checks: Check[]; routes?: Map<string, Action> }) {
  return <div style={{ display: "grid", gap: 0 }}>
    {checks.map(row => <div key={row.label} style={{ borderBottom: "1px solid #30363e", padding: "9px 0" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
        <span style={{ color: "#d2d9e3" }}>{row.label}</span>
        <strong style={{ color: colors[row.state], textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
          {row.state === "ok" ? "✓ " : row.state === "bad" ? "! " : "? "}{row.value}
        </strong>
      </div>
      {routes && row.state !== "ok" && <div style={{ marginTop: 5 }}>{effect(row)}</div>}
      {row.advice && <div style={{ color: "#b3bfcd", fontSize: "0.94em", marginTop: 4, whiteSpace: "normal" }}>{row.advice}</div>}
      {row.state !== "ok" && routes?.has(row.label) &&
        <button className="diag-link" onClick={routes.get(row.label)?.[1]}>{routes.get(row.label)?.[0]} →</button>}
    </div>)}
  </div>;
}

type Props = {
  title: string;
  check?: CheckNow;
  evidence: Evidence;
  blocked?: string;
  stale: boolean;
  indicators: Indicator[];
  actions: [Action, ...Action[]];
  routes: [string[], Action][];
};

export function Diagnostics({ title, check, evidence, blocked, stale, indicators, actions, routes }: Props) {
  const id = useId();
  const [expanded, expand] = useState(false);
  const [report, setReport] = useState<Report>();
  const [history, record] = useState<History>({ recent: [], passed: null });
  const [pending, setPending] = useState(false);
  const [failed, fail] = useState(false);
  const [cached, reused] = useState(false);
  if (!check) return null;

  const run = async () => {
    if (blocked || pending) return;
    expand(true);
    setPending(true);
    fail(false);
    try {
      const result = await check();
      reused(report?.at === result.at);
      setReport(result);
      record(previous => remember(previous, result));
    } catch {
      fail(true);
    } finally {
      setPending(false);
    }
  };

  const result = report && outcome(report);
  const signal = blocked || (stale ? "Wall data stale" : evidence.signal);
  const colour = colors[blocked || stale ? "unknown" : evidence.tone];
  const stamp = report && timeLabel(report.at * 1000);
  const targets = new Map<string, Action>();
  for (const [labels, action] of routes) for (const label of labels) targets.set(label, action);
  const readings = report?.checks ?? [];
  const passed = readings.filter(row => row.state === "ok");
  const problems = readings.filter(row => row.state !== "ok");
  const hasWarning = indicators.some(metric => metric.warn);
  const compact = !blocked && !stale && hasWarning && evidence.tone !== "bad";
  return <div className={"noc-diag" + (expanded ? " diag-open" : "")} role="region" aria-label={title}>
    <style>{diagnosticStyles}</style>
    <div className="diag-strip">
      <strong>{blocked || stale ? "Diagnostics" : evidence.impact}</strong>
      <span className="diag-signal" style={{ color: compact ? colors.unknown : colour }} title={signal}>{signal}</span>
      {!expanded && !blocked && !stale && indicators.length > 0 && <div className="diag-indicators">
        {indicators.map(metric => <button key={metric.name} onClick={metric.open} title={metric.name + " · " + metric.value}
          style={{ color: metric.warn ? colors.unknown : undefined }}>
          {metric.warn ? "! " : ""}{metric.name} <b>{metric.value}</b>
        </button>)}
      </div>}
      <span className="diag-status" role="status" title={result ? result.text + " · " + stamp + " SAST" : undefined}
        style={{ color: failed ? colors.unknown : result ? colors[result.tone] : undefined }}>
        {pending ? "Checking…" : failed ? "Check unavailable" : result
          ? "Last check · " + (result.tone === "ok" ? "Passed" : result.tone === "bad" ? "Review" : "Unknown") + " · " + stamp?.slice(-8) + " SAST" : "Not checked this visit"}
      </span>
      <button className="diag-direct" onClick={actions[0][1]}>{actions[0][0]} →</button>
      <button aria-controls={id} aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? "Hide details" : "Details"}
      </button>
      <button className="diag-run" disabled={!!blocked || pending} onClick={() => void run()}>
        {pending ? "Checking…" : report || failed ? "Recheck" : "Check now"}
      </button>
    </div>
    <div className="diag-detail" id={id} hidden={!expanded}>
      {expanded && <>
        <div>
          <strong className="diag-heading">Wall evidence · {evidence.impact}</strong>
          <strong className="diag-title" style={{ color: colour }}>{evidence.signal}</strong>
          {(blocked || stale) && <p style={{ color: colors.unknown }}>{blocked || "Stale reading"} · Refresh before acting.</p>}
          <p>{evidence.detail}</p>
          <strong className="diag-heading">Next step</strong><p>{evidence.next}</p>
          <strong className="diag-heading">Confirm recovery</strong><p>{evidence.verify}</p>
          <div className="diag-actions">
            {actions.map(([label, action]) => <button key={label} onClick={action}>{label}</button>)}
          </div>
        </div>
        <div>
          <strong className="diag-heading">{title}</strong>
          {failed && <p role="alert" style={{ color: colors.unknown }}>Unable to check. Confirm the connection and admin session.
            {report && " The earlier result remains below."}</p>}
          {report && result ? <>
            <strong className="diag-title" style={{ color: colors[result.tone] }}>{result.text}</strong>
            <p>{stamp} SAST · {cached ? "Same sample as the previous check." : "Results can be reused for 10 seconds."}</p>
            <CheckRows checks={problems} routes={targets} />
            {passed.length > 0 && <details className="diag-passes">
              <summary>{passed.length} passed · Show checks</summary>
              <CheckRows checks={passed} />
            </details>}
          </> : <p>{blocked || (pending ? "Checking…" : "Check now reads the service separately. The wall and the check can show different observations.")}</p>}
        </div>
        <div>
          {!!indicators.length && <>
            <strong className="diag-heading">{stale || blocked ? "Last recorded performance" : "Performance"}</strong>
            <div className="diag-measures">{indicators.map(metric =>
              <button key={metric.name} onClick={metric.open} style={{ color: metric.warn ? colors.unknown : undefined }}>
                <span>{metric.name}</span> <strong>{metric.value} →</strong>
              </button>)}</div>
          </>}
          <strong className="diag-heading">Timeline · SAST</strong>
          {timeline(evidence.events, history).map(([label, at], i) => <div className="diag-event" key={i}>
            <span>{label}</span><time>{timeLabel(at)}</time>
          </div>)}
          <p>Last manual pass this visit · {history.passed ? timeLabel(history.passed) : "None recorded"}</p>
        </div>
      </>}
    </div>
  </div>;
}
