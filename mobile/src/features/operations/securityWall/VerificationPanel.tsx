import React, { useEffect, useRef, useState } from "react";
import { Icon } from "../wall/Icon";
import { clock, type Dataset } from "./model";

const names: Record<string, string> = {
  login: "Sign in", forgot_password: "Password reset", onboarding: "Start application",
  access_request: "Access requests and application submissions", public_valuation: "Public valuation",
  support_request: "Sign-in assistance",
};

export function VerificationPanel({ d, paused, stale }: { d: Dataset; paused: boolean; stale: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && ref.current && !ref.current.open) ref.current.showModal();
  }, [open]);
  const sample = d.current?.verification;
  const rows = Object.entries(sample?.forms ?? {});
  const total = (...fields: string[]) => rows.reduce((sum, [, row]) =>
    fields.reduce((n, key) => n + (row[key] ?? 0), sum), 0);
  const failures = total("load", "widget", "timeout");
  const blocked = total("invalid", "mismatch", "rejected");
  const outages = total("unavailable");
  const problems = failures + blocked + outages;
  const status = paused ? "Paused" : stale ? "Stale" : !sample ? "Unavailable" : problems ?
    problems + (problems === 1 ? " failure" : " failures") : total("verified") ? total("verified") + " passed" : "No activity";
  const tone = paused || stale || !sample ? "grey" : outages ? "red" : problems ? "amber" : total("verified") ? "green" : "grey";
  return <>
    <button className={"flag " + tone} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Icon name="ShieldCheck" /><span><small>Turnstile</small><b>{status}</b></span>
    </button>
    {open && <dialog ref={ref} aria-label="Turnstile verification" onClose={() => setOpen(false)}>
      <div className="insHead">
        <span className="eyebrow">Security NOC · Verification</span>
        <button className="tbtn" aria-label="Close verification" onClick={() => setOpen(false)}><Icon name="X" /></button>
      </div>
      <div className="inside audit-pane">
        <div className="dtitle"><h1>Turnstile</h1><b role="status" className={"audit-pill " + tone}>{status}</b></div>
        {sample && <>
          <p className="lede">Last 15 minutes on this API process, {clock(sample.since, false)} – {clock(d.end, false)}.
            Counts are attempts. Browser reports are unverified and may be lost offline.</p>
          <div className="audit-grid">
            <div><small>Browser failures</small><h2>{failures}</h2><small>{total("recovered")} recovered · {total("exhausted")} reached retry limit</small></div>
            <div><small>Server checks</small><h2>{total("verified")} passed</h2><small>{blocked} refused · {outages} unavailable</small></div>
          </div>
          {rows.map(([key, row]) => <details key={key} open={!!row.last}>
            <summary>{names[key] ?? key}{row.last ? " · Last failure " + clock(row.last, false) : ""}</summary>
            {key !== "public_valuation" && <>
              <p>Browser · {row.load ?? 0} load errors · {row.widget ?? 0} challenge errors · {row.timeout ?? 0} timeouts</p>
              <p>Retries · {row.retry ?? 0} automatic · {row.manual ?? 0} manual · {row.recovered ?? 0} recovered · {row.exhausted ?? 0} exhausted</p>
            </>}
            <p>Server · {row.verified ?? 0} passed · {row.invalid ?? 0} missing or invalid · {row.rejected ?? 0} rejected · {row.mismatch ?? 0} mismatches · {row.unavailable ?? 0} unavailable</p>
          </details>)}
          <p className="lede">For repeated load failures, check script delivery. For mismatches, confirm the form action and allowed hostnames. For outages, check verification service availability and configuration.</p>
        </>}
      </div>
    </dialog>}
  </>;
}
