import React, { useEffect, useRef, useState } from "react";
import { Icon } from "../operations/wall/Icon";
import { type Summary, type Filters, type Log, colors, kinds, labels, when, day } from "./model";
import { Facts, Tag } from "./Panels";

export type Journal = { events: Log[]; next?: string };
type Props = {
  s: Summary;
  initial: Filters;
  web: boolean;
  load: (filters: Filters) => Promise<Journal>;
  download: (filters: Filters) => Promise<{ csv: string }>;
};
const sourceLabels = {
  ...labels,
  billing: "Railway · database",
  redis: "Railway · cache",
  db: "Neon · TradeApp",
  ops: "Neon · operations",
  aws: "AWS · jobs",
};
const results = Object.fromEntries(Object.keys(colors).map((k) => [k, k]));
function Choice({
  title,
  items,
  selected,
  set,
}: {
  title: string;
  items: Record<string, string>;
  selected?: string;
  set: (v: string) => void;
}) {
  return (
    <label className="select">
      <select aria-label={title} value={selected ?? ""} onChange={(e) => set(e.target.value)}>
        <option value="">{title}</option>
        {Object.entries(items).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}
const details = (o: unknown): string =>
  o && typeof o === "object"
    ? Object.entries(o)
        .map(([key, v]) => key.replaceAll("_", " ") + " " + details(v))
        .join(" · ")
    : String(o ?? "—");

export function BackupLogs({ s, initial, web, load, download }: Props) {
  const [filters, setFilters] = useState<Filters>(initial),
    [run, setRun] = useState(initial.run ?? "");
  const [history, remember] = useState<Filters[]>([]),
    [data, setData] = useState<Journal | null>(null);
  const [id, select] = useState<number>(),
    [notice, tell] = useState(""),
    [busy, setBusy] = useState(false);
  const target = useRef<HTMLElement>(null);
  const [anchor] = useState(s.now);
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  }, [load]);
  useEffect(() => {
    let cancelled = false;
    latest
      .current(filters)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch(() => {
        if (!cancelled) tell("Could not read Backup Logs. Check permissions and reload.");
      });
    return () => {
      cancelled = true;
    };
  }, [filters]);
  function filter(next: Filters) {
    setData(null);
    select(undefined);
    tell("");
    setFilters(next);
  }
  function change(f: Filters) {
    remember([]);
    filter({ ...f, cursor: undefined });
  }
  function find(r: string) {
    setRun(r);
    change({ run: r });
  }
  function pick(k: number) {
    select(k);
    if (window.innerWidth < 940) target.current?.scrollIntoView({ block: "start" });
  }
  const active = data?.events.find((e) => e.seq === id) ?? data?.events[0];
  async function save() {
    setBusy(true);
    try {
      const { csv } = await download({ ...filters, cursor: undefined });
      const href = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
      const el = document.createElement("a");
      el.href = href;
      el.download = "TradeApp-Backup-Logs.csv";
      document.body.append(el);
      el.click();
      el.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10000);
      tell("CSV export recorded. Times in this file are UTC.");
    } catch {
      tell("Export could not complete. Narrow to 2,000 events or fewer and check access.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <div className="panel toolbar">
        <form
          className="search row"
          onSubmit={(e) => {
            e.preventDefault();
            change({ ...filters, run: run.trim() });
          }}
        >
          <input
            aria-label="Run ID"
            placeholder="Exact run ID"
            value={run}
            onChange={(e) => setRun(e.target.value)}
            maxLength={64}
          />
          <button aria-label="Search logs" className="square" type="submit">
            <Icon name="Search" />
          </button>
        </form>
        <Choice
          title="All sources"
          items={sourceLabels}
          selected={filters.source}
          set={(source) => change({ ...filters, source })}
        />
        <Choice
          title="All outcomes"
          items={results}
          selected={filters.result}
          set={(result) => change({ ...filters, result })}
        />
        <Choice title="All events" items={kinds} selected={filters.kind} set={(kind) => change({ ...filters, kind })} />
        <Choice
          title="All time"
          items={Object.fromEntries(
            [1, 7, 30].map((n) => [anchor - n * day, "Last " + n + (n === 1 ? " day" : " days")]),
          )}
          selected={String(filters.start ?? "")}
          set={(v) => change({ ...filters, start: Number(v) })}
        />
        <button className="link" onClick={() => find("")}>
          Clear
        </button>
        <button className="square" aria-label="Reload logs" onClick={() => filter({ ...filters })}>
          <Icon name="RefreshCw" />
        </button>
        {web && (
          <button className="btn push" onClick={save} disabled={busy || !data?.events.length}>
            <Icon name="FileText" />
            Export CSV
          </button>
        )}
      </div>
      {notice && (
        <p className="control-msg" role="status">
          {notice}
        </p>
      )}
      <div className="loggrid">
        <section className="panel">
          <div className="logrow th">
            <span>Time · SAST</span>
            <span>Source</span>
            <span>Backup event</span>
            <span>Outcome</span>
            <i />
          </div>
          {data?.events.map((e) => (
            <button
              className={"logrow tr " + (e.seq === active?.seq ? "chosen" : "")}
              key={e.seq}
              onClick={() => pick(e.seq)}
            >
              <span>
                <time>{new Date((e.occurred + 7200) * 1000).toISOString().slice(11, 19)}</time>
                <small>{when(e.occurred, false)}</small>
              </span>
              <span>{labels[e.source] ?? e.source}</span>
              <span className="summary">
                {kinds[e.kind]}
                <small>{e.detail.problem ?? e.detail.stage?.replaceAll("_", " ") ?? e.run.slice(0, 16)}</small>
              </span>
              <Tag color={colors[e.result]} text={e.result} />
              <span className="chev">›</span>
            </button>
          ))}
          {!data && !notice && <p className="pad">Reading dedicated backup logs…</p>}
          {data && !active && <p className="pad">No matching events. Adjust the filters or check the collector.</p>}
          <div className="spread footrow">
            <button
              className="link"
              disabled={!history.length}
              onClick={() => {
                filter(history[history.length - 1]);
                remember(history.slice(0, -1));
              }}
            >
              Previous
            </button>
            <small>Page {history.length + 1}</small>
            <button
              className="link"
              disabled={!data?.next}
              onClick={() => {
                remember([...history, filters]);
                filter({ ...filters, cursor: data?.next });
              }}
            >
              Next
            </button>
          </div>
        </section>
        <aside className="panel detail-card" ref={target}>
          <div className="head line">
            <h2>Event details</h2>
            {active && <Tag text={active.result} color={colors[active.result]} />}
          </div>
          {active && (
            <>
              <div className="detailtitle">
                <h2>{kinds[active.kind]}</h2>
                <p>{active.detail.problem ?? active.detail.stage?.replaceAll("_", " ") ?? labels[active.source]}</p>
              </div>
              <div className="event-facts">
                <Facts
                  pairs={[
                    ["Event", active.seq],
                    ["Source", labels[active.source] ?? active.source],
                    ["Recorded by", active.actor],
                    ["Run ID", active.run || "—"],
                    ["Time · SAST", when(active.occurred)],
                    ["Duration", active.detail.duration != null ? active.detail.duration + "s" : "—"],
                  ]}
                />
                <p className="entry-fields">{details(active.detail)}</p>
                {active.result === "failed" && (
                  <div className="callout">
                    <b>Next check</b>Preserve the last verified copy. Review the failed stage and rerun only after
                    correcting the cause.
                  </div>
                )}
              </div>
              {active.run && (
                <>
                  <div className="head">
                    <h2>Run timeline</h2>
                    <button className="link" onClick={() => find(active.run)}>
                      Filter run
                    </button>
                  </div>
                  <div className="timeline">
                    {data?.events
                      .filter(
                        (e) =>
                          e.run === active.run ||
                          (!!e.detail.attempt && e.detail.attempt === active.detail.attempt),
                      )
                      .reverse()
                      .map((e) => (
                        <button key={e.seq} onClick={() => pick(e.seq)} className={"step " + colors[e.result]}>
                          <Icon name="History" />
                          <span>
                            {kinds[e.kind]}
                            <small>{e.result}</small>
                          </span>
                          <time className="push">{when(e.occurred)}</time>
                        </button>
                      ))}
                  </div>
                </>
              )}
            </>
          )}
        </aside>
      </div>
      <div className="fine spread wrap">
        <span>Dedicated journal · Append only · SAST · Filter a run for its full history</span>
        <span>
          {s.integrity
            ? (s.integrity.valid ? "Recent links checked" : "Integrity check failed") + " · " + when(s.integrity.at)
            : "Integrity check pending"}
        </span>
      </div>
    </div>
  );
}
