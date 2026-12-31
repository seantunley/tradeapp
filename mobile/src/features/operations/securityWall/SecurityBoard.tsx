import { capeDev } from "../cape";
import { Diagnostics } from "../Diagnostics";
import { securityEvidence } from "./evidence";
import React, { useEffect, useRef, useState } from "react";
import { Icon, type Glyph } from "../wall/Icon";
import { AuditPanel } from "./AuditPanel";
import { VerificationPanel } from "./VerificationPanel";
import { development, readWorker } from "./worker";
import { WorkerMinutes } from "./WorkerPanels";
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
  findingFilter,
  mfaLabel,
  number,
  priority,
  replayKey,
  sourceName,
  stillOpen,
  tone,
} from "./model";
import type { Actions, Destination } from "./SecuritySurface";
import { destinations, eventFacts, response, sequence } from "./response";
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
function Controls({ d, open, paused, stale, onInspect }: { d: Dataset; open: (target: Detail) => void; paused: boolean; stale: boolean; onInspect: Actions["onInspect"] }) {
  const [auditOpen, showAudit] = useState(false);
  const audit = auditSummary(d, paused || stale);
  const sample = development(d);
  const worker = sample && readWorker(sample, d.end);
  const c = d.current,
    full = Object.values(d.sources).every((v) => v === "available");
  const scan = c?.scan;
  const scanned = c?.scan_at ? Date.parse(c.scan_at) / 1000 : NaN;
  const sameDay = Math.floor((scanned + 7200) / 86400) === Math.floor((d.end + 7200) / 86400);
  const lastPass = sameDay && scan?.complete && scan.new != null
    ? clock(scanned, false) + " · " + number(scan.new) + " new" : fmt(c?.scan_at);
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
      mfaLabel(c),
      c?.mfa_exception ? (c.mfa_scope === 0 ? "red" : "amber") : "grey",
    ],
    ["ScanEye", "Last scan", scan?.error ? "Job failed" : scan?.complete === false ? "Incomplete" : lastPass,
      c?.scan?.error || c?.scan?.complete === false ? "amber" : c?.scan_at ? "blue" : "grey"],
    [
      "FileSearch",
      "Audit integrity",
      audit.label,
      audit.tone,
    ],
    ["Mail", "Notice failures", c?.scan?.notices_nobody_to_send_to ? "No recipient" : c?.scan?.notices_owed ? number(c.scan.notices_owed) + " owed" : number(c?.notice_failures), c?.notice_failures || c?.scan?.notices_owed || c?.scan?.notices_nobody_to_send_to ? "amber" : "grey"],
    ["Database", "App sources", full ? "Available" : "Partial", full ? "blue" : "amber"],
    ["Cloud", "Cloudflare", worker ? (paused ? "Paused" : stale ? "Stale" : worker.status) : edgeNote(d),
      worker ? (worker.failed || worker.errors ? "red" : worker.partial || worker.delays || worker.attention ? "amber" : "blue")
        : edgeNote(d) === "Sampled" ? "blue" : "amber"],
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
      <VerificationPanel d={d} paused={paused} stale={stale} />
      {auditOpen && <AuditPanel onInspect={onInspect} d={d} paused={paused} stale={stale} close={() => showAudit(false)} />}
    </footer>
  );
}
function Coverage({ d }: { d: Dataset }) {
  const c = d.current;
  const sample = development(d);
  const worker = sample && readWorker(sample, d.end);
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
          {worker ? <>
            <b>Development Worker · {worker.status}</b>
            <p>{worker.window} · Traffic {worker.trafficLabel} · Screening {worker.decisionLabel}</p>
            <p>Firewall, DDoS and crawler analytics await the production domain. Worker activity covers requests that reached the script.</p>
          </> : <>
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
          </>}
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

function Inspector({ detail, close, props, snapshot }: { detail: Detail; close: () => void; props: Props; snapshot: Dataset }) {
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
  const advice = selected && response(selected);
  const request = selected ? eventFacts(selected) : [];
  const target: Destination | undefined = advice?.destination ??
    (detail.control === "App protection" ? "security"
      : detail.control === "Last scan" || detail.control === "Notice failures" ? "findings"
      : detail.control === "MFA exception" || detail.control === "App sources" ? "audit" : undefined);
  const newer = snapshot.end !== d.end;
  const match = selected?.case ? d.records.find((r) => r.case === selected.case && r.can_ack) : undefined;
  const allowed =
    !!match && selected?.can_ack && selected.at === match.at && selected.updated_at === match.updated_at &&
    selected.kind === match.kind && snapshot.sources.findings === "available" &&
    !paused && !stale && !pending && d.sources.findings === "available";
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
          <h1>{selected ? text(selected) : detail.title}</h1>
        </div>
        <p className="lede">{selected ? advisory(selected) : detail.text}</p>
        <small>{paused ? "Paused" : stale ? "Stale" : "Snapshot"} · {dateLabel(detail.at ?? d.end)} · {clock(detail.at ?? d.end)} SAST</small>
        {(newer || stale || paused) && (
          <p className="sec-next">{stale || paused ? "Resume or refresh before acting." : "A newer reading is available."} This panel keeps the original evidence. Reopen it for current results.</p>
        )}
        {!selected && detail.next && <p className="sec-next">{detail.next}</p>}
        {!selected && detail.checks?.map(([title, action], index) => index === 0 ?
          <div className="sec-plan" key={title}><p><b>{title}</b>{action}</p></div> :
          <details className="worker-check" key={title}><summary>{title}</summary><p>{action}</p></details>)}
        {!selected && detail.facts && <Facts facts={detail.facts} />}
        {!selected && detail.worker && snapshot.worker && <WorkerMinutes sample={snapshot.worker} at={snapshot.end} />}
        {selected && !detail.selected && <button className="primary quiet" disabled={busy} onClick={() => {
          choose(undefined); setNote(""); report("idle");
        }}><Icon name="ChevronLeft" />Back to {detail.title}</button>}
        {selected && (
          <div className="ledger">
            <div>
              <b className={tone(selected)}>{selected.feed === "findings" ? "Finding opened" : "Event recorded"}</b>
              <p>
                {clock(selected.at)} SAST · {sourceName[selected.feed]}
                {selected.severity ? " · " + selected.severity : ""}
              </p>
              {selected.account && <p>{selected.kind === "privilege_change" ? "Changed by" : "Account"} · {selected.account}</p>}
              {selected.case && <p>Case · {selected.case}</p>}
              {selected.source && <p>Source · {selected.source}</p>}
              {selected.amount != null && <p>Minute count · {number(selected.amount)}</p>}
              {!!request.length && <Facts facts={request} />}
              {selected.kind === "admin_outside_hours" && <Facts facts={incidentFacts(selected).slice(1)} />}
              {(selected.account || selected.source) && <small>Account and source aliases can change after a restart.</small>}
              {!selected.account && selected.source && <small> A source may serve multiple users.</small>}
            </div>
          </div>
        )}
        {advice && <section className="sec-plan" aria-label="Investigation steps">
          <p><b>Check</b>{advice.check}</p>
          <p><b>Respond</b>{advice.action}</p>
          <p><b>Verify</b>{advice.verify}</p>
        </section>}
        {target && <button className="primary quiet" disabled={busy}
          onClick={() => void props.onInspect(target, target === "findings" ? findingFilter(snapshot, selected) : undefined)}>
          <Icon name="FileSearch" />{destinations[target]}
        </button>}
        {selected && (selected.account || selected.source) && (
          <Facts facts={sequence(selected, snapshot.records, snapshot.sources)} />
        )}
        {allowed && status !== "saved" && (
          <div className="sec-ack">
            <label htmlFor="sec-note">Record what you checked. Leave personal data out. Acknowledging records your review only.</label>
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
          {detail.worker ? "Replay app events only" : "Open 24-hour replay"}
        </button>
        {detail.coverage && <Coverage d={snapshot} />}
        {detail.rows.length ? (
          <>
            <b>{detail.worker ? "App events in the same window" : "Recent evidence"} · {number(detail.rows.length)}</b>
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
  const rows = React.useMemo(() => events(d), [d]);
  const urgent = React.useMemo(() => priority(rows), [rows]);
  const pendingFindings = stillOpen(d);
  const sample = development(d);
  const worker = sample && readWorker(sample, d.end);
  const [detail, inspect] = useState<(Detail & { snapshot: Dataset }) | null>(null);
  const open = (target: Detail) => inspect({ ...target, at: d.end, snapshot: d });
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
              (urgent.account && r.account === urgent.account) ||
              (!urgent.account && urgent.source && urgent.source === r.source),
          ),
        })
      : pendingFindings ? void props.onInspect("findings")
      : worker?.attention ? open(investigation("Cloudflare", d)) : coverage();
  const evidence = securityEvidence(d, urgent, worker?.attention ? worker.headline : undefined);
  const inspectEvidence = () => {
    if (evidence.target === "health" || evidence.target === "findings") return void props.onInspect(evidence.target);
    if (evidence.target === "notice") return open(investigation("Notice failures", d));
    if (evidence.target === "scan")
      return open(investigation("Last scan", d));
    investigate();
  };
  const panel = { d, rows, open };
  const partial = Object.values(d.sources).some((s) => s !== "available");
  const colour = paused ? "blue" : stale ? "amber" : urgent ? tone(urgent) : pendingFindings?.critical || worker?.failed || worker?.errors ? "red" : pendingFindings || partial || worker?.attention ? "amber" : "blue";
  const title = paused
    ? "Display paused"
    : stale
      ? "Reading is stale"
      : urgent
        ? text(urgent)
        : pendingFindings ? pendingFindings.title : worker?.attention ? worker.headline : partial
          ? "Partial application data"
          : "No new priority signal";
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
              name={paused ? "CirclePause" : stale ? "CloudOff" : urgent || pendingFindings ? "TriangleAlert" : "ShieldCheck"}
            />
          </span>
          <span>
            <b className={colour}>{title}</b>
            <small>
              {partial ? "Partial app history" : "Application"} · {capeDev ? "Cloudflare Tunnel · zone data unavailable" : worker ? "Dev Worker · " + worker.status : "Edge " + edgeNote(d).toLowerCase()}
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
          {tool("Back", "X", onExit)}
        </div>
      </header>
      <Diagnostics title="Security · live checks" check={props.onCheck}
        evidence={evidence}
        blocked={paused ? "Monitoring paused" : undefined} stale={stale}
        indicators={[
          { name: "Serious open", value: d.current?.still_open ? String(d.current.still_open.critical + d.current.still_open.high) : "—",
            warn: !!pendingFindings, open: () => void props.onInspect("findings") },
          { name: "Scan gaps", value: d.current?.scan?.windows_pending?.toString() ?? "—",
            warn: !!d.current?.scan?.windows_pending || !!d.current?.scan?.error,
            open: () => open(investigation("Last scan", d)) },
          { name: "Notices owed", value: d.current?.scan?.notices_owed?.toString() ?? "—",
            warn: !!d.current?.scan?.notices_owed || !!d.current?.scan?.notices_failed || !!d.current?.scan?.notices_nobody_to_send_to,
            open: () => open(investigation("Notice failures", d)) },
          ...(worker ? [{ name: "Edge", value: worker.status, warn: worker.attention || worker.delays,
            open: () => open(investigation("Cloudflare", d)) }] : []),
        ]}
        actions={[
          ["Investigate", inspectEvidence], ["Audit integrity", () => props.onInspect("audit")],
          ["Findings", () => props.onInspect("findings")], ["24 h replay", () => onSwitch(urgent ? replayKey(urgent) : undefined)],
        ]}
        routes={[
          [["Audit triggers", "Evidence protection"], ["Open trail health", () => props.onInspect("health")]],
          [["Latest scan coverage"], ["Inspect scan", () => open(investigation("Last scan", d))]],
          [["Notice routing", "Failed notices"], ["Review notices", () => open(investigation("Notice failures", d))]],
        ]} />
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
                <button className="clearcase" onClick={investigate}>
                  <Icon name={pendingFindings ? "TriangleAlert" : "ShieldCheck"} />
                  <b>{pendingFindings ? pendingFindings.title : worker?.attention ? worker.headline : partial ? "Coverage incomplete" : "No new priority signal"}</b>
                  <p>{pendingFindings ? pendingFindings.since + " Open Findings to check and acknowledge them." : worker?.attention ? "Compare " + (worker.peak ? "the " + clock(worker.peak[0], false) + " traffic peak" : "the affected period") + " with application activity. Open the minute breakdown to check the timing." : d.current?.still_open ? "No serious finding is open." : "Open findings could not be read. Check them in Findings."}</p>
                </button>
              )}
              <div className="btnrow">
                <button className="primary" onClick={investigate}>
                  {urgent ? "Investigate" : pendingFindings ? "Open findings" : worker?.attention ? "Investigate" : "Coverage"}
                </button>
                <button className="primary quiet" onClick={() => void onSwitch(replayKey(urgent))}>
                  <Icon name="History" />
                  {worker?.attention && !urgent ? "App replay" : "Replay"}
                </button>
              </div>
            </div>
          </section>
          <Timeline {...panel} />
          <Signals {...panel} />
          <Crawlers {...panel} />
        </div>
        <Controls onInspect={props.onInspect} d={d} open={open} paused={paused} stale={stale} />
      </div>
      {detail && <Inspector snapshot={detail.snapshot} props={props} detail={detail} close={() => inspect(null)} />}
    </div>
  );
}
