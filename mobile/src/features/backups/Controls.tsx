import React, { useState } from "react";
import {
  access,
  age,
  labels,
  colors,
  when,
  type Summary,
  type Alert,
  type Command,
  type Rule,
  type Limits,
} from "./model";
import { probeFor, responsePlan, type Probe } from "./response";
import { Tag } from "./Panels";

type Apply = (command: Command) => Promise<void>;
export function Alerts({ s, inspect, limits }: { s: Summary; inspect: (alert: Alert) => void; limits: () => void }) {
  return (
    <section className="panel">
      <div className="head">
        <h2>Open findings</h2>
        <button className="btn" onClick={limits}>
          Thresholds
        </button>
      </div>
      {s.alerts.length === 0 && <p className="pad">No active backup findings.</p>}
      {s.alerts.map((a) => {
        const plan = responsePlan(s, a);
        const checked = s.cape ? s.cape.at : s.sources[a.source]?.at;
        return <button key={a.source} className="archive-row tr finding-row" onClick={() => inspect(a)}>
          <span>
            <Tag text={plan.category} color={plan.color} />
            <strong>{labels[a.source] ?? a.source}</strong>
            <small>{a.problem}</small>
          </span>
          <span><small>What is affected</small>{plan.impact}</span>
          <span><small>First action</small>{plan.next}</span>
          <span>
            <strong>Investigate →</strong>
            <small>{a.ack ? "Acknowledged · " + when(a.ack.at) : "Open"}</small>
            <small>Last check · {age(checked && checked <= s.now ? checked : undefined, s.now)}</small>
          </span>
        </button>;
      })}
    </section>
  );
}
export function Investigate({
  s,
  a,
  apply,
  retry,
  logs,
  check,
  overview,
}: {
  s: Summary;
  a: Alert;
  apply: Apply;
  retry: () => void;
  logs: () => void;
  check?: (source?: Probe) => Promise<void>;
  overview: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const plan = responsePlan(s, a);
  const probe = s.cape ? undefined : probeFor(a.source);
  async function recheck() {
    if (!check || !probe || checking) return;
    setChecking(true);
    setMessage("");
    try {
      await check(probe);
      setMessage("Check completed. Review the updated reading before acting.");
    } catch {
      setMessage("Check unavailable. Confirm access and retry after one minute.");
    } finally {
      setChecking(false);
    }
  }
  const reason = access(s);
  const canRetry =
    ["billing", "redis"].includes(a.source) && ["No retained snapshot listed", "Snapshot overdue"].includes(a.problem);
  return (
    <>
      <h2>
        {labels[a.source]} · {a.problem}
      </h2>
      <Tag text={plan.category} color={plan.color} />
      <div><b>What is affected</b><p>{plan.impact}</p></div>
      <div><b>Evidence · SAST</b><p>{plan.evidence}</p></div>
      <div className="callout"><b>First action</b><p>{plan.next}</p></div>
      <div><b>Confirm recovery</b><p>{plan.verify}</p></div>
      {!s.cape && a.source === "web" && <a className="btn" target="_blank" rel="noopener noreferrer"
        href="https://github.com/seantunley/tradeapp/actions/workflows/web-recovery.yml">Open GitHub recovery workflow ↗</a>}
      {!s.cape && ["vault", "preflight", "copy", "restore", "verify"].includes(a.source) &&
        <button className="btn" onClick={overview}>Open offsite diagnostics</button>}
      {check && probe && <button className="btn primary" disabled={checking} onClick={() => void recheck()}>
        {checking ? "Checking…" : "Recheck " + (labels[a.source] ?? "source")}
      </button>}
      {message && <p role="status">{message}</p>}
      <small>Acknowledging records ownership. The finding stays open until the evidence changes.</small>
      {reason && <p>{reason}</p>}
      <button
        className="btn"
        disabled={!!reason || !!a.ack || !a.id}
        onClick={() => apply({ action: "ack", target: a.id!, reason: "incident" })}
      >
        {a.ack ? "Acknowledged · " + a.ack.actor : "Acknowledge"}
      </button>
      {!s.cape && canRetry &&
        (s.actions.retry ? (
          <button className="btn warnbtn" disabled={!!reason} onClick={retry}>
            Request snapshot
          </button>
        ) : (
          <p>Snapshot requests require separate Railway access.</p>
        ))}
      <button className="btn" onClick={logs}>
        View related logs
      </button>
    </>
  );
}
export function Confirm({ apply, action, target }: { apply: Apply; action: "retry" | "verify"; target: string }) {
  const [checked, set] = useState<boolean[]>([false, false, false]);
  const drill = action === "verify";
  const checks = drill
    ? [
        "This is the selected development point.",
        "The restore is isolated and leaves the active pointer unchanged.",
        "I accept the task and storage request costs.",
      ]
    : [
        "I checked the volume schedule and available space.",
        "The provider shows no active backup for this volume.",
        "Keep earlier snapshots. A new capture can incur storage costs.",
      ];
  return (
    <>
      <h2>{drill ? "Isolated restore test" : "Railway snapshot"}</h2>
      <p className="break">{labels[target] ?? target}</p>
      {checks.map((text, i) => (
        <label key={text} className="confirm">
          <input type="checkbox" checked={checked[i]} onChange={() => set(checked.map((v, k) => (k === i ? !v : v)))} />
          {text}
        </label>
      ))}
      <button
        className="btn primary"
        disabled={!checked.every(Boolean)}
        onClick={() => apply({ action, target, confirmed: true, reason: drill ? "exercise" : "incident" })}
      >
        {drill ? "Run isolated test" : "Create snapshot"}
      </button>
    </>
  );
}
const titles: Record<Rule, string> = {
  age: "Recovery age (h)",
  railway: "Railway age (h)",
  restore: "Restore time (s)",
  task: "Task time (min)",
};
export function Thresholds({ s, apply, paused }: { s: Summary; apply: Apply; paused: boolean }) {
  const [draft, set] = useState<Limits>(s.settings.limits),
    [revision] = useState(s.settings.revision);
  const [reason, choose] = useState<Command["reason"] | "">("");
  const invalid = Object.values(draft).some(
    ([w, c]) => !Number.isInteger(w) || !Number.isInteger(c) || w < 1 || w >= c || c > 10080,
  );
  return (
    <>
      <p>Warning and critical limits affect alerting. The verifier’s independent safety limits stay in force.</p>
      <div className="levels">
        <b>Measure</b>
        <b>Warning</b>
        <b>Critical</b>
        {(Object.keys(titles) as Rule[]).map((k) => (
          <React.Fragment key={k}>
            <span>{titles[k]}</span>
            {draft[k].map((n, i) => (
              <input
                aria-label={titles[k] + (i ? " critical" : " warning")}
                key={i}
                type="number"
                min={1}
                max={10080}
                value={n || ""}
                disabled={!!access(s)}
                onChange={(e) =>
                  set({ ...draft, [k]: draft[k].map((old, j) => (i === j ? Number(e.target.value) : old)) })
                }
              />
            ))}
          </React.Fragment>
        ))}
      </div>
      <select
        aria-label="Reason"
        className="limit-select"
        value={reason}
        onChange={(e) => choose(e.target.value as Command["reason"])}
      >
        <option value="">Select reason</option>
        <option value="policy">Recovery policy</option>
        <option value="exercise">Exercise</option>
        <option value="incident">Incident follow-up</option>
      </select>
      {invalid && <p role="alert">Use positive whole numbers with critical above warning.</p>}
      <p>{access(s) || (paused ? "Refresh the data before saving. Your values are kept." : "Both old and new limits are recorded in Backup Logs.")}</p>
      <button
        className="btn primary"
        disabled={paused || invalid || !!access(s) || !reason}
        onClick={() => reason && apply({ action: "limits", revision, limits: draft, reason })}
      >
        Save thresholds
      </button>
    </>
  );
}
