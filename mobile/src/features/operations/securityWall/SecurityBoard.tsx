import React, { useEffect, useRef, useState } from "react";
import { Icon, type Glyph } from "../wall/Icon";
import { AuditPanel } from "./AuditPanel";
import { auditSummary } from "./audit";
import { incidentFacts, investigation, type Control, type Fact } from "./investigation";
import { Head } from "../wall/parts";
import type { Tone } from "../wall/readings";
import {
  type Dataset,
  type Reading,
  advisory,
  clock,
  dateLabel,
  edgeNote,
  events,
  eventTitle,
  number,
  priority,
  sourceName,
  tone,
} from "./model";
import type { Actions } from "./SecuritySurface";
import { type Detail, Metrics, Passwords, Signals, EdgeMap, Timeline, Crawlers } from "./panels";

type Props = Actions & {
  data: Dataset;
  logo: string;
  paused: boolean;
  manual: boolean;
  stale: boolean;
  pending: boolean;
  wide: boolean;
  full: () => Promise<void>;
};
const fmt = (value?: string | null) => {
  const t = value ? Date.parse(value) : NaN;
  return Number.isFinite(t) ? dateLabel(t / 1000) + " " + clock(t / 1000, false) : "Unknown";
};
const text = eventTitle;
const replayKey = (r?: Reading) => r?.case ?? r?.account ?? r?.kind;
function Controls({ d, open, paused, stale }: { d: Dataset; open: (target: Detail) => void; paused: boolean; stale: boolean }) {
  const [auditOpen, showAudit] = useState(false);
  const audit = auditSummary(d, paused || stale);
  const c = d.current,
    full = Object.values(d.sources).every((v) => v === "available");
  const flags: [Glyph, Control | "Audit integrity", string, Tone][] = [
    [
      "ShieldCheck",
      "App protection",
      c?.mode === "enforce" ? "Enforcing" : c?.mode === "observe" ? "Observing" : "Unknown",
      c?.mode === "enforce" ? "green" : "amber",
    ],
    [
      "KeyRound",
      "MFA exception",
      !c ? "Unknown" : c.mfa_exception ? "Enabled" : "Off",
      c?.mfa_exception ? "amber" : "grey",
    ],
    ["ScanEye", "Last scan", c?.scan?.error ? "Job failed" : c?.scan?.complete === false ? "Incomplete" : fmt(c?.scan_at),
      c?.scan?.error || c?.scan?.complete === false ? "amber" : c?.scan_at ? "blue" : "grey"],
    [
      "FileSearch",
      "Audit integrity",
      audit.label,
      audit.tone,
    ],
    ["Mail", "Notice failures", number(c?.notice_failures), c?.notice_failures || c?.scan?.notices_owed ? "amber" : "grey"],
    ["Database", "App sources", full ? "Available" : "Partial", full ? "blue" : "amber"],
    ["Cloud", "Cloudflare", edgeNote(d), edgeNote(d) === "Sampled" ? "blue" : "amber"],
  ];
  return (
    <footer>
      {flags.map(([glyph, title, value, colour]) => (
        <button className={"flag " + colour} key={title} aria-haspopup="dialog"
          onClick={() => title === "Audit integrity" ? showAudit(true) : open(investigation(title, d))}>
          <Icon name={glyph} />
          <span>
            <small>{title}</small>
            <b>{value}</b>
          </span>
        </button>
      ))}
      {auditOpen && <AuditPanel d={d} paused={paused} stale={stale} close={() => showAudit(false)} />}
    </footer>
  );
}
function Coverage({ d }: { d: Dataset }) {
  const c = d.current;
  return (
    <>
      <div className="ledger">
        <div>
          <b>
            Application · {clock(d.start)} – {clock(d.end)} SAST
          </b>
          {Object.entries(d.sources).map(([name, s]) => (
            <p key={name}>
              {sourceName[name as keyof typeof sourceName]} · {s}
            </p>
          ))}
          <p>
            Limited sources omit older or unreadable rows. An unavailable feed gives no assurance that a
            period was quiet.
          </p>
        </div>
        <div>
          <b>Cloudflare · {edgeNote(d)}</b>
          {d.edge.start && d.edge.end ? (
            <p>
              {clock(d.edge.start)} – {clock(d.edge.end)} SAST
            </p>
          ) : null}
          {(["firewall", "traffic", "crawlers"] as const).map((k) => (
            <p key={k}>
              {k} · {d.edge[k]?.status ?? edgeNote(d)}
            </p>
          ))}
          <p>
            Only the configured hostname is included. A separate zone connection supplies these samples.
            Worker performance metrics cannot fill a missing security reading.
          </p>
        </div>
        <div>
          <b>Current API instance</b>
          <p>Last scan · {fmt(c?.scan_at)} SAST</p>
          <p>
            Last audit verification · {fmt(c?.verified_at)} · {c?.integrity ?? "unknown"}
          </p>
          <p>
            Notice failures since process start · {number(c?.notice_failures)}. Zero does not establish that
            email delivery is configured.
          </p>
          <p>
            Protection mode · {c?.mode ?? "unknown"}. MFA test exception ·{" "}
            {c ? (c.mfa_exception ? "enabled" : "off") : "unknown"}. This describes configuration, not
            individual enrolment.
          </p>
        </div>
      </div>
    </>
  );
}

function Facts({ facts }: { facts: Fact[] }) {
  return (
    <dl className="sec-facts">
      {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

function Inspector({ detail, close, props }: { detail: Detail; close: () => void; props: Props }) {
  const { data: d, onAck, onSwitch, paused, pending, stale } = props;
  const ref = useRef<HTMLDialogElement>(null);
  const [selected, choose] = useState(detail.selected);
  const [note, setNote] = useState(""),
    [status, report] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [limit, more] = useState(30);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);
  const match = selected?.case ? d.records.find((r) => r.case === selected.case && r.can_ack) : undefined;
  const allowed =
    !!match && selected?.can_ack && !paused && !stale && !pending && d.sources.findings === "available";
  const busy = status === "saving";
  const save = async () => {
    if (!allowed || !match?.case || busy) return;
    report("saving");
    try {
      report((await onAck(match.case, note)) ? "saved" : "failed");
    } catch {
      report("failed");
    }
  };
  return (
    <dialog
      ref={ref}
      aria-label={detail.title}
      onClose={close}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <div className="insHead">
        <span className="eyebrow">Security NOC · Evidence</span>
        <button
          className="tbtn"
          aria-label="Close details"
          disabled={busy}
          onClick={() => ref.current?.close()}
        >
          <Icon name="X" />
        </button>
      </div>
      <div className="inside">
        <div className="dtitle">
          <h1>{detail.title}</h1>
        </div>
        <p className="lede">{detail.text}</p>
        <small>{paused ? "Paused" : stale ? "Stale" : "Snapshot"} · {dateLabel(detail.at ?? d.end)} · {clock(detail.at ?? d.end)} SAST</small>
        {detail.facts && <Facts facts={detail.facts} />}
        {detail.next && <p className="sec-next">{detail.next}</p>}
        {selected && (
          <div className="ledger">
            <div>
              <b className={tone(selected)}>{text(selected)}</b>
              <p>
                {clock(selected.at)} · {sourceName[selected.feed]}
                {selected.severity ? " · " + selected.severity : ""}
              </p>
              {selected.account && <p>Account · {selected.account}</p>}
              {selected.case && <p>Case · {selected.case}</p>}
              {selected.source && <p>Source · {selected.source}</p>}
              {selected.amount != null && <p>Minute count · {number(selected.amount)}</p>}
              {selected.action && <p>Recorded action · {selected.action}</p>}
              {selected.kind === "admin_outside_hours" && <>
                <Facts facts={incidentFacts(selected)} />
                <p>Match the time and area to the approved work in Audit and logs → Findings. Open the finding for the administrator name and recorded paths. A request alone does not prove data changed.</p>
              </>}
              {(selected.account || selected.source) && <small>Account and source aliases can change after a restart.</small>}
              {advisory(selected) !== detail.text && <p>{advisory(selected)}</p>}
            </div>
          </div>
        )}
        {allowed && status !== "saved" && (
          <div className="sec-ack">
            <label htmlFor="sec-note">Record what you checked. Leave personal data out.</label>
            <textarea
              id="sec-note"
              rows={3}
              maxLength={500}
              disabled={busy}
              value={note}
              onChange={(ev) => setNote(ev.target.value)}
            />
            <button disabled={busy || note.trim().length < 3} className="primary" onClick={() => void save()}>
              {busy ? "Recording…" : "Acknowledge finding"}
            </button>
          </div>
        )}
        {status === "saved" && (
          <p role="status">Acknowledged. Check the latest readings for any remaining findings.</p>
        )}
        {status === "failed" && (
          <p role="alert">
            Could not confirm acknowledgement. Check the finding in Audit and logs before retrying.
          </p>
        )}
        {selected?.can_ack && !allowed && status === "idle" && (
          <p>Refresh the live wall and check the open finding before acknowledging.</p>
        )}
        <button className="primary quiet" disabled={busy} onClick={() => void onSwitch(replayKey(selected))}>
          <Icon name="History" />
          Open 24-hour replay
        </button>
        {detail.coverage && <Coverage d={d} />}
        {detail.rows.length ? (
          <>
            <b>Recent evidence · {number(detail.rows.length)}</b>
            <div className="links">
              {detail.rows
                .slice(-limit)
                .reverse()
                .map((r, i) => (
                  <button
                    className="jump"
                    key={i}
                    disabled={busy}
                    onClick={() => {
                      choose(r);
                      report("idle");
                      setNote("");
                      ref.current?.scrollTo(0, 0);
                    }}
                  >
                    <span className={tone(r)}>
                      <Icon
                        name={r.feed === "edge" ? "Cloud" : r.feed === "threats" ? "ShieldBan" : "FileSearch"}
                      />
                    </span>
                    <span>
                      <b>{text(r)}</b>
                      <small>
                        {sourceName[r.feed]}
                        {r.account ? " · " + r.account : r.amount != null ? " · " + number(r.amount) : ""}
                      </small>
                    </span>
                    <time>{clock(r.at)}</time>
                  </button>
                ))}
            </div>
            {limit < detail.rows.length && (
              <button className="primary quiet" onClick={() => more(limit + 30)}>
                Load earlier events
              </button>
            )}
          </>
        ) : !detail.coverage && !detail.facts ? (
          <p>No records in this selection. Check source coverage on the wall.</p>
        ) : null}
      </div>
    </dialog>
  );
}
export function SecurityBoard(props: Props) {
  const { data: d, logo, manual, paused, stale, wide, full, onSwitch, onToggle, onExit, onRefresh } = props;
  const rows = events(d);
  const urgent = priority(rows);
  const [detail, inspect] = useState<Detail | null>(null);
  const open = (target: Detail) => inspect({ ...target, at: d.end });
  const coverage = () =>
    open({
      title: "Source coverage",
      text: "The wall displays the latest 15 minutes. Open replay to inspect earlier records.",
      rows: [],
      coverage: true,
    });
  const investigate = () =>
    urgent
      ? open({
          title: text(urgent),
          text: advisory(urgent),
          selected: urgent,
          rows: rows.filter(
            (r) =>
              r === urgent ||
              (urgent.case && r.case === urgent.case) ||
              (urgent.account && r.account === urgent.account),
          ),
        })
      : coverage();
  const panel = { d, rows, open };
  const partial = Object.values(d.sources).some((s) => s !== "available");
  const colour = paused ? "blue" : stale ? "amber" : urgent ? tone(urgent) : partial ? "amber" : "blue";
  const title = paused
    ? "Display paused"
    : stale
      ? "Reading is stale"
      : urgent
        ? text(urgent)
        : partial
          ? "Partial application data"
          : "No priority signal";
  const tool = (label: string, ic: Glyph, run: () => Promise<void>, disabled = false) => (
    <button className="tbtn" disabled={disabled} aria-label={label} title={label} onClick={() => void run()}>
      <Icon name={ic} />
    </button>
  );
  return (
    <div className={"app sec-app" + (stale ? " scene-stale" : "") + (paused || stale ? " held" : "")}>
      <header>
        <div className="identity">
          <img className="logo" src={logo} alt="TradeApp" />
          <span className="seam" />
          <div className="noc">
            <b>Security NOC</b>
            <span className="muted">Operations · 15 min</span>
          </div>
        </div>
        <button className="headline" onClick={paused || stale ? coverage : investigate}>
          <span className={"emblem " + colour}>
            <Icon
              name={paused ? "CirclePause" : stale ? "CloudOff" : urgent ? "TriangleAlert" : "ShieldCheck"}
            />
          </span>
          <span>
            <b className={colour}>{title}</b>
            <small>
              {partial ? "Partial app history" : "Application"} · Edge {edgeNote(d).toLowerCase()}
            </small>
          </span>
        </button>
        <div className="tools">
          <button className="pick" onClick={() => void onSwitch()}>
            <Icon name="History" />
            <strong>24h replay</strong>
          </button>
          <div className="clock">
            <b>
              {clock(d.end)}
              <small>SAST</small>
            </b>
            <div className={stale ? "amber" : "grey"}>
              {paused ? "Paused" : stale ? "Stale" : manual ? "On demand" : "As of"}
            </div>
          </div>
          {!manual && tool(paused ? "Resume" : "Pause", paused ? "Play" : "Pause", onToggle)}
          {tool("Refresh", "RefreshCw", onRefresh, paused)}
          {tool(wide ? "Exit full screen" : "Full screen", wide ? "Minimize" : "Maximize", full)}
          {tool("Back to Operations", "X", onExit)}
        </div>
      </header>
      <div className="body">
        <Metrics {...panel} />
        <div className="matrix">
          <Passwords {...panel} />
          <EdgeMap {...panel} />
          <section className="panel inc">
            <Head
              title="Priority incident"
              icon="BellRing"
              action="All events"
              onClick={() =>
                open({
                  title: "Recent events",
                  text: "Review sign-ins, security findings and sampled firewall events together.",
                  rows,
                })
              }
            />
            <div className="casebody">
              {urgent ? (
                <button className={"case " + tone(urgent)} onClick={investigate}>
                  <span className="casetop">
                    <strong>{urgent.severity ?? "Review"}</strong>
                    <span>{clock(urgent.at)}</span>
                  </span>
                  <b className="ititle">{text(urgent)}</b>
                  <span className="icopy">{advisory(urgent)}</span>
                  <span className="follow">
                    <Icon name="FileSearch" />
                    {sourceName[urgent.feed]}
                  </span>
                </button>
              ) : (
                <button className="clearcase" onClick={coverage}>
                  <Icon name="ShieldCheck" />
                  <b>{partial ? "Coverage incomplete" : "No priority signal"}</b>
                  <p>Review coverage and individual signals.</p>
                </button>
              )}
              <div className="btnrow">
                <button className="primary" onClick={investigate}>
                  {urgent ? "Investigate" : "Coverage"}
                </button>
                <button className="primary quiet" onClick={() => void onSwitch(replayKey(urgent))}>
                  <Icon name="History" />
                  Replay
                </button>
              </div>
            </div>
          </section>
          <Timeline {...panel} />
          <Signals {...panel} />
          <Crawlers {...panel} />
        </div>
        <Controls d={d} open={open} paused={paused} stale={stale} />
      </div>
      {detail && <Inspector props={props} detail={detail} close={() => inspect(null)} />}
    </div>
  );
}
