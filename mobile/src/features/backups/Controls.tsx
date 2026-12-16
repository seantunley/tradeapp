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
      {s.alerts.map((a) => (
        <button key={a.source} className="archive-row tr" onClick={() => inspect(a)}>
          <span>
            <strong>{labels[a.source] ?? a.source}</strong>
            <small>{a.problem}</small>
          </span>
          <span>{a.action}</span>
          <span>
            {a.ack ? "Acknowledged · " + when(a.ack.at) : "Investigate"}
            <small>Last checked · {age(s.sources[a.source]?.at, s.now)}</small>
          </span>
          <Tag text={a.severity} color={colors[a.severity]} />
        </button>
      ))}
    </section>
  );
}
export function Investigate({
  s,
  a,
  apply,
  retry,
  logs,
}: {
  s: Summary;
  a: Alert;
  apply: Apply;
  retry: () => void;
  logs: () => void;
}) {
  const reason = access(s);
  const canRetry =
    ["billing", "redis"].includes(a.source) && ["No retained snapshot listed", "Snapshot overdue"].includes(a.problem);
  return (
    <>
      <h2>
        {labels[a.source]} · {a.problem}
      </h2>
      <p>{a.action}</p>
      <div className="callout">
        <b>Confirm recovery</b>Inspect the next provider reading. Acknowledgement records ownership and keeps the finding
        open until evidence changes.
      </div>
      {reason && <p>{reason}</p>}
      <button
        className="btn"
        disabled={!!reason || !!a.ack || !a.id}
        onClick={() => apply({ action: "ack", target: a.id!, reason: "incident" })}
      >
        {a.ack ? "Acknowledged · " + a.ack.actor : "Acknowledge"}
      </button>
      {canRetry &&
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
export function Thresholds({ s, apply }: { s: Summary; apply: Apply }) {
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
      <p>{access(s) || "Both old and new limits are recorded in Backup Logs."}</p>
      <button
        className="btn primary"
        disabled={invalid || !!access(s) || !reason}
        onClick={() => reason && apply({ action: "limits", revision, limits: draft, reason })}
      >
        Save thresholds
      </button>
    </>
  );
}
