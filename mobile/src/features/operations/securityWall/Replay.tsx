import React, { useEffect, useMemo, useRef, useState } from "react";
import { Icon, type Glyph } from "../wall/Icon";
import {
  type Dataset,
  type Reading,
  advisory,
  clock,
  dateLabel,
  edgeNote,
  events,
  eventTitle,
  linked,
  number,
  priority,
  recordsAt,
  relatedEvents,
  replaySummary,
  replayTarget,
  sourceName,
  tone,
  usable,
} from "./model";
import { replayStyle } from "./replayStyle";
import { incidentFacts } from "./investigation";
import { eventFacts } from "./response";

type Props = { data: Dataset; logo: string; onExit: () => void; demo?: boolean; focus?: string };
type Filter = "All" | "Identity" | "App" | "Edge";
const modes: Filter[] = ["All", "Identity", "App", "Edge"];
const filters: Record<Filter, (r: Reading) => boolean> = {
  All: () => true,
  Identity: (r) => r.feed === "audit",
  App: (r) => r.feed === "threats" || r.feed === "findings",
  Edge: (r) => r.feed === "edge",
};
const lines: [string, Glyph, string, (r: Reading) => boolean][] = [
  [
    "Firewall",
    "Cloud",
    "blue",
    (r) => r.feed === "edge" && !r.kind.startsWith("crawler") && r.kind !== "ddos",
  ],
  ["AI crawlers", "ScanEye", "amber", (r) => r.kind.startsWith("crawler")],
  ["Sign-in failures", "KeyRound", "red", (r) => r.kind === "failure"],
  ["App detections", "ShieldCheck", "green", (r) => r.feed === "threats" && r.kind !== "closed"],
];
function PlaybackButton({
  name,
  icon,
  onClick,
  disabled = false,
}: {
  name: string;
  icon: Glyph;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button className="r-btn r-icon" aria-label={name} title={name} onClick={onClick} disabled={disabled}>
      <Icon name={icon} />
    </button>
  );
}
type TrackWindow = {
  data: Dataset;
  rows: Reading[];
  lo: number;
  hi: number;
};

// The playhead moves independently of the four 96-bin charts.
const Lanes = React.memo(function Lanes({ data, rows, lo, hi }: TrackWindow) {
  return (
    <>
      {lines.map(([name, , colour, match], i) => {
        const missing = i < 2
          ? !usable(data, i ? "crawlers" : "firewall")
          : data.sources[i === 2 ? "audit" : "threats"] === "unavailable";
        const bins = Array<number>(96).fill(0);
        if (!missing) {
          for (const r of rows)
            if (r.at >= lo && r.at <= hi && match(r))
              bins[Math.min(95, Math.floor((96 * (r.at - lo)) / (hi - lo)))] += r.amount ?? 1;
        }
        const max = Math.max(...bins);
        return (
          <div className={"r-lane " + colour} key={name}>
            {missing ? (
              <span>No samples</span>
            ) : (
              <svg viewBox="0 0 960 32" preserveAspectRatio="none" aria-label={name + " · Peak " + number(max)}>
                {bins.map((n, j) => {
                  if (n <= 0) return null;
                  const height = Math.max(3, 29 * Math.sqrt(n / max));
                  return (
                    <rect key={j} x={j * 10 + 1} y={31 - height} width="7.6" height={height} rx="1.5" fill="currentColor" />
                  );
                })}
              </svg>
            )}
          </div>
        );
      })}
    </>
  );
});
function TimeTrack({ data, rows, at, lo, hi, seek }: TrackWindow & { at: number; seek: (at: number) => void }) {
  const cursor = (100 * (at - lo)) / (hi - lo);
  return (
    <div className="r-time">
      <div className="r-labels">
        {lines.map(([name, ic, colour]) => (
          <div key={name}>
            <span className={colour}>
              <Icon name={ic} />
            </span>
            {name}
          </div>
        ))}
      </div>
      <div className="r-graph">
        <Lanes data={data} rows={rows} lo={lo} hi={hi} />
        <div className="r-shade" style={{ left: cursor + "%" }} />
        <span className="r-needle" style={{ left: cursor + "%" }} />
        <div className="r-times">
          {Array.from({ length: 7 }, (_, j) => (
            <span key={j}>{clock(lo + (j * (hi - lo)) / 6, false)}</span>
          ))}
        </div>
        <input
          className="r-scrub"
          aria-label="Replay time"
          aria-valuetext={dateLabel(at) + " " + clock(at) + " SAST"}
          type="range"
          min={lo}
          max={hi}
          value={Math.round(at)}
          step={1}
          onChange={(ev) => seek(Number(ev.target.value))}
        />
      </div>
    </div>
  );
}
const title = eventTitle;
const refLabel = (r: Reading) =>
  r.account ? "Account " + r.account.slice(0, 8) : r.case ? "Case " + r.case.slice(0, 8) : sourceName[r.feed];
const EventRow = React.memo(function EventRow({ r, active, select }: {
  r: Reading; active: boolean; select: (r: Reading) => void;
}) {
  return (
    <button className="r-event" aria-current={active ? "step" : undefined} onClick={() => select(r)}>
      <span className={"r-ind " + tone(r)} />
      <span className="r-desc">
        <b>{title(r)}</b>
        <small>
          {refLabel(r)}
          {r.amount != null ? " · " + number(r.amount) : ""}
        </small>
      </span>
      <time>{clock(r.at)}</time>
    </button>
  );
});
function jump(list: Reading[], at: number, dir: number) {
  if (dir < 0) {
    let i = recordsAt(list, at);
    while (i >= 0 && list[i].at >= at) i--;
    return list[i]?.at;
  }
  return list[recordsAt(list, at) + 1]?.at;
}
export function Replay({ data, logo, onExit, demo = false, focus }: Props) {
  const all = useMemo(() => events(data), [data]);
  const target = useMemo(
    () => replayTarget(all, focus),
    [all, focus],
  );
  const initial = useMemo(() => focus ? target : priority(all) ?? all[0], [target, all, focus]);
  const [at, setAt] = useState(initial?.at ?? data.start),
    [pick, setPick] = useState<Reading | undefined>(initial);
  const [filter, filterBy] = useState<Filter>("All"),
    [scope, follow] = useState<Reading | null>(null);
  const [play, run] = useState(false),
    [speed, rate] = useState(1),
    [zoom, zoomTo] = useState<number | null>(null);
  const [full, isFull] = useState(false),
    [showInfo, info] = useState(false);
  const ref = useRef<HTMLDivElement>(null),
    sheet = useRef<HTMLDialogElement>(null);
  const list = useMemo(
    () => all.filter((r) => (scope ? linked(scope, r) : filters[filter](r))),
    [all, scope, filter],
  );
  const lo = zoom == null ? data.start : Math.max(data.start, Math.min(zoom - 1800, data.end - 3600)),
    hi = zoom == null ? data.end : lo + 3600;
  const cursor = recordsAt(list, at);
  const active = pick && pick.at === at && list.includes(pick) ? pick : list[cursor];
  const related = useMemo(() => relatedEvents(all), [all]);
  const summary = useMemo(() => replaySummary(list), [list]);
  const same = active ? related(active, at) : 0;
  const before = jump(list, at, -1),
    after = jump(list, at, 1);
  const scroll = useRef<HTMLDivElement>(null);
  // Keep the newest event in view without remounting up to 79 unchanged rows.
  React.useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [cursor, list]);
  const seek = React.useCallback((time: number, r?: Reading) => {
    run(false);
    setAt(Math.max(data.start, Math.min(time, data.end)));
    setPick(r);
    if (zoom != null && (time < lo || time > hi)) zoomTo(time);
  }, [data.start, data.end, zoom, lo, hi]);
  const select = React.useCallback((e: Reading) => seek(e.at, e), [seek]);
  const toggle = () => {
    if (!list.length) return;
    if (!play && after == null) select(list[0]);
    run(!play);
  };
  const setFull = async () => {
    if (!ref.current) return;
    try {
      if (document.fullscreenElement === ref.current) await document.exitFullscreen();
      else await ref.current.requestFullscreen();
    } catch {
      isFull((v) => !v);
    }
  };
  useEffect(() => {
    if (!play) return;
    const id = setTimeout(() => {
      if (after == null) {
        run(false);
        return;
      }
      setPick(undefined);
      setAt(after);
      if (zoom != null && (after > hi || after < lo)) zoomTo(after);
      if (after >= list[list.length - 1].at) run(false);
    }, 2000 / speed);
    return () => clearTimeout(id);
  }, [play, speed, after, lo, hi, list, zoom]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) run(false);
    };
    const change = () => isFull(document.fullscreenElement === ref.current);
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("fullscreenchange", change);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("fullscreenchange", change);
    };
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || sheet.current?.open) return;
      if (e.key === "Escape" && !document.fullscreenElement) {
        if (full) isFull(false);
        else onExit();
        return;
      }
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const target = e.key === "ArrowRight" ? after : before;
        if (target != null) seek(target);
      }
      if ((e.key === " " && (e.target as HTMLElement)?.tagName !== "BUTTON") || e.key.toLowerCase() === "p") {
        e.preventDefault();
        toggle();
      }
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  });
  const showScope = (r: Reading | null) => {
    run(false);
    filterBy("All");
    follow(r);
    if (r) {
      const first = all.find((e) => linked(r, e));
      if (first) select(first);
    }
  };
  const tabs = (f: Filter) => {
    filterBy(f);
    follow(null);
    const first = all.find(filters[f]);
    if (first) select(first);
    else seek(data.start);
  };
  const last = active?.case ? summary.resolution(active.case, at) : null;
  const partial = Object.values(data.sources).some((x) => x !== "available");
  const history = list.slice(Math.max(0, cursor - 79), cursor + 1).reverse();
  return (
    <div ref={ref} className={"sec-replay" + (full ? " r-full" : "")}>
      <style>{replayStyle}</style>
      <div className="r-header">
        <div className="r-brand">
          <img alt="TradeApp" src={logo} />
          <div>
            <b>Security NOC</b>
            <small>24-hour replay</small>
          </div>
        </div>
        <div className="r-date">
          <span className="r-pill">
            <span className="r-ind blue" />
            {focus && !target ? (
              <span className="r-warning">No unique match · Full replay</span>
            ) : demo ? (
              "Simulated replay"
            ) : (
              "Historical · Read only"
            )}
          </span>
          <small>
            {dateLabel(data.start)} – {dateLabel(data.end)} · SAST
          </small>
        </div>
        <div className="r-tools">
          <button
            className="r-btn"
            onClick={() => {
              run(false);
              sheet.current?.showModal();
              info(true);
            }}
          >
            <Icon name="Info" />
            Coverage
          </button>
          <PlaybackButton icon={full ? "Minimize" : "Maximize"} name="Toggle full screen" onClick={setFull} />
          <button className="r-btn r-home" onClick={onExit}>
            <Icon name="ShieldCheck" />
            Security wall
          </button>
        </div>
      </div>
      <div className="r-content">
        <section className="r-card r-editor">
          <div className="r-toolbar">
            <h2>
              <Icon name="History" />
              Activity timeline
            </h2>
            <small className="r-resolution">
              {zoom == null ? "15 min bins" : "37.5 sec bins"} · Independent scales
            </small>
            <div className="r-toggle">
              <button aria-pressed={zoom == null} onClick={() => zoomTo(null)}>
                24 hours
              </button>
              <button aria-pressed={zoom != null} onClick={() => zoomTo(at)}>
                1 hour
              </button>
            </div>
          </div>
          <TimeTrack data={data} rows={all} at={at} lo={lo} hi={hi} seek={seek} />
          <div className="r-transport">
            <div className="r-cluster">
              <PlaybackButton
                icon="Start"
                name="First event"
                disabled={!list.length}
                onClick={() => select(list[0])}
              />
              <PlaybackButton
                icon="StepBack"
                name="Previous event"
                disabled={before == null}
                onClick={() => before != null && seek(before)}
              />
              <button className="r-btn r-play" disabled={!list.length} onClick={toggle}>
                <Icon name={play ? "Pause" : "Play"} />
                {play ? "Pause" : after == null ? "Replay" : "Play"}
              </button>
              <PlaybackButton
                icon="StepForward"
                name="Next event"
                disabled={after == null}
                onClick={() => after != null && seek(after)}
              />
              <button
                className="r-btn r-speed"
                title="Change playback speed"
                onClick={() => rate(speed === 4 ? 1 : speed * 2)}
              >
                {speed}×
              </button>
            </div>
            <div className="r-now">
              <b>{clock(at)}</b>
              <small>{dateLabel(at)} · SAST</small>
            </div>
            <small className="r-progress">
              {list.length
                ? number(cursor + 1) + " of " + number(list.length) + " events"
                : "No events in selection"}
            </small>
          </div>
        </section>
        <div className="r-lower">
          <section className="r-card r-records">
            <div className="r-panelhead">
              <h2>
                <Icon name="ListChecks" />
                {scope ? "Related events" : "Event log"}
              </h2>
              {scope ? (
                <button className="r-btn" onClick={() => showScope(null)}>
                  Show all
                </button>
              ) : (
                <div className="r-toggle">
                  {modes.map((f) => (
                    <button key={f} aria-pressed={filter === f} onClick={() => tabs(f)}>
                      {f}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="r-scroll" ref={scroll} key={scope ? "related" : filter}>
              {history.map((r, i) => (
                <EventRow key={cursor - i} r={r} active={active === r} select={select} />
              ))}
              {!history.length && (
                <p>
                  {list.length
                    ? "Move to the first event to inspect evidence."
                    : "No recorded events in this selection. Check coverage."}
                </p>
              )}
              {cursor >= 80 && (
                <button className="r-btn" onClick={() => select(list[cursor - 80])}>
                  Earlier events
                </button>
              )}
            </div>
          </section>
          <section className="r-card r-evidence">
            <div className="r-panelhead">
              <h2>
                <Icon name="FileSearch" />
                Event details
              </h2>
              <small>{active ? clock(active.at) : "No selection"}</small>
            </div>
            {active ? (
              <div className="r-detail">
                <div className={"r-kicker " + tone(active)}>
                  <span className="r-ind" />
                  {sourceName[active.feed]}
                </div>
                <h3>{title(active)}</h3>
                <p>{advisory(active)}</p>
                {active.case && active.account && <small>Case · {active.case}</small>}
                <dl>
                  {[...eventFacts(active), ...incidentFacts(active)].map(([key, value]) => (
                    <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
                  ))}
                  <div>
                    <dt>{active.account ? "Account" : active.case ? "Case" : "Scope"}</dt>
                    <dd>{active.account ?? active.case ?? (active.feed === "edge" ? "Sampled minute" : "Account unknown")}</dd>
                  </div>
                  <div>
                    <dt>{active.amount != null ? "Count" : "Source alias"}</dt>
                    <dd>{active.amount != null ? number(active.amount) : (active.source ?? "—")}</dd>
                  </div>
                  <div>
                    <dt>Action</dt>
                    <dd>
                      {active.action ??
                        (active.kind === "ack"
                          ? "Acknowledged"
                          : active.kind === "closed"
                            ? "Closed"
                            : active.kind === "revoked"
                              ? "Revoked"
                              : "Recorded")}
                    </dd>
                  </div>
                </dl>
                {(active.account || active.case) && (
                  <button
                    className="r-btn r-focus"
                    onClick={() =>
                      showScope(scope ? null : active.account ? { ...active, case: undefined } : active)
                    }
                  >
                    <Icon name="GitBranch" />
                    {scope ? "Show all events" : active.account ? "Follow account" : "Follow case"}
                  </button>
                )}
                {!scope && active.account && active.case && (
                  <button
                    className="r-btn r-focus"
                    onClick={() => showScope({ ...active, account: undefined })}
                  >
                    <Icon name="FileSearch" /> Follow case
                  </button>
                )}
              </div>
            ) : (
              <p>Choose a recorded event to see the evidence at that time.</p>
            )}
          </section>
          <section className="r-card r-outcome">
            <div className="r-panelhead">
              <h2>
                <Icon name="ClipboardCheck" />
                At this point
              </h2>
            </div>
            <div className="r-detail">
              <b>{last ? title(last) : active ? title(active) : "No recorded activity"}</b>
              <p>
                {scope
                  ? "Following " +
                    refLabel(scope) +
                    ". Only observations at or before the cursor are included."
                  : active?.account
                    ? number(same) + " related records so far. Matching accounts can have multiple sessions."
                    : active?.feed === "edge"
                      ? "A minute can include overlapping firewall actions. No account is inferred from an edge event."
                      : "Choose an account or case to isolate its sequence."}
              </p>
              <div className="r-results">
                {[
                  ["Failed passwords", "failure"],
                  ["Sign-in locks", "lock"],
                  ["Logins after failures", "after"],
                  ["Sessions revoked", "revoked"],
                ].map(([name, key]) => (
                  <div key={key}>
                    <span>{name}</span>
                    <b>
                      {data.sources.audit === "unavailable" || filter === "Edge" || filter === "App"
                        ? "—"
                        : number(summary.count(key, at))}
                    </b>
                  </div>
                ))}
              </div>
              <button
                className="r-coverage"
                onClick={() => {
                  run(false);
                  sheet.current?.showModal();
                  info(true);
                }}
              >
                <span className={"r-ind " + (partial ? "amber" : "blue")} />
                {partial ? "Partial app history" : "Source coverage"} · Edge {edgeNote(data).toLowerCase()}
              </button>
            </div>
          </section>
        </div>
      </div>
      <dialog ref={sheet} onClose={() => info(false)} aria-label="Replay coverage">
        {showInfo && (
          <div className="r-detailsheet">
            <div className="r-panelhead">
              <h2>Replay coverage</h2>
              <PlaybackButton icon="X" name="Close" onClick={() => sheet.current?.close()} />
            </div>
            <p>
              {demo
                ? "This is a simulated 24-hour incident exercise."
                : "This snapshot contains the latest available records within the requested 24 hours."}{" "}
              Replay is read-only. Playback moves between recorded times every two seconds at 1× and skips
              quiet periods. The chart gives full-window context. The event log and counts stop at the cursor.
            </p>
            <div className="r-results">
              {Object.entries(data.sources).map(([key, v]) => (
                <div key={key}>
                  <span>{sourceName[key as keyof typeof sourceName]}</span>
                  <b>{v}</b>
                </div>
              ))}
              {(["firewall", "crawlers", "traffic"] as const).map((k) => (
                <div key={k}>
                  <span>Cloudflare · {k}</span>
                  <b>{data.edge[k]?.status ?? edgeNote(data)}</b>
                </div>
              ))}
            </div>
            <p>
              Limited reads omit records. An unavailable source cannot establish a clean period. Cloudflare
              events may be sampled. User-agent matches only suggest crawler traffic. Each lane has its own
              square-root scale. A matching alias alone cannot prove a session link.
            </p>
            <p>
              Use the left and right keys to step between events, P to play or pause, and Esc to return. Drag
              any timeline row to seek. The range control also supports the keyboard.
            </p>
          </div>
        )}
      </dialog>
    </div>
  );
}
