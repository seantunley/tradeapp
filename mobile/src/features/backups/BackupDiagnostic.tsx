import React, { useState } from "react";
import { CheckRows } from "../operations/Diagnostics";
import { Icon } from "../operations/wall/Icon";
import { type Summary, type Command, when, access } from "./model";
import type { Nav } from "./Panels";
import { beforeMedia } from "./routes";

/** Why a run failed, as the job reports it; the advice that goes with it comes from the server. */
const REASONS: Record<string, string> = {
  permission: "Access denied", counters: "Counters changed", timeout: "Timeout", media: "Photos kept changing",
  limit_files: "Too many files", limit_size: "Too much data",
};

export function BackupDiagnostic({ s, nav, check, confirm, apply, disabled, now }: {
  s: Summary; nav: Nav; check: () => Promise<void>; confirm: () => Promise<void>; apply: (cmd: Command) => Promise<void>;
  disabled: boolean; now: number;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(false);
  const [review, setReview] = useState("");
  const d = s.diagnostic;
  const vault = s.sources.vault;
  const r = vault?.data.recovery;
  const live = vault?.fresh && vault.code === "ok";
  const failed = live && vault.data.status === "failed";
  const repair = d?.status === "missing";
  const target = repair ? d.revision : d?.status === "ok" ? String(d.at) : undefined;
  const action = repair ? "repair" : "copy";
  const fresh = !!d && now >= d.at - 5 && now - d.at <= 120 && !error;
  const locked = !s.integrity?.valid || disabled || !!access(s) || !s.actions[action] || !fresh || running;
  const stage = r?.stage?.replace(/_/g, " ");
  const title = repair ? "Missing read access" : !live ? "Vault reading unavailable"
    : failed ? vault.data.source || "Offsite backup failed" : d?.status === "ok" ? "Reader checks passed" : "Check backup access";
  const blocked = failed && r?.job !== "restore" && beforeMedia(r?.stage);
  const next = repair ? "Review the missing SELECT grants. The database owner must apply them, then run this check again."
    : !live ? "Check vault reader access and collector health. Previous evidence is shown below."
    : d?.status === "unsafe" || d?.status === "review" ? "Ask the database owner to review the role and schema before copying."
    : d?.status === "unavailable" ? "Check the application connection and retry the catalogue check."
    : r?.action || "Check reader access and the latest offsite reports.";
  async function run() {
    setRunning(true);
    setError(false);
    setReview("");
    try { await check(); } catch { setError(true); } finally { setRunning(false); }
  }
  return <section className="panel attention" aria-label="Offsite diagnostics" style={{ position: "static", gap: 12 }}>
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <span className="eyebrow"><Icon name="Activity" />Offsite checks</span>
      <button className="btn primary" disabled={running} onClick={() => void run()}>{running ? "Checking…" : "Check now"}</button>
    </div>
    <div aria-live="polite">
      <h2>{title}</h2>
      {failed && r?.attempted && <p className="red">{when(r.attempted)} · {stage || "Failed"}
        {r.reason && REASONS[r.reason] ? " · " + REASONS[r.reason] : ""}</p>}
      {blocked && <p>Media was blocked before capture. Both routes depend on this step.</p>}
      <p>Last verified point · {r?.point ? when(r.point) : "Unconfirmed"}</p>
      <p>Last verified restore · {r?.restored ? when(r.restored) : "Unconfirmed"}</p>
      {error && <p role="alert">Check unavailable. Previous results shown. Retry in 15 seconds.</p>}
    </div>
    <div>
      <small>Reader check · {d ? when(d.at) + " SAST" : "Pending"}</small>
      {d && <CheckRows checks={[...d.checks, { label: "Vault report", value: !live ? "Unavailable" : failed ? "Failed" : vault.data.status === "healthy" ? "Healthy" : "Review", state: !live ? "unknown" : failed ? "bad" : vault.data.status === "healthy" ? "ok" : "unknown", advice: "" }]} />}
    </div>
    <div className="callout"><b>Next action</b><p>{next}</p>
      {(blocked || failed || repair) && <p>Confirm recovery with a newer copy and a successful isolated restore for the same point.</p>}
    </div>
    {repair && !target && (s.operator && !s.strong
      ? <button className="btn block warnbtn" disabled={running} onClick={() => void confirm()}>{"Confirm it's you to review the fix"}</button>
      : <small>{access(s) || "Refresh the reader check before reviewing the repair."}</small>)}
    {target && (review === target ? <div className="stack">
      <strong>{repair ? "Grant SELECT only" : "Create and test a new development copy?"}</strong>
      {repair ? <>
        <ul style={{ maxHeight: 125, overflow: "auto", paddingLeft: 18 }}>
          {d?.missing?.map(m => <li key={m.kind + m.table}>{m.table} · {m.kind}</li>)}
        </ul>
        <small>Plan · {target}</small>
        <p>Records a request for the owner. No grants change here. The request expires in ten minutes.</p>
      </> : <p>Starts a paid Cape Town capture followed by an isolated restore. Check Backup Logs for both results.</p>}
      <button className="btn primary" disabled={locked} onClick={() => {
        setReview("");
        void apply({ action, target, reason: "incident", confirmed: true });
      }}>{repair ? "Request owner repair" : "Confirm copy and test"}</button>
      <button className="link" onClick={() => setReview("")}>Cancel</button>
    </div> : <button className="btn block warnbtn" disabled={running} onClick={() => setReview(target)}>
      {repair ? "Review fix" : "Copy and verify…"}
    </button>)}
    {target && locked && !running && <small>{access(s) || (!s.actions[action] ? (repair ? "Owner requests are off." : "Manual copy integration is off.")
      : !s.integrity?.valid ? "Verify Backup Logs integrity first." : disabled ? "Refresh the collector before making changes." : "Run Check now to confirm access before submitting.")}</small>}
    <div className="alertgroup">
      <button className="btn" onClick={() => nav.logs({})}><Icon name="FileText" />Run logs</button>
      <button className="btn" onClick={() => nav.points()}>Test restore</button>
    </div>
  </section>;
}
