import React, { useState } from "react";
import { Icon, type Glyph } from "../operations/wall/Icon";
import {
  type Summary,
  type Filters,
  type Alert,
  type Log,
  type Series,
  age,
  when,
  labels,
  kinds,
  colors,
  providers,
  bytes,
  systems,
  coverageSystems,
  statusSystems,
  evidence,
  sourceKey,
  trail,
  access,
} from "./model";
import { attentionFinding, type overviewProgress } from "./overview";

export type Nav = {
  logs: (f?: Filters) => void;
  inspect: (id: string) => void;
  category: (id: string) => void;
  points: () => void;
  alert: (a: Alert) => void;
};
export function Tag({ text, color = "grey" }: { text: string; color?: string }) {
  return (
    <span className={"tag " + color}>
      <i className={"dot " + color} />
      {text}
    </span>
  );
}
export function Facts({ pairs }: { pairs: [string, React.ReactNode][] }) {
  return (
    <div>
      {pairs.map(([k, v]) => (
        <div className="spread labelled" key={k}>
          <span>{k}</span>
          <b>{v ?? "—"}</b>
        </div>
      ))}
    </div>
  );
}
function Metric({
  title,
  icon,
  note,
  color,
  value,
  visual,
  onClick,
}: {
  title: string;
  icon: Glyph;
  note: string;
  color: string;
  value: React.ReactNode;
  visual?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button className="metric" onClick={onClick}>
      <span className={"label " + color}>
        <span className={"ink " + color}>
          <Icon name={icon} />
        </span>
        {title}
      </span>
      <span className="value">{value}</span>
      <small>{note}</small>
      {visual}
    </button>
  );
}
function Spark({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  return (
    <span className={"trend " + color}>
      {values
        .slice(-12)
        .reverse()
        .map((v, i) => (
          <i key={i} className="bar" style={{ height: (v / max) * 100 + "%" }} />
        ))}
    </span>
  );
}
export function Metrics({ s, nav, progress }: { s: Summary; nav: Nav; progress: ReturnType<typeof overviewProgress> }) {
  const { count, total, percent, note, color } = progress;
  const vault = s.sources.vault,
    r = vault?.data.recovery,
    eff = r?.efficiency;
  const verified = vault?.fresh && r?.point && r.restored;
  const tests = s.history.filter(
    (e) => e.source === "aws" && ["verify", "restore"].includes(e.kind) && e.result !== "started",
  );
  const last = tests[0];
  const savings = eff && eff.logical_bytes > 0 ? 100 * (1 - eff.unique_bytes / eff.logical_bytes) : null;
  const time = verified ? new Date((r!.point! + 7200) * 1000).toISOString().slice(11, 16) : "—";
  return (
    <div className="metrics">
      <Metric
        title="Current backups"
        icon="ShieldCheck"
        value={
          <>
            {count}
            <span>/ {total}</span>
          </>
        }
        note={note}
        color={color}
        onClick={() => nav.category("all")}
        visual={
          <span className={"trend ring " + color}>
            <svg viewBox="0 0 70 70">
              <circle cx="35" cy="35" r="29" fill="none" stroke="#333d46" strokeWidth="6" strokeDasharray="8.7 1.43" />
              <circle
                cx="35"
                cy="35"
                r="29"
                fill="none"
                pathLength="100"
                stroke="currentColor"
                transform="rotate(-90 35 35)"
                strokeWidth="6"
                strokeDasharray={percent + " 100"}
              />
            </svg>
            <Icon name="ListChecks" />
          </span>
        }
      />
      <Metric
        title="Last verified point"
        icon="History"
        value={
          <>
            {time}
            <span>SAST</span>
          </>
        }
        note={verified ? "TradeApp · " + age(r?.point, s.now) : "Awaiting current proof"}
        color="blue"
        onClick={nav.points}
        visual={
          <Spark
            values={s.history
              .filter((e) => e.kind === "copy" && e.result === "passed")
              .map((e) => e.detail.duration ?? 0)}
            color="blue"
          />
        }
      />
      <Metric
        title="Restore test"
        icon="Timer"
        value={
          <>
            {last?.detail.duration ?? "—"}
            <span>sec</span>
          </>
        }
        note={
          last?.result === "passed"
            ? (last.detail.tables ?? "—") + " tables · " + (last.detail.objects ?? "—") + " files"
            : (last?.result ?? "No result yet")
        }
        color="violet"
        onClick={() => nav.logs(last ? { run: last.run } : { source: "aws" })}
        visual={<Spark values={tests.map((e) => e.detail.duration ?? 0)} color="violet" />}
      />
      <Metric
        title="Deduplication savings"
        icon="Layers3"
        value={
          <>
            {vault?.fresh && savings != null ? savings.toFixed(1) : "—"}
            <span>%</span>
          </>
        }
        note={
          eff && vault?.fresh
            ? bytes(eff.logical_bytes - eff.unique_bytes) + " before compression"
            : "Awaiting vault scan"
        }
        color="green"
        onClick={() => nav.category("aws")}
      />
    </div>
  );
}

export function Coverage({ s, nav }: { s: Summary; nav: Nav }) {
  const [days, set] = useState(14);
  return (
    <section className="panel coverage">
      <div className="head">
        <h2>Backup coverage</h2>
        <div className="segment">
          {[14, 30].map((n) => (
            <button key={n} onClick={() => set(n)} className={days === n ? "active" : ""}>
              {n} days
            </button>
          ))}
        </div>
      </div>
      <div className="cover th">
        <span>Workload</span>
        <span>Latest point</span>
        <span>
          {when(s.now - (days - 1) * 86400, false)} – {when(s.now, false)}
        </span>
        <span>State</span>
        <i />
      </div>
      {coverageSystems.map((w) => {
        const row = evidence(s, w.id);
        return (
          <div className="cover tr" key={w.id}>
            <button className="itemname" onClick={() => nav.inspect(w.id)}>
              <span className={"glyph " + w.color}>
                <Icon name={w.icon} />
              </span>
              <span>
                <strong>{w.title}</strong>
                <small>{w.info}</small>
              </span>
            </button>
            <div className="when">
              {when(row.at)}
              <small>{row.label === "No backups" ? "0 snapshots" : age(row.at, s.now)}</small>
            </div>
            <div className={"track " + (days === 30 ? "long" : "")}>
              {trail(s, w.id, days).map(({ color, entry, at }) => {
                const title =
                  w.title +
                  " · " +
                  when(at, false) +
                  " · " +
                  (entry ? kinds[entry.kind] + " " + entry.result : "No recorded event");
                return (
                  <button
                    key={at}
                    className={color}
                    aria-label={title}
                    title={title}
                    onClick={() => (entry ? nav.logs({ run: entry.run }) : nav.inspect(w.id))}
                  />
                );
              })}
            </div>
            <button onClick={() => nav.inspect(w.id)}>
              <Tag text={row.label} color={row.color} />
            </button>
            <button className="chev" aria-label={"Inspect " + w.title} onClick={() => nav.inspect(w.id)}>
              ›
            </button>
          </div>
        );
      })}
      <div className="fine spread">
        <div className="legend">
          {Object.entries({
            green: "Restored",
            blue: "Captured",
            violet: "Retried",
            red: "Failed",
            amber: "Started",
            grey: "No record",
          }).map(([color, t]) => (
            <span key={color}>
              <i className={"key " + color} />
              {t}
            </span>
          ))}
        </div>
        <button className="link" onClick={() => nav.category("all")}>
          All statuses
        </button>
      </div>
    </section>
  );
}

export function Attention({ s, nav, viewFindings }: { s: Summary; nav: Nav; viewFindings?: () => void }) {
  const item = attentionFinding(s.alerts);
  if (!item)
    return (
      <section className="panel attention">
        <h2>No open findings</h2>
        <p>Check recovery evidence before a failover.</p>
        <button className="btn" onClick={nav.points}>
          Recovery points
        </button>
      </section>
    );
  const row = s.sources[item.source];
  return (
    <section className="panel attention">
      <div className="spread">
        <div className={"eyebrow " + (colors[item.severity] ?? "amber")}>
          <Icon name="TriangleAlert" />
          {item.ack ? "Acknowledged" : "Needs attention"}
        </div>
        <Tag text={item.severity} color={colors[item.severity]} />
      </div>
      <div>
        <h2>{labels[item.source] ?? item.source}</h2>
        <p className="desc">{item.problem}</p>
      </div>
      <Facts
        pairs={[
          ["Last check", when(row?.at)],
          ["Last successful check", when(row?.success)],
          ["Open findings", viewFindings ? (
            <button className="link" onClick={viewFindings}>View findings ({s.alerts.length})</button>
          ) : s.alerts.length],
        ]}
      />
      <div className="callout">
        <b>Recommended action</b>
        {item.action}
      </div>
      <div className="alertgroup">
        <button className="btn warnbtn" onClick={() => nav.alert(item)}>
          <Icon name="FileSearch" />
          Investigate
        </button>
        <button className="btn" onClick={() => nav.logs(item.id ? { run: item.id } : { source: item.source })}>
          <Icon name="FileText" />
          View logs
        </button>
      </div>
    </section>
  );
}
export function Feed({ s, open, nav }: { s: Summary; open: (e: Log) => void; nav: Nav }) {
  return (
    <section className="panel feed">
      <div className="head">
        <h2>Backup logs</h2>
        <button className="link" onClick={() => nav.logs()}>
          All logs
        </button>
      </div>
      {s.feed.slice(0, 4).map((e) => (
        <button key={e.seq} className="logline" onClick={() => open(e)}>
          <span className={"glyph " + (colors[e.result] ?? "grey")}>
            <Icon name={e.result === "failed" ? "CircleAlert" : "FileText"} />
          </span>
          <span>
            <strong>
              {kinds[e.kind]} · {e.result}
            </strong>
            <small>
              {labels[e.source] ?? e.source} · {e.run.slice(0, 10)}
            </small>
          </span>
          <time>{when(e.occurred)}</time>
        </button>
      ))}
      {!s.feed.length && <p className="pad">No events received yet.</p>}
    </section>
  );
}
const modes = ["Storage", "Transfer", "Requests"] as const;
export function Chart({ s, nav }: { s: Summary; nav: Nav }) {
  const [mode, set] = useState<number>(0),
    [stamp, select] = useState(0);
  const row = s.sources[mode ? "requests" : "storage"],
    d = row?.data;
  const a: Series = (mode === 0 ? d?.BucketSizeBytes : mode === 1 ? d?.BytesUploaded : d?.AllRequests) ?? [];
  const b: Series = (mode === 0 ? [] : mode === 1 ? d?.BytesDownloaded : d?.["5xxErrors"]) ?? [];
  const period = mode === 0 ? 86400 : 300;
  const available = [...a, ...b].map((x) => x[0]);
  const end = Math.max(...available);
  const times = available.length
    ? Array.from({ length: mode === 0 ? 14 : 24 }, (_, i) => end - ((mode === 0 ? 13 : 23) - i) * period)
    : [];
  const max = Math.max(...[...a, ...b].map((x) => x[1]), 1),
    t = times.includes(stamp) ? stamp : times[times.length - 1];
  const val = (series: Series, at: number) => series.find(([k]) => k === at)?.[1];
  const format = (n?: number) => (mode === 2 ? (n?.toLocaleString() ?? "—") : bytes(n));
  const title = ["Standard storage", "Uploaded", "Requests"][mode];
  return (
    <section className="panel">
      <div className="head wrap">
        <h2>AWS CloudWatch</h2>
        <div className="segment">
          {modes.map((m, i) => (
            <button
              key={m}
              className={mode === i ? "active" : ""}
              onClick={() => {
                set(i);
                select(0);
              }}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      {times.length ? (
        <>
          <div className="chart">
            <div className="spread wrap">
              <div className="chartval">
                {format(val(a, t))}
                <span>{title} · Cape Town</span>
              </div>
              <small>
                {!row?.fresh ? "Last known · " : ""}
                {when(t)} SAST
              </small>
            </div>
            <div className="daybars">
              {mode === 0 && (
                <svg viewBox="0 0 600 124" preserveAspectRatio="none" aria-hidden="true">
                  {times.map((at, i) => {
                    const v = val(a, at),
                      p = val(a, times[i - 1]);
                    if (v == null) return null;
                    const x = (600 * (i + 0.5)) / times.length,
                      y = 120 - (115 * v) / max;
                    return (
                      <g key={at}>
                        {p != null && (
                          <line
                            x1={x - 600 / times.length}
                            x2={x}
                            y1={120 - (115 * p) / max}
                            y2={y}
                            stroke="#88e9b0"
                            strokeWidth={2}
                            vectorEffect="non-scaling-stroke"
                          />
                        )}
                        <circle cx={x} cy={y} r="2.5" fill="#88e9b0" />
                      </g>
                    );
                  })}
                </svg>
              )}
              {times.map((at) => (
                <button
                  key={at}
                  onClick={() => select(at)}
                  title={when(at) + " · " + format(val(a, at))}
                  aria-label={title + " " + when(at) + " " + format(val(a, at))}
                >
                  {mode !== 0 &&
                    [a, b].map((ser, i) => {
                      const v = val(ser, at);
                      return v != null ? <i key={i} style={{ height: Math.max(1, (v / max) * 100) + "%" }} /> : null;
                    })}
                </button>
              ))}
            </div>
            <div className="spread">
              <small>{when(times[0], !!mode)}</small>
              <small>{mode ? "5-minute samples" : "Daily samples"}</small>
              <small>{when(times[times.length - 1], !!mode)}</small>
            </div>
          </div>
          <div className="chartfooter">
            <span>
              {mode === 0 ? "Objects" : mode === 1 ? "Downloaded" : "5xx errors"}
              <b>{mode ? format(val(b, t)) : (val(d?.NumberOfObjects ?? [], t)?.toLocaleString() ?? "—")}</b>
            </span>
            <span>
              {mode === 2 ? "4xx errors" : "Last check"}
              <b>{mode === 2 ? format(val(d?.["4xxErrors"] ?? [], t)) : when(row?.at)}</b>
            </span>
            <button className="link" onClick={() => nav.inspect(mode ? "requests" : "storage")}>
              Details
            </button>
          </div>
        </>
      ) : (
        <div className="pad stack">
          <h3>{row?.code === "disabled" ? "Monitoring not configured" : "Waiting for samples"}</h3>
          <p>
            {mode
              ? "Requests and transfer need a matching S3 metrics filter. Confirm the extra cost before enabling."
              : "Check the daily StandardStorage and AllStorageTypes metrics in af-south-1. Missing samples have no value."}
          </p>
          <button className="link" onClick={() => nav.inspect(mode ? "requests" : "storage")}>
            Check source
          </button>
        </div>
      )}
    </section>
  );
}
export function Status({ s, nav, group }: { s: Summary; nav: Nav; group: string }) {
  const items = statusSystems(group);
  if (group === "aws") items.push(...statusSystems("rail").filter((w) => s.sources[w.id]?.data.offsite));
  const ids = [
    ...items.map((w) => w.id),
    ...(["all", "aws"].includes(group) ? ["storage", "requests", "points", "events", "spend"] : []),
  ];
  return (
    <div className="stack">
      <div className="tabs">
        {Object.entries(providers).map(([key, t]) => (
          <button key={key} className={key === group ? "active" : ""} onClick={() => nav.category(key)}>
            {t}
          </button>
        ))}
      </div>
      {group === "aws" && (
        <div className="split">
          <Chart s={s} nav={nav} />
          <section className="panel pad">
            <h2>AWS spend &amp; credits</h2>
            <Facts
              pairs={[
                [
                  "Account estimate",
                  s.sources.spend?.fresh && s.sources.spend?.data.usd != null
                    ? "US$" + s.sources.spend.data.usd.toFixed(2)
                    : "Unconfirmed",
                ],
                ["Measured", when(s.sources.spend?.data.at)],
                ["Spend alert", s.spend_limit != null ? "US$" + s.spend_limit : "Off"],
                ["Credits remaining", "Check AWS Billing"],
              ]}
            />
            <p>Account-wide charges can include other services. Credits require a separate check.</p>
          </section>
        </div>
      )}
      <section className="panel">
        <div className="head">
          <h2>{providers[group]} · protection status</h2>
          <small>SAST</small>
        </div>
        {ids.map((id) => {
          const w = systems.find((v) => v.id === id),
            row = s.sources[sourceKey(id)],
            d = row?.data,
            a = s.alerts.find((v) => v.source === sourceKey(id)),
            e = evidence(s, id);
          return (
            <button className="archive-row tr" key={id} onClick={() => nav.inspect(id)}>
              <span className="itemname">
                <span className={"glyph " + (w?.color ?? "blue")}>
                  <Icon name={w?.icon ?? "Cloud"} />
                </span>
                <span>
                  <strong>{labels[id]}</strong>
                  <small>{d?.offsite ? "Railway → AWS S3 · Cape Town" : w?.info ?? "AWS · af-south-1"}</small>
                </span>
              </span>
              <span>
                {when(row?.at)}
                <small>Last checked</small>
              </span>
              <span>
                {d?.history != null
                  ? d.history / 3600 + " h history"
                  : id === "vercel"
                    ? (d?.commit ?? "Revision unknown")
                    : d?.count != null
                      ? d.count + (id === "web" ? " releases" : " snapshots")
                      : id === "points"
                        ? (d?.points?.length ?? "—") + " points"
                        : when(row?.success)}
                <small>
                  {d?.history != null
                    ? (d.schedules ?? "Unknown") + " schedules"
                    : d?.count != null
                      ? "Retained"
                      : id === "vercel"
                        ? "Active commit"
                        : id === "points"
                          ? "Listed"
                          : "Last successful read"}
                </small>
              </span>
              <Tag
                text={w ? e.label : row?.fresh ? (a ? "Review" : "Current") : (row?.code ?? "Unknown")}
                color={w ? e.color : a ? colors[a.severity] : row?.fresh ? "green" : "grey"}
              />
            </button>
          );
        })}
      </section>
      <div className="callout">
        <b>Evidence matters</b>Captured means a snapshot or archive is listed. Verified requires a successful isolated
        restore. Native history, media copies and deployment recovery are tracked separately.
      </div>
    </div>
  );
}
export function Details({ s, id, nav }: { s: Summary; id: string; nav: Nav }) {
  const key = sourceKey(id),
    row = s.sources[key],
    d = row?.data,
    r = d?.recovery,
    eff = r?.efficiency;
  const facts: [string, React.ReactNode][] = [
    ["Last attempt", when(row?.at)],
    ["Last successful check", when(row?.success)],
    ["Source", row?.fresh ? "Current" : (row?.code ?? "No evidence")],
  ];
  if (key === "web")
    facts.push(
      ["Archive job", d?.archive_status ?? "No receipt"],
      ["Releases at last archive", d?.count],
      ["Recovery files", d?.files],
      ["Git commit", d?.archive_commit?.slice(0, 12)],
      ["Release SHA-256", d?.archive_digest && <code style={{ overflowWrap: "anywhere" }}>{d.archive_digest}</code>],
      ["Archive test", d?.verify_status ?? "No receipt"],
      ["Test time", when(d?.verify_at)],
      ["Tested commit", d?.verify_commit?.slice(0, 12)],
      ["Latest deployment attempt", d?.deploy_status ?? "No receipt"],
      ["Deployment time", when(d?.deploy_at)],
      ["Deployment commit", d?.deploy_commit?.slice(0, 12)],
      ["Deployment SHA-256", d?.deploy_digest && <code style={{ overflowWrap: "anywhere" }}>{d.deploy_digest}</code>],
    );
  if (key === "vercel")
    facts.push(
      ["Target build", when(d?.latest)],
      ["Git commit", d?.commit],
      ["Previous ready build", when(d?.previous)],
      ["Previous commit", d?.previous_commit],
      [
        "Previous build flagged for rollback",
        !row?.fresh || d?.rollback_candidate == null ? "Unconfirmed" : d.rollback_candidate ? "Yes" : "No",
      ],
    );
  if (r)
    facts.push(
      ["Point", when(r.point)],
      ["Proof", when(r.restored)],
      ["Tables", r.tables],
      ["Rows", r.rows?.toLocaleString()],
      ["Files", r.objects],
      ["Standby files", r.mirrored],
      ["Mirror errors", r.errors],
      ["Logical size", bytes(eff?.logical_bytes)],
      ["Unique data", bytes(eff?.unique_bytes)],
      ["Stored content", bytes(eff?.physical_bytes)],
      ["Standby pool", bytes(eff?.mirror_bytes)],
      ["Deduplication scan", when(eff?.at)],
      ["Reused blocks", r.transfer?.reused_blocks],
      ["Uploaded", bytes(r.transfer?.uploaded_bytes)],
    );
  if (d?.offsite) {
    facts.push(
      ["Recovery target", "AWS S3 · Cape Town"],
      ["Archive point", when(d.point)],
      ["Restore test", when(d.restored)],
      ["Stage", d.stage],
      ["Native snapshots", d.native_count ?? "Unknown"],
      ["Native schedules", d.native_schedules ?? "Unknown"],
    );
    if (d.tables != null) facts.push(["Tables compared", d.tables], ["Rows compared", d.rows?.toLocaleString()]);
    if (d.loaded != null) facts.push(["Redis keys loaded", d.loaded], ["Expired before reload", d.expired]);
  }
  if (d?.history != null) facts.push(["Native history", d.history / 3600 + " h"]);
  if (key !== "web" && d?.count != null) facts.push(["Retained snapshots", d.count], ["Schedules", d.schedules ?? "Unconfirmed"]);
  if (d?.latest) facts.push(["Latest", when(d.latest)]);
  const alert = s.alerts.find((a) => a.source === key);
  return (
    <>
      <h2>{labels[id] ?? id}</h2>
      <p>
        {d?.offsite && d.stage === "prepare" ? "Check the verifier image digest and registry access, then rerun the test. The restore did not start." :
          d?.offsite ? "Preserve the previous verified archive until a fresh isolated restore passes. Check pending jobs separately before reconnecting any workers." : systems.find((w) => w.id === id)?.advice ??
          "Check the reader policy, regional source and timestamp. Missing evidence cannot confirm a backup."}
      </p>
      <Facts pairs={facts} />
      {key === "web" && s.operator && (
        <a
          className="btn"
          href="https://github.com/seantunley/tradeapp/actions/workflows/web-recovery.yml"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open recovery tests in GitHub
        </a>
      )}
      {alert && (
        <>
          <div className="callout">
            <b>{alert.problem}</b>
            {alert.action}
          </div>
          <button className="btn warnbtn" onClick={() => nav.alert(alert)}>
            Investigate
          </button>
        </>
      )}
      <button
        className="btn"
        onClick={() => nav.logs({ source: ["vault", "events", "points"].includes(key) ? "aws" : key })}
      >
        Backup logs
      </button>
    </>
  );
}
export function Points({ s, nav, verify }: { s: Summary; nav: Nav; verify: (run: string) => void }) {
  const row = s.sources.points,
    points = row?.data.points ?? [];
  const reason =
    access(s) ||
    (!row?.fresh
      ? "A fresh vault inventory is required."
      : !s.actions.verify
        ? "Isolated verifier is not configured."
        : "");
  return (
    <div className="stack">
      <div className="callout">
        <b>Cape Town · encrypted recovery points</b>Verify in isolated PostgreSQL. A test never changes active databases
        or the standby pointer. {reason}
      </div>
      <section className="panel">
        <div className="head">
          <h2>Retained copies</h2>
          <small>Inventory · {when(row?.success)}</small>
        </div>
        {points.length ? (
          points.map((p) => {
            const last = s.history.find(
              (e) => e.source === "aws" && e.run === p.run && ["verify", "restore"].includes(e.kind),
            );
            return (
              <div className="archive-row" key={p.run}>
                <div>
                  <strong>{when(p.at)}</strong>
                  <small>
                    {p.layout === 2 ? "Deduplicated" : "Full archive"} · {p.run.slice(-8)}
                  </small>
                </div>
                <div>
                  <Tag
                    text={last?.result === "passed" ? "Verified" : (last?.result ?? "Untested")}
                    color={last?.result === "passed" ? "green" : colors[last?.result ?? ""]}
                  />
                  <small>{when(last?.occurred)}</small>
                </div>
                <button className="link" onClick={() => nav.logs({ run: p.run })}>
                  Run timeline
                </button>
                <button className="btn" disabled={!!reason} onClick={() => verify(p.run)}>
                  Test restore
                </button>
              </div>
            );
          })
        ) : (
          <p className="pad">No retained points confirmed. Review the inventory collector and copy job.</p>
        )}
      </section>
    </div>
  );
}
