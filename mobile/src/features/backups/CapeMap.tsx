import React from "react";
import { BackupMap } from "./BackupMap";
import { Metric, Tag, type Nav } from "./Panels";
import { type Summary, age, bytes, day, when, sastDay } from "./model";
import { routes, isCurrent, type Route, type RouteId, type Tone } from "./routes";

const local = "AWS · Cape Town";
const copies = "S3 · Cape Town + Neon · Frankfurt";
const time = (stamp?: number) => stamp ? when(stamp) + " SAST" : "Unconfirmed";
const destinations: Record<RouteId, [string, Route["box"], string, string]> = {
  db: ["RDS · Cape Town", "aws", "Encrypted archive", "S3 · Cape Town"],
  vault: ["RDS · Cape Town", "snap", "Independent copy", "Neon · Frankfurt"],
  media: ["Cloudflare R2 · primary", "aws", "Media archive", copies],
  ops: ["RDS · Cape Town", "aws", "Operations archive", copies],
  billing: ["Lago · Cape Town", "aws", "Active & archived data", copies],
  redis: ["Lago Redis · Cape Town", "aws", "Billing cache archive", copies],
  web: [local, "vault", "Release restore", "Independent web copy"],
  kit: [local, "keys", "Configuration recovery", "Separate key custody"],
};

export function capeState(s: Summary, paused: boolean) {
  const c = s.cape ?? {};
  const valid = (t?: number) => !!t && t > 0 && t <= s.now;
  const fresh = !paused && !!c.at && valid(c.at) && s.now - c.at <= 180;
  const matched = fresh && c.matched === true && c.last_failed === false && valid(c.copy);
  const weekly = fresh && c.restore_failed === false && !!c.restore && valid(c.restore) && s.now - c.restore < 7 * day;
  return { c, fresh, matched, weekly };
}

// A single combined archive has two destinations. A receipt proves readback, not recoverability of each route.
export function capeRoutes(s: Summary, paused: boolean): Route[] {
  const { c, fresh, matched } = capeState(s, paused);
  const [warn, critical] = s.settings.limits.age;
  return routes.map(({ id, title, art }): Route => {
    const [provider, box, target, destination] = destinations[id];
    const independent = id === "web" || id === "kit";
    const at = independent || !c.copy || c.copy > s.now ? undefined : c.copy;
    function classify(): [Tone, string] {
      if (!fresh) return ["unknown", "Last known"];
      if (independent) return (id === "web" ? c.web_verified : c.kit_verified)
        ? ["ok", "Tested"] : ["review", "Unproven"];
      if (c.last_failed) return ["bad", "Failed"];
      if (!matched || !at || (id === "media" && !c.media) ||
          (id === "ops" && !c.ops_backup) || ((id === "db" || id === "vault") && !c.db_backup)) {
        return ["unknown", "Unconfirmed"];
      }
      if (s.now - at >= critical * 3600) return ["bad", "Stale"];
      if (s.now - at >= warn * 3600) return ["review", "Ageing"];
      if (!c.timer) return ["review", "Timer off"];
      return ["saved", "Captured"];
    }
    const [tone, status] = classify();
    return {
      id, title, art, provider, source: provider, box, target, destination, at,
      preview: false, time: independent ? "Drill" : when(at), ago: independent ? "Separate check" : age(at, s.now),
      threshold: independent ? "Separate check" : critical + " hours", tone, status, proof: undefined,
    };
  });
}

type Inputs = { s: Summary; paused: boolean; nav: Nav };
type Detail = RouteId | "database";

function Coverage({ s, nav }: Pick<Inputs, "s" | "nav">) {
  const today = sastDay(s.now);
  const days = Array.from({ length: 14 }, (_, i) => today - 13 + i);
  // The old journal can include legacy provider events. Never use them as Cape Town proof.
  const found = new Set(s.history.filter(e => e.source === "aws" && !e.run && e.result === "passed" &&
    e.occurred <= s.now && (e.kind === "copy" || e.kind === "restore"))
    .map(e => e.kind + sastDay(e.occurred)));
  return <section className="panel pad stack" aria-label="Receipt history">
    <div className="spread wrap"><h2>Backup coverage · 14 days</h2>
      <button className="link" onClick={() => nav.logs({ source: "aws" })}>Backup logs</button></div>
    {(["copy", "restore"] as const).map(kind => <div key={kind}
      style={{ display: "grid", gridTemplateColumns: "75px repeat(14, minmax(0, 1fr))", gap: 4 }}>
      <b>{kind === "copy" ? "Copy" : "Restore"}</b>
      {days.map(d => {
        const seen = found.has(kind + d);
        const label = when(d * day, false) + " SAST · " + (seen ? "Receipt" : "No receipt shown");
        return <span key={d} title={label} aria-label={label} style={{ borderRadius: 4, textAlign: "center",
          color: seen ? "#9bf2d4" : "#b0bac6", background: seen ? "#194c40" : "#29303a", padding: "5px 0" }}>
          {new Date(d * day * 1000).getUTCDate()}</span>;
      })}
    </div>)}
    <small>Green marks recorded passes by SAST date. Grey means no receipt shown.
      {s.history_limited && " History is limited to the latest 750 events."}</small>
  </section>;
}

export function CapeOverview({ s, paused, nav, routes: map, inspect }: Inputs & {
  routes: Route[]; inspect: (id: Detail) => void;
}) {
  const { c, fresh, matched, weekly } = capeState(s, paused);
  const covered = map.filter(isCurrent).length;
  const drill = weekly ? "Current" : fresh && c.restore_failed ? "Failed" : "Check";
  return <div className="stack bm-overview">
    <div className="metrics">
      <Metric title="Current routes" icon="ShieldCheck" value={<>{covered}<span>/ {map.length}</span></>}
        color={covered === map.length ? "green" : "amber"} note="Includes separate drills" onClick={() => nav.category("all")}
        visual={<span className="trend ring blue"><svg viewBox="0 0 70 70" aria-hidden="true">
          <circle cx="35" cy="35" r="29" fill="none" stroke="#333d46" strokeWidth="6" />
          <circle cx="35" cy="35" r="29" fill="none" pathLength="100" stroke="currentColor" strokeWidth="6"
            strokeDasharray={100 * covered / map.length + " 100"} transform="rotate(-90 35 35)" />
        </svg></span>} />
      <Metric title="Archive readbacks" icon="Layers3" value={matched ? bytes(c.bytes) : "Check"}
        note={matched ? "Both copies match" : "Readbacks unconfirmed"} color={matched ? "blue" : "amber"} onClick={nav.points} />
      <Metric title="Weekly restore" icon="History" value={drill} note={time(c.restore)}
        color={weekly ? "green" : "amber"} onClick={nav.points} />
      <Metric title="Daily timer" icon="Timer" value={fresh && c.timer ? "03:15" : "Check"}
        color={fresh && c.timer ? "green" : "amber"} note="Cape Town · SAST" onClick={() => nav.category("all")} />
    </div>
    <div className="bm-workspace">
      <BackupMap cape routes={map} inspect={inspect} />
      <div className="stack">
        <section className="panel pad stack">
          <div className="spread wrap"><h2>Cold recovery</h2>
            <Tag text={fresh && c.railway_verified ? "Tested" : "Unconfirmed"} color={fresh && c.railway_verified ? "green" : "amber"} /></div>
          <b>Railway · Amsterdam</b>
          <p>Manual activation from the Frankfurt copy. The two readbacks check the same encrypted archive.</p>
          <button className="btn" onClick={nav.points}>Inspect recovery points</button>
        </section>
        {!fresh && <div className="banner amber notice" role="alert">Last known evidence only. Refresh the dashboard.</div>}
        {s.alerts.map(a => <button key={a.source} className={"panel pad stack " + (a.severity === "critical" ? "red" : "amber")}
          style={{ textAlign: "left", alignItems: "start", whiteSpace: "normal" }} onClick={() => nav.alert(a)}>
          <b>{a.problem}</b><small>{a.action}</small>
        </button>)}
      </div>
    </div>
    <Coverage s={s} nav={nav} />
  </div>;
}

export function CapePoints({ s, paused, nav }: Inputs) {
  const { c, fresh, matched, weekly } = capeState(s, paused);
  return <div className="stack" style={{ overflow: "auto" }}>
    <section className="panel pad stack">
      <h2>Combined Cape Town archive</h2>
      <div className="spread wrap"><b>{time(c.copy)} · {bytes(c.bytes)}</b>
        <Tag text={matched ? "Readbacks matched" : "Unconfirmed"} color={matched ? "blue" : "amber"} /></div>
      <p>{copies} · {c.media ? c.media.toLocaleString() + " files" : "File count unknown"} · Four databases and billing Redis</p>
      <h2>Isolated restore</h2>
      <div className="spread wrap"><b>{time(c.restore)}</b>
        <Tag text={weekly ? "Weekly drill current" : fresh && c.restore_failed ? "Failed" : "Unconfirmed"}
          color={weekly ? "green" : "amber"} /></div>
      <p>{weekly && matched && c.copy && c.restore && c.restore >= c.copy
        ? "Drill recorded after the copy. Confirm the archive identity before recovering."
        : "Restoration of this exact copy remains unconfirmed."}</p>
      <p>Only the latest observation is shown. Older receipts in the logs do not guarantee that a copy is still available.</p>
    </section>
    <Coverage s={s} nav={nav} />
  </div>;
}

export function CapeDetails({ id, routes: map, s, paused, nav }: Inputs & { id: Detail; routes: Route[] }) {
  const { c, fresh } = capeState(s, paused);
  return <>
    {map.filter(r => id === "database" ? r.id === "db" || r.id === "vault" : r.id === id).map(r =>
      <section key={r.id} className="panel pad stack">
        <b>{r.source} → {r.destination}</b>
        <div className="spread wrap"><span>{r.target}</span>
          <Tag text={r.status} color={r.tone === "ok" ? "green" : r.tone === "saved" ? "blue" : "amber"} /></div>
        {r.id === "kit" || r.id === "web" ? <p>Independent drill. The archive timestamp does not establish this check.</p>
          : <p>Combined archive · {time(r.at)} · {bytes(c.bytes)}<br />
            {r.id === "media" && !!c.media && <>{c.media.toLocaleString()} archived files<br /></>}
            Warning at {s.settings.limits.age[0]} hours · Critical at {r.threshold}</p>}
      </section>)}
    <p>{fresh ? "Observed" : "Last known evidence only"} · {time(c.at)}</p>
    <button className="btn" onClick={nav.points}>Recovery points</button>
    <button className="link" onClick={() => nav.logs({ source: "aws" })}>Backup logs</button>
  </>;
}
