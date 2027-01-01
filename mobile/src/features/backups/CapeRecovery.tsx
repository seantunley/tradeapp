import React from "react";
import { type Summary, bytes, when } from "./model";
import { lastCapeReceipts } from "./capeReceipts";

export type CapeReport = {
  at?: number; copy?: number; restore?: number; bytes?: number; media?: number;
  timer?: boolean; matched?: boolean; restore_failed?: boolean; last_failed?: boolean;
  db_backup?: boolean; ops_backup?: boolean; web_verified?: boolean; kit_verified?: boolean; railway_verified?: boolean;
};

export function CapeRecovery({ s, paused }: { s: Summary; paused: boolean }) {
  const c = s.cape ?? {};
  const last = lastCapeReceipts(s);
  const fresh = !paused && !!c.at && s.now >= c.at && s.now - c.at <= 180;
  const matched = fresh && c.matched && c.copy && c.copy <= s.now && !c.last_failed;
  const recent = c.restore && s.now >= c.restore && s.now - c.restore < 7 * 86400;
  const time = (v?: number) => v ? when(v) + " SAST" : "Unconfirmed";
  const rows = [
    ["Application and operations", "AWS RDS · Cape Town", "Two PostgreSQL 18 databases · daily archive"],
    ["Photos and documents", "Cloudflare R2 · primary", last.media != null ? last.media.toLocaleString() + " files in the last archive" : "No file count"],
    ["Test billing", "Lago · Cape Town", "Active and archived databases, billing Redis"],
    ["Encrypted copy", "S3 · Cape Town", last.previousCopy ? "Last pass · " + time(last.copy) :
      last.copy ? time(last.copy) + (last.bytes != null ? " · " + bytes(last.bytes) : "") : "Awaiting readback"],
    ["Independent copy", "Neon · Frankfurt", matched ? "Both readbacks matched" : "Readback unconfirmed"],
    ["Isolated restore", (last.previousRestore ? "Last pass · " : "") + time(last.restore), !fresh ? "Unconfirmed" : c.restore_failed ? "Drill failed" :
      !recent ? "No verified drill in seven days" : matched && c.copy && c.restore && c.restore >= c.copy ?
        "Weekly drill current · recorded after this copy" : "Weekly drill current · latest copy unconfirmed"],
    ["Web frontend", "Cape Town", fresh && c.web_verified ? "Release restore verified" : "Release restore unconfirmed"],
    ["Configuration and keys", "Independent custody", fresh && c.kit_verified ? "Drill verified" : "Drill unconfirmed"],
    ["Cold recovery", "Railway · Amsterdam", fresh && c.railway_verified ?
      "Drill verified · manual activation" : "Drill unconfirmed · manual activation"],
  ];
  return <div className="stack" style={{ overflow: "auto", paddingBottom: 16 }}>
    <div className="panel pad stack">
      <div className="spread wrap"><h2>Cape Town development</h2>
        <b>{!fresh ? "Stale or missing evidence" : c.timer ? "Daily at 03:15 SAST" : "Timer unavailable"}</b></div>
      <p>Last observation {time(c.at)} · Recovery requires an operator. Both readbacks check the archive bytes. A separate drill checks restoration.</p>
      {rows.map(([name, location, detail]) => <div key={name} className="spread wrap" style={{ gap: 12, borderTop: "1px solid #8093a53d", padding: "12px 0" }}>
        <b style={{ flex: "1 1 160px" }}>{name}</b><span style={{ flex: "1 1 175px" }}>{location}</span>
        <span style={{ flex: "1.4 1 205px" }}>{detail}</span>
      </div>)}
    </div>
    {s.alerts.map(a => <div key={a.source} className={"banner notice " + (a.severity === "critical" ? "red" : "amber")}>
      <b>{a.problem}</b><span>{a.action}</span></div>)}
  </div>;
}
