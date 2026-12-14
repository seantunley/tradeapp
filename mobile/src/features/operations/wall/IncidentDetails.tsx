import React, { useState } from "react";
import { formatDateTime, parseTime, type Issue } from "../model";
import { runbookFor } from "../noc/runbooks";
import { count, ms, names, type Wall } from "./readings";
import { Dot, type Open } from "./parts";
import { Icon } from "./Icon";
import { Jump, Links, Note, Readouts, Part, type DetailProps } from "./sections";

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
  const i = f.issues.find((q) => q.key === id.slice(id.indexOf(":") + 1));
  if (id === "list" || !i) {
    const recent = f.incidents.filter((q) => q.resolved_at);
    return (
      <>
        {id !== "list" && (
          <Note tone="amber">
            This incident is no longer in the current reading. Check its record before assuming recovery.
          </Note>
        )}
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
  const related = w.sameServer(i);
  const guide = runbookFor(i.service);
  const api = i.service === "api";
  const checks = api
    ? w.affected
    : w.rows.filter((r) => ["trust_report", "photos"].includes(r.key) && i.service === "storage");
  const provider = i.service.startsWith("provider:") ? i.service.slice(9) : null;
  const relevant = w.providers.filter(
    (r) => r.key === provider || (api && ["failed", "degraded"].includes(r.status ?? "")),
  );
  const status = i.acknowledged ? "Acknowledged" : i.incidentId ? "Open" : "Live observation";
  return (
    <>
      <p className="lede">{i.message}</p>
      <small>
        {i.severity} · {status} · {i.instance || "Current server"}
      </small>
      {id.startsWith("ack:") ? (
        <Ack key={i.key} issue={i} actions={actions} w={w} open={open} />
      ) : id.startsWith("guide:") ? (
        <Part title={guide?.title || "Runbook"}>
          {guide?.steps.map((s, index) => (
            <p key={s}>
              {index + 1}. {s}
            </p>
          ))}
          <button className="primary quiet" onClick={() => void actions.onExit("runbooks")}>
            Open runbooks
          </button>
        </Part>
      ) : (
        <>
          {!related && (
            <Note tone="amber">This incident belongs to another server. Current local timings are excluded.</Note>
          )}
          {related && api && (
            <Readouts
              rows={[
                ["API p95 · 1 min", ms(w.rt), w.latency],
                ["5xx · 5 min", count(w.e)],
                ["Affected flows", count(w.affected.length)],
              ]}
            />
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
          {related && (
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
                    tone={r.status === "failed" ? "red" : "amber"}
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
                <Jump
                  id={
                    api
                      ? "api"
                      : i.service.startsWith("database")
                        ? "database"
                        : w.node(i.service)
                          ? "node:" + i.service
                          : "services"
                  }
                  title={api ? "API traffic" : "Service evidence"}
                  open={open}
                  icon="ChartSpline"
                />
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
                  [stored.notified_at, "Alert delivered"],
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
