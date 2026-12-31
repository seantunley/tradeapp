import React, { useState } from "react";
import { colors, RouteArt, SymbolIcon } from "./RouteArt";
import { isCurrent, type Route, type RouteId } from "./routes";
import { day, kinds, sourceKey, systems, trail, when, type Summary } from "./model";
import { Details, type Nav } from "./Panels";

const filters = [
  ["all", "All routes"],
  ["ok", "Checked"],
  ["saved", "Captured"],
  ["bad", "Needs attention"],
] as const;
type Filter = (typeof filters)[number][0];
function matches(r: Route, f: Filter) {
  return f === "all" || (f === "bad" ? !isCurrent(r) : r.tone === f);
}

function Pill({ route: r }: { route: Route }) {
  return (
    <span className={"bm-pill bm-" + r.tone}>
      <SymbolIcon name={r.tone === "ok" ? "check" : r.tone === "saved" ? "store" : "bad"} />
      {r.status}
    </span>
  );
}

function Wire({ route: r, branch, inspect }: { route: Route; branch: number; inspect: (id: RouteId) => void }) {
  const y = branch === 1 ? 100 : branch === 2 ? 0 : 50;
  const path =
    branch === 1
      ? "M0 100 H5 Q8 100 8 86 V64 Q8 50 11 50 H98"
      : branch === 2
        ? "M0 0 H5 Q8 0 8 14 V36 Q8 50 11 50 H98"
        : "M0 50H98";
  return (
    <button
      type="button"
      className="bm-link"
      tabIndex={-1}
      onClick={() => inspect(r.id)}
      aria-label={r.target + " · " + r.time}
    >
      <svg
        className="bm-wire"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
      >
        <path
          d={path}
          opacity=".8"
          vectorEffect="non-scaling-stroke"
          strokeWidth="1.6"
          strokeDasharray={isCurrent(r) ? undefined : "5 5"}
        />
        {isCurrent(r) && (
          <path
            className="bm-motion"
            d={path}
            strokeWidth="3.6"
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
            strokeDasharray="4 126"
          />
        )}
      </svg>
      <span className="bm-start" style={{ top: "calc(" + y + "% - 3px)" }} />
      <span className="bm-tip" />
      <span className="bm-time">
        {r.time}
        <small>{r.ago}</small>
      </span>
    </button>
  );
}

export function BackupMap({ routes, inspect, cape = false }: {
  routes: Route[]; inspect: (id: RouteId | "database") => void; cape?: boolean;
}) {
  const [filter, set] = useState<Filter>("all");
  const [compact, narrow] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.("(max-width:760px)").matches,
  );
  React.useEffect(() => {
    if (!window.matchMedia) return;
    const media = window.matchMedia("(max-width:760px)");
    const update = () => narrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const visible = routes.filter((r) => matches(r, filter));
  const fork = !compact && visible.some((r) => r.id === "db") && visible.some((r) => r.id === "vault");
  return (
    <section className="bm-area bm-frame" aria-label="Backup map">
      <div className="bm-tools">
        <h2>
          <SymbolIcon name="map" />
          Backup map
        </h2>
        <div className="bm-filter">
          {filters.map(([key, name]) => (
            <button
              key={key}
              aria-pressed={filter === key}
              className={"bm-chip bm-" + key + (filter === key ? " bm-active" : "")}
              onClick={() => set(key)}
            >
              {key !== "all" && <i className="bm-dot" />}
              {name} <b>{routes.filter((r) => matches(r, key)).length}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="bm-map">
        <div className="bm-grouphead">
          <span>
            <SymbolIcon name="server" />
            {cape ? "Cape Town dev" : "Site One"}
          </span>
          <span>
            <SymbolIcon name="clock" />
            {cape ? "Last copy · SAST" : "Last successful backup"}
          </span>
          <span>
            <SymbolIcon name="store" />
            Backup destinations
          </span>
        </div>
        {!visible.length && (
          <p className="pad">
            No matching routes.{" "}
            <button className="link" onClick={() => set("all")}>
              Show all routes
            </button>
          </p>
        )}
        {visible.map((r) => {
          const branch = fork && r.id === "db" ? 1 : fork && r.id === "vault" ? 2 : 0;
          return (
            <div key={r.id} className={"bm-route bm-" + r.tone + (branch === 1 ? " bm-fork" : "")}>
              {branch === 2 ? (
                <span />
              ) : (
                <button
                  className={"bm-tile" + (branch ? " bm-tall" : "")}
                  style={{ "--accent": colors[r.art] } as React.CSSProperties}
                  onClick={() => inspect(branch ? "database" : r.id)}
                >
                  <RouteArt name={r.art} />
                  <span>
                    <b>{r.title}</b>
                    <small>{r.source}</small>
                    {branch === 1 && <span className="bm-branchpill">2 backup routes</span>}
                  </span>
                </button>
              )}
              <Wire route={r} branch={branch} inspect={inspect} />
              <button
                className="bm-dest"
                aria-label={[r.title, r.target, r.status, r.time, r.ago].join(", ")}
                onClick={() => inspect(r.id)}
              >
                <RouteArt name={r.box} />
                <span>
                  <b>{r.target}</b>
                  <small>{r.destination}</small>
                </span>
                <Pill route={r} />
                <SymbolIcon name="right" />
              </button>
            </div>
          );
        })}
      </div>
      <div className="bm-mapfoot">
        <span className="bm-legend">
          <i />
          Checked
        </span>
        <span className="bm-legend">
          <i style={{ borderColor: "var(--blue)" }} />
          Captured
        </span>
        <span className="bm-legend">
          <i className="bm-dashed" />
          Missing or stale
        </span>
        <span className="bm-hint">Select a route to inspect its recovery point</span>
      </div>
    </section>
  );
}

export function CoverageMenu({ s, routes, nav }: { s: Summary; routes: Route[]; nav: Nav }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState(14);
  return (
    <details className="bm-coverage" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="bm-label">
          <SymbolIcon name="calendar" />
          Backup coverage
        </span>
        <span className="bm-summaryInfo">
          <span className="bm-meter">
            {routes.map((r) => (
              <i key={r.id} className={"bm-" + r.tone} />
            ))}
          </span>
          {routes.filter(isCurrent).length} of {routes.length} current
        </span>
        <SymbolIcon name="down" />
      </summary>
      {open && (
        <div className="bm-history">
          <div className="spread wrap">
            <small>
              {when(s.now - (days - 1) * day, false)} – {when(s.now, false)} · Grey means no recorded event
            </small>
            <div className="segment">
              {[14, 30].map((n) => (
                <button
                  key={n}
                  onClick={() => setDays(n)}
                  aria-pressed={days === n}
                  className={n === days ? "active" : ""}
                >
                  {n} days
                </button>
              ))}
            </div>
          </div>
          <div className="bm-scroll">
            <div className="bm-days">
              <b>Recovery target</b>
              {Array.from({ length: days }, (_, i) => (
                <small key={i}>{new Date((s.now + 7200 - (days - i - 1) * day) * 1000).getUTCDate()}</small>
              ))}
            </div>
            {routes.map((r) => (
              <div key={r.id} className="bm-days">
                <button onClick={() => nav.inspect(r.id)}>{r.target}</button>
                {trail(s, r.id, days).map(({ color, entry, at }) => {
                  const title =
                    r.target +
                    " · " +
                    when(at, false) +
                    " · " +
                    (entry ? (kinds[entry.kind] ?? entry.kind) + " " + entry.result : "No recorded event");
                  return (
                    <button
                      key={at}
                      className={"bm-cell " + color}
                      aria-label={title}
                      title={title}
                      onClick={() => (entry?.run ? nav.logs({ run: entry.run }) : nav.inspect(r.id))}
                    />
                  );
                })}
              </div>
            ))}
          </div>
          {s.history_limited && <p>Showing the latest 750 events. Open Backup logs for older records.</p>}
          <small>Green restored · Blue captured · Purple retried · Red failed · Amber started · All times SAST</small>
        </div>
      )}
    </details>
  );
}

export function RouteDetails({
  id,
  routes,
  s,
  nav,
  inspect,
}: {
  id: RouteId | "database";
  routes: Route[];
  s: Summary;
  nav: Nav;
  inspect: (id: RouteId) => void;
}) {
  if (id === "database")
    return (
      <>
        <p>Choose a recovery route</p>
        {routes
          .filter((r) => r.art === "db")
          .map((r) => (
            <button className="bm-choice" key={r.id} onClick={() => inspect(r.id)}>
              <span>
                {r.target}
                <small>
                  {r.destination} · {r.time}
                </small>
              </span>
              <Pill route={r} />
            </button>
          ))}
      </>
    );
  const r = routes.find((item) => item.id === id)!;
  const key = sourceKey(id);
  const data = s.sources[key]?.data;
  const proof = data?.recovery;
  const finding = s.alerts.find((item) => item.source === key);
  const amount =
    data?.offsite && data.loaded != null
      ? data.loaded.toLocaleString() + " loaded · " + data.expired + " expired"
      : data?.offsite && data.rows != null
        ? data.rows.toLocaleString() + " rows · " + data.tables + " tables"
        : id === "media" && proof?.objects != null
          ? proof.objects.toLocaleString() + " archived · " + (proof.mirrored ?? "—") + " on standby"
          : id === "vault" && proof?.rows != null
            ? proof.rows.toLocaleString() + " rows · " + proof.tables + " tables"
            : data?.count != null
              ? data.count + (id === "web" ? " releases" : " snapshots")
              : undefined;
  return (
    <>
      <div className="spread">
        <small>{r.source}</small>
        <Pill route={r} />
      </div>
      <div className={"bm-journey bm-" + r.tone}>
        <span>
          <RouteArt name={r.art} />
          {r.source}
        </span>
        <SymbolIcon name="arrow" />
        <span>
          <RouteArt name={r.box} />
          {r.target}
        </span>
      </div>
      <div className="spread">
        <small>Destination</small>
        <b>{r.destination}</b>
      </div>
      <div className="spread">
        <small>{r.preview ? "Simulated capture" : "Last success"}</small>
        <b>{r.at ? r.time + " SAST" : "Unconfirmed"}</b>
      </div>
      <div className="spread">
        <small>{!r.at && r.status === "Failed" ? "Failed attempt" : !r.at && r.status === "Blocked" ? "Cause" : "Backup age"}</small>
        <b>{r.ago}</b>
      </div>
      <div className="spread">
        <small>{id === "web" ? "Verification" : "Stale after"}</small>
        <b>{r.threshold}</b>
      </div>
      {r.preview ? (
        <p className="bm-note" role="status">
          Simulated overdue media copy. The database and R2 normally share a copy job. Live evidence and alerts are
          unchanged.
        </p>
      ) : (
        <>
          {amount && (
            <div className="spread">
              <small>Last reported</small>
              <b>{amount}</b>
            </div>
          )}
          {!!r.proof && (
            <div className="spread">
              <small>{id === "web" ? "Archive test" : "Last restore"}</small>
              <b>{when(r.proof)} SAST</b>
            </div>
          )}
          {data?.offsite && (
            <div className="spread">
              <small>Railway volume snapshots</small>
              <b>{data.native_count ?? "Unknown"}</b>
            </div>
          )}
          <div className="bm-note">
            <b>{isCurrent(r) ? "Recovery evidence" : "What to check"}</b>
            <p>
              {finding?.action ??
                (data?.offsite
                  ? id === "redis"
                    ? "A disposable Redis instance loads the archive with no queue workers. Reconcile pending jobs before replay."
                    : "A disconnected PostgreSQL instance restores the database and compares the exported rows in every table."
                  : id === "media"
                    ? "The encrypted archive includes brand assets. Only photos and documents go to standby."
                    : systems.find((w) => w.id === id)?.advice)}
            </p>
          </div>
          <details className="bm-evidence">
            <summary>Provider details</summary>
            <Details s={s} id={id} nav={nav} />
          </details>
          <button className="btn bm-logs" onClick={() => nav.logs({ source: key === "vault" ? "aws" : key })}>
            Backup logs
          </button>
        </>
      )}
    </>
  );
}
