import React, { useState } from "react";
import { formatDateTime, incidentAge, isWebRecovery, parseTime, type Issue } from "../model";
import { runbookFor, runbookViews } from "../noc/runbooks";
import { diagnosis, jobLabel } from "./diagnosis";
import { colour, count, jobFailed, ms, names, type Wall } from "./readings";
import { Dot, type Open } from "./parts";
import { Icon } from "./Icon";
import { Jump, Links, Note, Readouts, Steps, Part, type DetailProps } from "./sections";

function Ack({
  w,
  issue: i,
  actions,
  open,
}: {
  w: Wall;
  issue: Issue;
  open: Open;
  actions: DetailProps["actions"];
}) {
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<"ok" | "failed" | null>(null);
  const blocked = !w.live || !w.frame.operator || !i.incidentId || i.acknowledged;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!i.incidentId || blocked || w.busy || sending || note.trim().length < 3 || note.trim().length > 500)
      return;
    setSending(true);
    setResult(null);
    try {
      setResult((await actions.onAcknowledge(i.incidentId, note)) ? "ok" : "failed");
    } catch {
      setResult("failed");
    } finally {
      setSending(false);
    }
  };
  if (result === "ok" || i.acknowledged)
    return (
      <>
        <Note tone="green">
          Acknowledgement recorded. The incident stays open until the collector confirms recovery.
        </Note>
        <button className="primary quiet" onClick={() => open("issue:" + i.key)}>
          View incident
        </button>
      </>
    );
  return (
    <form onSubmit={submit}>
      <label htmlFor="noc-note">Operator note</label>
      <textarea
        id="noc-note"
        value={note}
        rows={4}
        maxLength={500}
        required
        minLength={3}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Who is investigating, what is being checked and when to expect an update"
      />
      <small>3–500 characters · Acknowledgement leaves the incident open.</small>
      {result === "failed" && (
        <Note tone="red">
          {actions.notice?.tone === "error"
            ? actions.notice.text
            : "Could not confirm acknowledgement. Refresh and check the current incident."}
        </Note>
      )}
      {blocked && <Note tone="amber">A fresh reading, operator access and an open incident are required.</Note>}
      <button className="primary" disabled={blocked || sending || w.busy || note.trim().length < 3}>
        <Icon name="Check" />
        {sending ? "Saving…" : "Acknowledge"}
      </button>
    </form>
  );
}
export function IncidentDetails(props: DetailProps) {
  const { w, open, id, actions } = props;
  const { frame: f } = w;
  const key = id.slice(id.indexOf(":") + 1);
  const i = f.issues.find((q) => q.key === key);
  if (id === "list" || !i) {
    const recent = f.incidents.filter((q) => q.resolved_at);
    const resolved = w.live && f.store === "available" ? recent.find(row => row.id === key) : undefined;
    return (
      <>
        {id !== "list" && (resolved ? (
          <Note tone="green">
            The collector closed this incident at {formatDateTime(parseTime(resolved.resolved_at))} SAST.
            Check the affected workflow for a successful request since then.
          </Note>
        ) : (
          <Note tone="amber">
            This incident is no longer in the current reading. Check its record before assuming recovery.
          </Note>
        ))}
        <p>
          {f.open} recorded open · {f.issues.filter((row) => !row.incidentId).length} live observations outside
          the records shown here
        </p>
        {f.store !== "available" && <Note>{w.status.find((s) => s.id === "store")?.detail}</Note>}
        {f.issues.length > 0 && (
          <Links>
            {f.issues.map((item) => (
              <Jump
                key={item.key}
                open={open}
                id={"issue:" + item.key}
                title={item.severity + " · " + item.title}
                detail={
                  (item.incidentId ? (item.acknowledged ? "Acknowledged" : "Open") : "Observation") +
                  " · " +
                  (item.instance || "Current server")
                }
                tone={w.live ? "red" : "grey"}
                icon="BellRing"
              />
            ))}
          </Links>
        )}
        {recent.length > 0 && (
          <Part title="Recent resolutions · SAST">
            {recent.slice(0, 6).map((row) => (
              <p key={row.id}>
                {formatDateTime(parseTime(row.resolved_at))} · {row.message}
              </p>
            ))}
          </Part>
        )}
        <button className="primary quiet" onClick={() => void actions.onExit("incidents")}>
          Full incident history
        </button>
      </>
    );
  }
  const ack = f.operator && !!i.incidentId && !i.acknowledged && w.live;
  const stored = f.incidents.find((x) => x.id === i.incidentId);
  const sharedWeb = isWebRecovery(i.service);
  const related = sharedWeb || (!i.handedOver && w.sameServer(i));
  const jobReading = i.jobId && (related || i.handedOver) ? f.jobs.find(job => job.id === i.jobId) : undefined;
  const guide = runbookFor(i.service);
  const view = guide.view === "security" ? null : guide.view;
  const api = i.service === "api";
  const failedJobs = related && i.service === "background_jobs"
    ? f.jobs.filter(job => (!i.jobId || job.id === i.jobId) && jobFailed(job))
    : [];
  // The store projects the outbox next_attempt under the legacy last_attempt field.
  const retry = i.alert === "retrying" ? parseTime(stored?.last_attempt) : null;
  const checks = api
    ? w.affected
    : w.rows.filter((r) => (["trust_report", "photos"].includes(r.key) && guide.id === "storage") ||
      (i.service === "authentication" && r.key === "sign_in"));
  const provider = i.service.startsWith("provider:") ? i.service.slice(9) : null;
  const relevant = w.providers.filter(
    (r) => r.key === provider || (api && ["failed", "degraded"].includes(r.status ?? "")),
  );
  const destination = provider ? "flow:" + provider : i.service === "background_jobs" ? "jobs"
    : i.service === "database_tls" ? "tls" : i.service.startsWith("database") ? "database"
    : api ? "api" : w.node(i.service) ? "node:" + i.service : "services";
  const recovery = i.jobState === "historical" || (api && i.handedOver) ? "Previous server" : i.jobState === "pending" ? "Recovery unconfirmed" : "";
  const status = [recovery, i.acknowledged ? "Acknowledged" : ""].filter(Boolean).join(" · ")
    || (i.incidentId ? "Open" : "Live observation");
  return (
    <>
      <p className="lede">{i.message}</p>
      {actions.onBackups && /^(provider:)?(backup_|backups$)/.test(i.service) && (
        <button className="primary quiet" onClick={() => void actions.onBackups?.()}>Open backup diagnostics</button>
      )}
      <small>
        {i.severity} · {status} · {i.instance || "Current server"}
      </small>
      {id.startsWith("ack:") ? (
        <Ack key={i.key} issue={i} actions={actions} w={w} open={open} />
      ) : id.startsWith("guide:") ? (
        <Part title={guide.title}>
          {!related && <Note tone="amber">Use the named server’s records. Local readings belong to a different server.</Note>}
          {guide.steps.map((s, index) => (
            <p key={s}>
              {index + 1}. {s}
            </p>
          ))}
          {related && view && <button className="primary quiet" onClick={() => void actions.onExit(view)}>
            Open {runbookViews[view]}
          </button>}
          <button className="primary quiet" onClick={() => open("issue:" + i.key)}>Return to incident</button>
        </Part>
      ) : (
        <>
          {i.jobId ? (
            <Note>
              {i.jobState === "historical" ? "This record belongs to a stopped server. Check the replacement’s last successful run."
                : i.jobState === "pending" ? "Recovery needs two consecutive healthy readings for this job."
                : i.jobId === "billing" ? "Check the Billing NOC for pending or rejected charges. Compare the sync time with Lago’s API logs before retrying."
                : "Check this job’s latest error and next scheduled run in the job list."}
            </Note>
          ) : related && <Steps plan={diagnosis(i.service, w)} />}
          {jobReading && <Readouts rows={[
            ["Current server · " + jobLabel(jobReading.id), jobReading.health ?? "Unknown"],
            ["Last success · SAST", formatDateTime(parseTime(jobReading.last_success))],
            ["Next check · SAST", formatDateTime(parseTime(jobReading.next_run))],
          ]} />}
          {stored && (
            <>
              <Readouts rows={[
                ["Open at reading", incidentAge(i.openedAt, f.at)],
                ["Latest alert", i.alert ?? "—", i.alert === "failed" ? "red" : i.alert === "sent" ? "blue" : "amber"],
                ["Last seen · SAST", formatDateTime(parseTime(stored.last_seen))],
              ]} />
              {i.alert === "failed" && <Note tone="red">Retries stopped. Contact the on-call operator directly and inspect the alert outbox.</Note>}
              {i.alert === "retrying" && <Note tone="amber">Send pending. {retry != null
                ? "Retry scheduled for " + formatDateTime(retry) + " SAST. Check the outbox after this time."
                : "Check the alert outbox for the next attempt."}</Note>}
              {i.alert === "sent" && <Note>Send recorded. Confirm receipt with the on-call operator.</Note>}
              {i.alert === "not sent" && <Note tone="amber">No send recorded. Check alert settings and the outbox before assuming someone was notified.</Note>}
              {i.alert && i.alert !== "sent" && <Jump id="alert" title="Check alert delivery" icon="BellRing" open={open} />}
              {i.handedOver && <Note tone="amber">{sharedWeb
                ? "A previous server reported this. Check the shared receipts in Backup diagnostics."
                : "Server handover recorded. Check the replacement server for a fresh reading."}</Note>}
            </>
          )}
          {!related && (
            <Note tone="amber">This incident belongs to another server. Current local timings are excluded.</Note>
          )}
          {related && api && (
            <Readouts
              rows={[
                ["1 min p95 / limit", ms(w.rt) + " / " + ms(w.limit), w.latency],
                ["5xx / calls · 5 min", count(w.e) + " / " + count(w.n)],
                ["Affected flows", count(w.affected.length)],
              ]}
            />
          )}
          {related && i.service === "database" && (
            <Readouts rows={[
              ["Last probe", f.db?.status ?? "—", w.dbTone],
              ["Response", ms(w.dbMs), w.dbTone],
              ["Server limit", ms(f.limits?.db_latency_ms)],
            ]} />
          )}
          {failedJobs.length > 0 && (
            <Part title={"Failed or stopped jobs · " + count(failedJobs.length)}>
              {failedJobs.slice(0, 5).map((job) => (
                <p key={job.id}>
                  <b>{jobLabel(job.id)}</b> · {job.status === "stopped" ? "Stopped" : "Failed"} · Backlog {count(job.backlog)}
                  <br />Last success {formatDateTime(parseTime(job.last_success))} · Next run {formatDateTime(parseTime(job.next_run))} SAST
                </p>
              ))}
              {failedJobs.length > 5 && <small>Showing the first five jobs.</small>}
            </Part>
          )}
          <div className="actionbar">
            {ack && (
              <button className="primary" disabled={w.busy} onClick={() => open("ack:" + i.key)}>
                <Icon name="ClipboardCheck" />
                Acknowledge
              </button>
            )}
            <button className="primary quiet" onClick={() => open("guide:" + i.key)}>
              <Icon name="BookOpen" />
              Runbook
            </button>
          </div>
          {i.acknowledged && (
            <Note tone="blue">
              {i.acknowledgedBy || "Operator"} · {i.acknowledgedNote || "Acknowledged"}
            </Note>
          )}
          {i.unconfirmedSince != null && (
            <Note tone="amber">
              Recovery has not been confirmed since {formatDateTime(i.unconfirmedSince)} SAST.
            </Note>
          )}
          {related && !sharedWeb && (
            <Part title="Compare the evidence">
              <Links>
                {checks.map((r) => (
                  <Jump
                    key={r.key}
                    id={"wf:" + r.key}
                    title={names[r.key] || r.key}
                    open={open}
                    detail={r.requests + " samples · " + r.server_errors + " failed · " + ms(r.p95_ms) + " p95"}
                    icon="FileText"
                    tone={colour(r.status)}
                  />
                ))}
                {relevant.map((r) => (
                  <Jump
                    key={r.key}
                    id={"flow:" + r.key}
                    open={open}
                    title={r.key}
                    icon="Waypoints"
                    detail={
                      count(r.requests) + " calls · " + count(r.failures) + " failed · " + ms(r.p95_ms) + " p95"
                    }
                  />
                ))}
                {(!provider || !relevant.length) && <Jump id={destination}
                  title={api ? "API traffic" : provider ? "Check " + provider :
                    destination === "jobs" ? "Inspect scheduled jobs" : "Service evidence"}
                  open={open} icon="ChartSpline" />}
              </Links>
              <Note tone="amber">
                The readings cover different time windows. A slowdown alone cannot confirm the cause of a failure.
              </Note>
            </Part>
          )}
          {stored && (
            <Part title="Incident timeline · SAST">
              <div className="steps">
                {[
                  [stored.last_seen, "Last seen"],
                  [stored.acknowledged_at, "Acknowledged"],
                  [stored.notified_at, "Alert sent"],
                  [stored.handed_over_at, "Server handover"],
                  [stored.unconfirmed_since, "Recovery unconfirmed"],
                  [stored.opened_at, "Incident opened"],
                ]
                  .filter((row) => row[0])
                  .sort((a, b) => Date.parse(b[0]!) - Date.parse(a[0]!))
                  .map(([at, title]) => (
                    <div className="step" key={title}>
                      <Dot tone="blue" />
                      <div>
                        <b>{title}</b>
                      </div>
                      <time>{formatDateTime(parseTime(at))}</time>
                    </div>
                  ))}
              </div>
            </Part>
          )}
          <button className="primary quiet" onClick={() => open("list")}>
            All incidents
          </button>
        </>
      )}
    </>
  );
}
