import React, { useEffect, useRef } from "react";
import { Icon } from "../wall/Icon";
import { auditSummary, auditTime, estimatedDays, resultLabel } from "./audit";
import { number, type Dataset } from "./model";
import type { Actions } from "./SecuritySurface";

type Props = { onInspect: Actions["onInspect"]; d: Dataset; paused: boolean; stale: boolean; close: () => void };

export function AuditPanel({ d, paused, stale, close, onInspect }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);
  const c = d.current, a = c?.audit, latest = a?.comparisons[0], upload = a?.uploads[0];
  const status = auditSummary(d, paused || stale);
  const confirmed = latest?.outcome === "published" || latest?.outcome === "matched";
  const days = estimatedDays(d.end, upload?.at);
  const storage = !a ? "Unknown" : !a.configured ? "Off" : !latest ? "Pending"
    : latest.outcome === "read_failed" ? "Unconfirmed" : latest.outcome === "write_uncertain" ? "Write uncertain"
    : confirmed ? "Verified" : "Read succeeded";
  const showEstimate = days != null && status.tone === "green" && !!upload;
  return (
    <dialog ref={ref} aria-label="Audit integrity" onClose={close}>
      <div className="insHead">
        <span className="eyebrow">Security NOC · SAST</span>
        <button className="tbtn" aria-label="Close audit integrity" onClick={() => ref.current?.close()}>
          <Icon name="X" />
        </button>
      </div>
      <div className="inside audit-pane">
        <div className="dtitle">
          <h1>Audit integrity</h1>
          <b role="status" className={"audit-pill " + status.tone}>
            <Icon name={status.tone === "green" ? "ShieldCheck" : "FileSearch"} />{status.label}
          </b>
        </div>
        <p className="lede">{status.message}</p>
        <small>{paused ? "Paused" : stale ? "Stale reading" : "As of"} · {auditTime(new Date(d.end * 1000).toISOString())} SAST</small>
        {status.tone !== "green" && <section className="sec-plan" aria-label="Audit follow-up">
          <p><b>Check</b>{status.tone === "red"
            ? "Record the seal number and last confirmed match. Ask the audit owner to compare the stored history before any repair."
            : paused || stale ? "Reopen a fresh reading before relying on these results."
            : latest?.outcome === "write_uncertain" ? "Allow the next comparison to read storage first. Do not manually upload another copy."
            : !a?.configured ? "Ask the storage owner to check the independent archive settings and retention policy."
            : "Compare the last run and next verification with the audit job in Operations. Check storage access if the read failed."}</p>
          <p><b>Verify</b>Confirm a new signed match, database protection and a confirmed retention lock. Investigate any earlier gap separately.</p>
        </section>}
        <button className="primary quiet" onClick={() => void onInspect("health")}><Icon name="FileSearch" />Open trail health</button>
        <div className="audit-grid">
          <div><small><Icon name="Cloud" /> R2 last check</small>
            <strong>{storage}</strong><small>{auditTime(latest?.at)}</small></div>
          <div><small><Icon name="Database" /> Last verified upload</small>
            <strong>{upload ? "Seal #" + number(upload.seal) : "No reading"}</strong>
            <small>{auditTime(upload?.at)}</small></div>
          <div><small><Icon name="ListChecks" /> Seals checked</small>
            <strong>{number(a?.checked)}</strong>
            <small>{a?.signed == null ? "Signature unknown" : a.signed ? "Signed head" : "Unsigned head"}</small></div>
          <div><small><Icon name="Timer" /> Next verification</small>
            <strong>{a?.running ? "In progress" : auditTime(a?.next_at)}</strong>
            <small>{a?.configured ? "Daily and on restart" : "Local schedule"}</small></div>
        </div>
        <div className="audit-lock">
          <div><b><Icon name="LockKeyhole" /> Retention lock</b>
            <strong>{!a?.configured ? "No reading" : confirmed && !a.job_failed ? "Confirmed at check" : "Unconfirmed"}</strong>
          </div>
          {showEstimate && <div className="audit-track"><i style={{ width: (days / 90) * 100 + "%" }} /></div>}
          <small>{showEstimate
            ? (days > 0 ? "About " + days + " days remaining" : "Target period elapsed") + " based on the 90-day target. R2 does not report the expiry here."
            : "Remaining time unknown. Check the bucket policy before relying on retention."}</small>
        </div>
        <div className="audit-pair"><span>Database guard</span>
          <b>{!a ? "Unknown" : a.guarded ? "Append-only" : "Not confirmed"}</b></div>
        <div className="audit-pair"><span>Last confirmed match</span><b>{auditTime(a?.confirmed_at)}</b></div>
        <div>
          <h2>Comparison history</h2>
          <small>Last six attempts on this server since restart</small>
          {a?.comparisons.length ? a.comparisons.map((row, i) => (
            <div className="audit-row" key={i}>
              <div><b>{auditTime(row.at)}</b><small>Seal #{number(row.seal)} · {number(row.count)} compared</small></div>
              <b className={row.outcome === "mismatch" || row.outcome === "failed" ? "red"
                : row.outcome === "published" || row.outcome === "matched" ? "green" : "amber"}>
                {resultLabel[row.outcome] ?? "Unknown"}
              </b>
            </div>
          )) : <p className="audit-empty">No independent comparison recorded on this server.</p>}
        </div>
        {!!a?.uploads.length && <details>
          <summary>Recent verified uploads ({a.uploads.length})</summary>
          {a.uploads.map(row => <div className="audit-row" key={row.seal}>
            <span>Seal #{number(row.seal)}</span><b>{auditTime(row.at)}</b>
          </div>)}
        </details>}
      </div>
    </dialog>
  );
}
