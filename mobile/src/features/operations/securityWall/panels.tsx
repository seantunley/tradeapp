import React from "react";
import { development, readWorker, workerDetail } from "./worker";
import { WorkerMetrics, WorkerTraffic, WorkerDecisions } from "./WorkerPanels";
import { investigation, type Control } from "./investigation";
import { Icon, type Glyph } from "../wall/Icon";
import { Dot, Head } from "../wall/parts";
import { Micro } from "../wall/Charts";
import type { Tone } from "../wall/readings";
import {
  accounts,
  edgeNote,
  edgeTotal,
  number,
  clock,
  usable,
  sourceStatus,
  tone,
  labels,
  advisory,
  type Dataset,
  type Reading,
  type Feed,
  type EdgeFeed,
} from "./model";

export type Detail = {
  facts?: [string, string][];
  control?: Control;
  next?: string;
  title: string;
  text: string;
  rows: Reading[];
  selected?: Reading;
  coverage?: boolean;
  worker?: boolean;
  checks?: [string, string][];
  keys?: string[];
  at?: number;
};
export type WallProps = { d: Dataset; rows: Reading[]; open: (detail: Detail) => void };
export const edgeContext =
  "Firewall counts are sampled events. A single request can trigger several rules. HTTP DDoS events can also count as blocks or challenges. No attack count or dealer identity can be inferred.";
export const crawlerContext =
  "Requests naming GPTBot, ClaudeBot, PerplexityBot or OAI-SearchBot. Names can be imitated. HTTP 403 and 429 are response codes, not proof that a specific AI rule blocked a crawler.";
export const passContext =
  "Each row shows up to five recent attempts. Red marks a rejection, green a successful sign-in and amber a lock. The sequence is grouped by masked account. Review the outcome before responding.";
const count = (rows: Reading[], keys: string[]) =>
  rows.filter((r) => keys.includes(r.kind)).reduce((n, r) => n + (r.amount ?? 1), 0);
const cfStatus = (d: Dataset, k: EdgeFeed) =>
  d.edge[k]?.status === "empty"
    ? "No samples"
    : d.edge[k]?.status === "limited"
      ? "Limited sample"
      : d.edge[k]?.status === "unavailable"
        ? "Unavailable"
        : edgeNote(d);
const crawlerKeys = ["crawler_ok", "crawler_denied", "crawler_other"];

function series(d: Dataset, rows: Reading[], keys: string[], feed?: EdgeFeed) {
  const bins = Array<number | null>(15).fill(0);
  if (feed) {
    const group = d.edge[feed];
    if (!group || !usable(d, feed) || !d.edge.start) return bins.fill(null);
    const lo = d.edge.start;
    if (group.status === "limited") bins.fill(null);
    for (const [at, k, n] of group.points) {
      const pos = Math.floor((at - lo) / 60);
      if (pos >= 0 && pos < 15 && keys.includes(k)) bins[pos] = (bins[pos] ?? 0) + n;
    }
  } else {
    if (d.sources.audit === "unavailable") return bins.fill(null);
    if (d.sources.audit === "limited") bins.fill(null);
    for (const r of rows) {
      const pos = Math.floor((r.at - d.start) / 60);
      if (pos >= 0 && pos < 15 && keys.includes(r.kind)) bins[pos] = (bins[pos] ?? 0) + 1;
    }
  }
  return bins;
}
export function Metrics({ d, rows, open }: WallProps) {
  const worker = development(d);
  const items: [string, Glyph, string[], Tone, EdgeFeed?][] = [
    ["Failed passwords", "KeyRound", ["failure"], "red"],
    ["Sign-in locks", "LockKeyhole", ["lock"], "amber"],
    ["Edge blocks", "ShieldBan", ["edge_block"], "blue", "firewall"],
    ["HTTP DDoS", "CloudLightning", ["ddos"], "amber", "firewall"],
    ["AI crawler hints", "Bot", crawlerKeys, "blue", "crawlers"],
  ];
  return (
    <section className="metrics" aria-label="Security readings">
      {items.slice(0, worker ? 2 : items.length).map(([title, icon, keys, colour, feed]) => {
        const n = feed
          ? edgeTotal(d, feed, keys)
          : d.sources.audit === "unavailable"
            ? null
            : count(rows, keys);
        const text = feed ? (feed === "crawlers" ? crawlerContext : edgeContext) : passContext;
        return (
          <button
            className="metric"
            key={title}
            onClick={() => open(feed && n == null ? investigation("Cloudflare", d)
              : !feed && n == null ? investigation("App sources", d)
              : { title, text, rows: rows.filter((r) => keys.includes(r.kind)), keys })}
          >
            <span className="mlab">
              <Icon name={icon} />
              {title}
            </span>
            <span className="stat">
              <b className={n == null ? "grey" : n > 999999 ? "long" : n ? colour : "white"}>{number(n)}</b>
              {n == null ? (
                <Icon name="CloudOff" />
              ) : (
                <Micro values={series(d, rows, keys, feed)} tone={colour} bars />
              )}
            </span>
            <small>
              {feed
                ? cfStatus(d, feed) + (n != null && feed === "firewall" ? " · events" : "")
                : d.sources.audit === "available"
                  ? "Last 15 minutes"
                  : d.sources.audit === "limited"
                    ? "Limited history"
                    : "Audit unavailable"}
            </small>
          </button>
        );
      })}
      {worker && <WorkerMetrics d={d} rows={rows} open={open} sample={worker} />}
    </section>
  );
}
export function Passwords({ d, rows, open }: WallProps) {
  const list = accounts(rows);
  const review = () =>
    open({
      title: "Password attempts",
      text: passContext,
      rows: rows.filter((r) => ["failure", "lock", "login", "after", "factor"].includes(r.kind)),
    });
  return (
    <section className="panel wf">
      <Head
        title="Password attempts"
        icon="KeyRound"
        meta={d.sources.audit === "limited" ? "Limited" : "15 min"}
        action="Review"
        onClick={review}
      />
      <div className="cols identityrow">
        <span>Account</span>
        <span>Sequence</span>
        <span>Sources</span>
        <span>Last event</span>
      </div>
      {list.length ? (
        <div className="rows">
          {list.slice(0, 6).map(({ key, last, seq, sources, failed }) => {
            const colour = tone(last);
            return (
              <button
                key={key}
                className={"tbl identityrow " + colour + (last.kind === "after" ? " tint" : "")}
                onClick={() =>
                  open({
                    title: "Account " + key,
                    text: passContext,
                    rows: rows.filter((r) => r.account === key),
                    selected: last,
                  })
                }
              >
                <span className="name">
                  <Dot tone={colour} />
                  {key.slice(0, 8)}
                </span>
                <span
                  className="sequence"
                  aria-label={number(failed) + " rejected passwords, latest event " + labels[last.kind]}
                >
                  {seq.slice(-5).map((r, i) => (
                    <i
                      key={i}
                      className={r.kind === "failure" ? "miss" : r.kind === "lock" ? "locked" : "pass"}
                    />
                  ))}
                  {last.kind === "lock" ? (
                    <Icon name="LockKeyhole" />
                  ) : last.kind === "after" ? (
                    <Icon name="TriangleAlert" />
                  ) : null}
                </span>
                <span className="white">{sources || "—"}</span>
                <b className={colour}>
                  {last.kind === "after"
                    ? "Review"
                    : last.kind === "login"
                      ? "Signed in"
                      : last.kind === "lock"
                        ? "Locked"
                        : "Failed"}
                </b>
              </button>
            );
          })}
        </div>
      ) : (
        <button className="empty" onClick={review}>
          {d.sources.audit === "available"
            ? "No grouped failures or locks in this window"
            : "Check audit coverage"}
        </button>
      )}
    </section>
  );
}
export function EdgeMap({ d, rows, open }: WallProps) {
  const sample = development(d);
  if (sample) return <WorkerTraffic sample={sample} d={d} rows={rows} open={open} />;
  const show = (title: string, keys?: string[]) =>
    open({
      ...investigation("Cloudflare", d),
      title,
      rows: rows.filter((r) => r.feed === "edge" && (!keys || keys.includes(r.kind))),
      keys,
    });
  const outcomes: [Tone, string, Glyph, string][] = [
    ["blue", "Challenges", "ShieldCheck", "challenge"],
    ["amber", "Blocks", "ShieldBan", "edge_block"],
    ["red", "HTTP DDoS", "CloudLightning", "ddos"],
  ];
  const total = edgeTotal(d, "traffic");
  return (
    <section className="panel mp">
      <Head
        title="Cloudflare traffic"
        icon="Cloud"
        meta={edgeNote(d)}
        action="Breakdown"
        onClick={() => show("Cloudflare traffic")}
      />
      {usable(d, "traffic") || usable(d, "firewall") ? (
        <>
          <div className="edgeplot">
            <button className="gateway" onClick={() => show("Cloudflare traffic")}>
              <span className="cloudglyph">
                <Icon name="Cloud" />
              </span>
              <b>{number(total)}</b>
              <small>Edge requests</small>
            </button>
            <svg aria-hidden="true" viewBox="0 0 148 200" preserveAspectRatio="none">
              {outcomes.map(([colour], i) => {
                const y = 32 + i * 68,
                  x = 78 + i * 22,
                  p = "M0 " + x + " C84 " + x + " 60 " + y + " 148 " + y;
                return (
                  <g key={i} className={colour} fill="none" stroke="currentColor">
                    <path d={p} strokeWidth="13" opacity=".12" />
                    <path d={p} opacity=".74" vectorEffect="non-scaling-stroke" />
                    {!!edgeTotal(d, "firewall", [outcomes[i][3]]) && (
                      <circle r="2.6" fill="currentColor">
                        <animateMotion dur={3 + i + "s"} repeatCount="indefinite" path={p} />
                      </circle>
                    )}
                  </g>
                );
              })}
            </svg>
            <div className="outcomes">
              {outcomes.map(([colour, title, ic, key]) => (
                <button key={title} className={"outcome " + colour} onClick={() => show(title, [key])}>
                  <Icon name={ic} />
                  <span>
                    <small>{title}</small>
                    <b>{number(edgeTotal(d, "firewall", [key]))}</b>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="splitfoot">
            <button onClick={() => show("Firewall events")}>Overlapping firewall events</button>
            <button onClick={() => show("Zone interval")}>
              {d.edge.end ? clock(d.edge.end, false) + " SAST" : edgeNote(d)}
            </button>
          </div>
        </>
      ) : (
        <button className="partial" onClick={() => show("Zone coverage")}>
          <Icon name="CloudOff" />
          <b>{edgeNote(d)}</b>
          <small>Check hostname and analytics access</small>
        </button>
      )}
    </section>
  );
}
const signals: [string, Glyph, Feed, string[]][] = [
  ["Password spray", "KeyRound", "findings", ["signin_spray"]],
  ["Multiple sources", "Network", "findings", ["signin_many_addresses"]],
  ["Access refused", "ShieldBan", "audit", ["denied"]],
  ["Broad access", "FileSearch", "threats", ["breadth", "budget"]],
  ["Probes & bursts", "Activity", "threats", ["honeypot", "probing", "rate"]],
  ["Privilege change", "LockKeyhole", "audit", ["privilege"]],
];
export function Signals({ d, rows, open }: WallProps) {
  return (
    <section className="panel sv">
      <Head
        title="Application signals"
        icon="ShieldCheck"
        action="All signals"
        onClick={() =>
          open({
            title: "Application signals",
            text: "Detections, sign-in and permission events in the selected window.",
            rows: rows.filter((r) => r.feed !== "edge"),
          })
        }
      />
      <div className="cols approw">
        <span>Signal</span>
        <span>Count</span>
        <span>Source</span>
        <span>Latest</span>
      </div>
      <div className="rows">
        {signals.map(([title, ic, feed, keys]) => {
          const list = rows.filter((r) => r.feed === feed && keys.includes(r.kind));
          const last = list[list.length - 1],
            colour = last ? tone(last) : "grey";
          return (
            <button
              className={"tbl approw " + colour + (last ? " tint" : "")}
              key={title}
              onClick={() =>
                open({
                  title,
                  text: last ? advisory(last) : "Check source status before interpreting an empty window.",
                  rows: list,
                  keys,
                })
              }
            >
              <span className="name">
                <Icon name={ic} />
                {title}
              </span>
              <b className="white">{d.sources[feed] === "unavailable" ? "—" : number(list.length)}</b>
              <span className="scope">{{ audit: "Audit", threats: "App", findings: "Scan" }[feed]}</span>
              <span className={"tag " + colour}>
                <Dot tone={colour} />
                {last ? clock(last.at, false) : d.sources[feed] === "available" ? "None" : "Partial"}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
export function Timeline({ d, rows, open }: WallProps) {
  const worker = development(d);
  const m = worker && readWorker(worker, d.end);
  const show = () => worker ? open(workerDetail(worker, d, "Worker limits and sign-ins")) :
    open({
      title: "Attack timeline",
      text: "Both charts show 15 one-minute intervals. Each has its own scale. Complete Cloudflare minutes can lag behind application events.",
      rows: rows.filter((r) => ["edge_block", "failure", "ddos"].includes(r.kind)),
    });
  const line = (title: string, key: string, colour: Tone, feed?: EdgeFeed) => {
    const values = m && feed ? m.limited : series(d, rows, [key], feed),
      peak = Math.max(0, ...values.map((v) => v ?? 0)),
      missing = values.every((v) => v == null);
    return (
      <React.Fragment>
        <span className="subtitle">
          <span>
            <Dot tone={colour} />
            <b>{title} / min</b>
          </span>
          <span>{missing ? "No samples" : "Peak " + (m && feed ? m.outcome(peak) : number(peak))}</span>
        </span>
        <span className="sec-plot">
          {missing ? (
            <small>Unavailable</small>
          ) : (
            <Micro values={values} tone={colour} bars={key === "failure"} />
          )}
        </span>
      </React.Fragment>
    );
  };
  return (
    <section className="panel tf">
      <Head
        title={worker ? "Limits & sign-ins" : "Attack timeline"}
        icon="ChartNoAxesCombined"
        meta="15 min"
        action="Explore"
        onClick={show}
      />
      <button className="charts" onClick={show}>
        {line(worker ? "Rate limited" : "Edge blocks", "edge_block", "blue", "firewall")}
        {line("Failed passwords", "failure", "red")}
        <span className="axis">
          {[15, 10, 5, 0].map((n) => (
            <span key={n}>{n ? n + "m ago" : "Latest"}</span>
          ))}
        </span>
      </button>
    </section>
  );
}
export function Crawlers({ d, rows, open }: WallProps) {
  const sample = development(d);
  const total = edgeTotal(d, "crawlers"),
    denied = edgeTotal(d, "crawlers", ["crawler_denied"]);
  const percent = total && denied != null ? Math.round((denied * 100) / total) : null;
  const show = () =>
    open({
      ...investigation("Cloudflare", d),
      title: "AI crawler hints",
      text: crawlerContext,
      rows: rows.filter((r) => crawlerKeys.includes(r.kind)),
      keys: crawlerKeys,
    });
  const list = rows.filter((r) => r.kind === "automation");
  return (
    <section className="panel db">
      {sample ? <WorkerDecisions sample={sample} d={d} rows={rows} open={open} /> : <>
      <Head
        title="AI & automation"
        icon="Bot"
        meta={cfStatus(d, "crawlers")}
        action="Inspect"
        onClick={show}
      />
      <button className="botrow" onClick={show}>
        <span className="ring">
          <svg viewBox="0 0 112 112" aria-hidden="true">
            <circle cx="56" cy="56" r="48" fill="none" stroke="#283239" strokeWidth="10" />
            {percent != null && (
              <circle
                cx="56"
                cy="56"
                r="48"
                fill="none"
                transform="rotate(-90 56 56)"
                stroke="var(--amber)"
                strokeWidth="10"
                pathLength="100"
                strokeDasharray={percent + " 100"}
              />
            )}
          </svg>
          <span>
            <b>{percent == null ? "—" : percent + "%"}</b>
            <small>403 / 429</small>
          </span>
        </span>
        <span className="botcopy">
          <strong>Crawler hints</strong>
          {["403 / 429", "2xx / 3xx", "Other"].map((label, i) => (
            <span key={label}>
              <Dot tone={i === 0 ? "amber" : i === 1 ? "blue" : "grey"} />
              {label}
              <b>
                {number(edgeTotal(d, "crawlers", [["crawler_denied", "crawler_ok", "crawler_other"][i]]))}
              </b>
            </span>
          ))}
        </span>
      </button>
      </>}
      <button
        className="botobserved"
        onClick={() =>
          open({
            title: "App automation",
            text: "Client indicators detected by the application can include legitimate tools.",
            rows: list,
          })
        }
      >
        <Icon name="ScanEye" />
        <span>
          <b>App automation</b>
          <small>Independent of Cloudflare</small>
        </span>
        <strong>{d.sources.threats === "unavailable" ? "—" : number(list.length)}</strong>
      </button>
    </section>
  );
}
