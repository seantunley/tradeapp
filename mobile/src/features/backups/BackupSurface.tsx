"use dom";

import React, { useEffect, useRef, useState } from "react";
import { Asset } from "expo-asset";
import type { DOMProps } from "expo/dom";
import { Icon, type Glyph } from "../operations/wall/Icon";
import { type Summary, type Alert, type Command, type Filters, type Page, when, access, age, labels } from "./model";
import { type Nav, Metrics, Attention, Chart, Feed, Details, Points, Status, Tag } from "./Panels";
import { BackupMap, CoverageMenu, RouteDetails } from "./BackupMap";
import { backupRoutes, type RouteId } from "./routes";
import { overviewFinding, overviewProgress, overviewState, sheetWaits } from "./overview";
import { backupPerformance, responsePlan, type Probe } from "./response";
import { BackupDiagnostic } from "./BackupDiagnostic";
import { attentionFinding } from "./overview";
import { mapStyles } from "./mapStyles";
import { Thresholds, Alerts, Confirm, Investigate } from "./Controls";
import { BackupLogs, type Journal } from "./BackupLogs";
import { CapeRecovery } from "./CapeRecovery";
import { capeRoutes, CapeOverview, CapePoints, CapeDetails } from "./CapeMap";
import { styles } from "./styles";

const font = Asset.fromModule(require("../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
const logo = Asset.fromModule(require("../../../assets/images/logo-tradeapp.png")).uri;
const css =
  '@font-face{font-family:BackupSchibsted;src:url("' +
  font +
  '") format("woff2");font-weight:400 900;font-display:swap}' +
  // Sized by the room this page has, not by the window: the cockpit menu and header can stand around it.
  (styles + mapStyles).replace(/@media\((?=(?:min|max)-(?:width|height))/g, "@container backup-room (") +
  ".backup-room{container:backup-room / size;width:100%;height:100%;min-height:0}.backup-room>.backup-noc{height:100%}";
type Props = {
  dom?: DOMProps;
  input: { data: Summary | null; disabled: boolean; failing: boolean; manual: boolean; web: boolean; framed?: boolean; beat?: number;
    /** The passkey or code check is on screen, above this console. */
    asking?: boolean };
  onLogs: (filters: Filters) => Promise<Journal>;
  onCheck?: (source?: Probe) => Promise<void>;
  /** Asks for the passkey or code when the last one is too old, then reads the overview again. */
  onConfirm: () => Promise<void>;
  /** `cancelled`: the passkey or code check was cancelled, and nothing was sent. */
  onControl: (command: Command) => Promise<{ result: string; request?: string }>;
  onExport: (filters: Filters) => Promise<{ csv: string }>;
  onRefresh: () => Promise<void>;
  onExit: () => Promise<void>;
  onWall?: (on: boolean) => Promise<void>;
};
const links: [Page, string, Glyph][] = [
  ["overview", "Overview", "Boxes"],
  ["status", "Status", "Activity"],
  ["points", "Recovery points", "History"],
  ["logs", "Backup logs", "FileText"],
  ["alerts", "Alerts", "BellRing"],
];
const titles = {
  overview: "Backup overview",
  status: "Backup status",
  points: "Recovery points",
  logs: "Backup logs",
  alerts: "Backup alerts",
};
type View = { type: "route"; id: RouteId | "database" } | { type: "details" | "verify" | "retry"; id: string } | { type: "limits" } | { type: "alert"; item: Alert };
function Sheet({
  children,
  close,
  title,
  busy,
  drawer,
  asking,
}: {
  children: React.ReactNode;
  close: () => void;
  title: string;
  busy: boolean;
  drawer: boolean;
  asking: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // A modal dialog covers everything else on the page, the passkey or code check too. It steps aside while that is
  // open; what was typed stays.
  useEffect(() => {
    if (asking) return;
    const modal = ref.current;
    modal?.showModal();
    return () => modal?.close();
  }, [asking]);
  return (
    <dialog
      className={drawer ? "drawer" : undefined}
      ref={ref}
      onClick={(e) => {
        if (drawer && e.target === e.currentTarget && e.clientX < e.currentTarget.getBoundingClientRect().left) close();
      }}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="head line">
        <h2>{title}</h2>
        <button className="square" aria-label="Close" onClick={close} disabled={busy}>
          <Icon name="X" />
        </button>
      </div>
      <fieldset className="pad stack" disabled={busy} style={{ margin: 0, border: 0 }}>
        {children}
      </fieldset>
    </dialog>
  );
}
export default function BackupSurface({ input, onLogs, onRefresh, onExit, onWall, onConfirm, onControl, onExport, onCheck }: Props) {
  const [page, setPage] = useState<Page>("overview"),
    [group, setGroup] = useState("all"),
    [wall, setWall] = useState(false);
  const [sheet, open] = useState<View | null>(null),
    [filters, filter] = useState<Filters>({}),
    [counter, reset] = useState(0);
  const [busy, setBusy] = useState(false),
    [message, tell] = useState(""),
    [error, warn] = useState("");
  const [clock, tick] = useState(Date.now);
  const [previewAt, setPreviewAt] = useState<number | null>(null);
  const [monitoring, expand] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const { data: s, disabled, failing, web, manual, beat, framed, asking = false } = input;
  function toggle(on: boolean) {
    setWall(on);
    void onWall?.(on);
  }
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const { unavailable, paused } = overviewState(s, manual, failing, beat, clock / 1000);
  const snapshot = s && !manual ? { ...s, now: Math.max(s.now, beat ?? 0) } : s;
  // A manual view describes its original reading. Only actions expire with the wall clock.
  const live = snapshot?.cape ? capeRoutes(snapshot, unavailable)
    : snapshot && page === "overview" ? backupRoutes(snapshot, unavailable) : [];
  const finding = page === "overview" && s ? overviewFinding(s.alerts) : undefined;
  const canPreview = !s?.cape && !wall && live.some((r) => r.id === "media" && r.tone === "ok");
  // A preview belongs to one eligible reading. Discard it before rendering a changed map.
  const eligibleAt = canPreview && s ? s.now : null;
  if (previewAt !== null && previewAt !== eligibleAt) setPreviewAt(null);
  const showingDemo = previewAt !== null && previewAt === eligibleAt;
  const routes = snapshot && showingDemo ? backupRoutes(snapshot, unavailable, true) : live;
  const inspect = (id: RouteId | "database") => open({ type: "route", id });
  function go(p: Page) {
    setPreviewAt(null);
    open(null);
    warn("");
    tell("");
    root.current?.scrollTo(0, 0);
    if (p !== "overview") toggle(false);
    if (p === "logs") {
      filter({});
      reset((n) => n + 1);
    }
    if (p === "status") setGroup("all");
    setPage(p);
  }
  const nav: Nav = {
    inspect: (id) => open({ type: "details", id }),
    category: (id) => {
      go("status");
      setGroup(id);
    },
    alert: (item) => open({ type: "alert", item }),
    points: () => go("points"),
    logs: (f) => {
      go("logs");
      filter(f ?? {});
    },
  };
  async function apply(cmd: Command) {
    if (!s || busy || paused || access(s)) return;
    warn("");
    setBusy(true);
    try {
      const { result, request } = await onControl(cmd);
      if (result === "cancelled") return;
      open(null);
      tell(
        result === "requested"
          ? "Owner approval required within 10 minutes. Request " + request
          : result === "blocked"
            ? "Reader access changed. Nothing was submitted. Run Check now and review the result."
          : result === "recorded"
          ? "Saved to Backup Logs."
          : result === "submitted"
            ? "Submitted · " + (request ?? "") + " · Check Backup Logs for completion."
            : "Outcome unconfirmed. Inspect Backup Logs and the provider before retrying.",
      );
    } catch {
      warn(
        "Could not confirm this change. Refresh and check Backup Logs, operator access and the 30-minute action limit before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }
  const active =
    sheet?.type === "alert" ? s?.alerts.find((a) => a.source === sheet.item.source && a.id === sheet.item.id && a.problem === sheet.item.problem) : null;
  const performance = snapshot && !snapshot.cape && page === "overview" && !showingDemo ? backupPerformance(snapshot, paused) : null;
  const plan = s && finding ? responsePlan(s, finding) : null;
  const alertCount = s?.alerts.length ?? 0;
  const checksOnly = !!s && alertCount > 0 && s.alerts.every(item => responsePlan(s, item).color === "blue" && item.severity !== "critical");
  return (
    <div className="backup-room">
    <div ref={root} className={"backup-noc" + (wall ? " wall" : "") + (page === "overview" ? " map-open" : "")}>
      <style>{css}</style>
      <header>
        {!framed && <button className="logo" aria-label="Backup overview" onClick={() => go("overview")}>
          <img alt="TradeApp" src={logo} />
        </button>}
        {!framed && <div className="brandtitle">Backup NOC</div>}
        <nav>
          {links.map(([p, t, ic]) => (
            <button
              key={p}
              className={page === p ? "selected" : ""}
              aria-current={page === p ? "page" : undefined}
              onClick={() => go(p)}
            >
              <Icon name={ic} />
              {t}
              {p === "alerts" && alertCount > 0 && <span className="count" style={checksOnly ? { background: "#203344", color: "#95cfff" } : undefined}>{alertCount}</span>}
            </button>
          ))}
        </nav>
        <div className="row tools">
          <button
            className="btn"
            aria-label={wall ? "Exit wall" : "Wall mode"}
            onClick={() => {
              go("overview");
              toggle(!wall);
            }}
          >
            <Icon name={wall ? "Minimize" : "Maximize"} />
            {wall ? "Exit wall" : "Wall mode"}
          </button>
          <button className="square" aria-label="Alert thresholds" disabled={!s} onClick={() => open({ type: "limits" })}>
            <Icon name="SlidersHorizontal" />
          </button>
          {!framed && <button className="square" aria-label="Close Backup NOC" onClick={() => onExit()}>
            <Icon name="X" />
          </button>}
        </div>
      </header>
      <main>
        <div className="intro spread">
          <div>
            <div className="title">
              <h1>{titles[page]}</h1>
              {s && (
                <Tag
                  text={
                    unavailable
                      ? "Check data"
                      : alertCount
                        ? checksOnly ? alertCount + (alertCount === 1 ? " check" : " checks") + " to review"
                          : alertCount + (alertCount === 1 ? " finding" : " findings")
                        : manual ? "Snapshot" : "Current"
                  }
                  color={paused ? "amber" : checksOnly ? "blue" : alertCount ? "amber" : "green"}
                />
              )}
            </div>
            <div className="sub">
              <i className={"dot " + (paused ? "amber" : s ? "green" : "grey")} />
              {manual && s
                ? "Manual refresh · " + when(s.now) + " SAST · " + age(s.now, clock / 1000)
                : (manual ? "Manual refresh" : "Development") + " · " + (beat ? when(beat) + " SAST" : "Awaiting collector")}
            </div>
          </div>
          <div className="row wrap">
            {s && !s.cape && page === "overview" && !wall && (
              <button className="bm-switch" aria-pressed={showingDemo} disabled={!canPreview}
                onClick={() => setPreviewAt(showingDemo ? null : eligibleAt)}>
                {showingDemo ? "Simulated R2 delay" : "Simulate stale R2 backup"}
                <span className="bm-track"/>
              </button>
            )}
            <button
              className="btn"
              aria-label="Refresh"
              onClick={() => {
                setPreviewAt(null);
                onRefresh();
                reset((n) => n + 1);
              }}
            >
              <Icon name="RefreshCw" />
              Refresh
            </button>
            {s && !s.cape && page !== "points" && (
              <button className="btn primary" aria-label="Test restore" onClick={nav.points}>
                <Icon name="ShieldCheck" />
                Test restore
              </button>
            )}
          </div>
        </div>
        {s && manual && paused && !unavailable && (
          <div className="banner amber notice" role="status">
            Showing the last manual reading. Refresh before making changes.
          </div>
        )}
        {s && unavailable && (
          <div className="banner amber notice" role="alert">
            {failing ? "Dashboard read failed." : "Collector heartbeat is stale."} Last known data only. Changes are
            paused.
          </div>
        )}
        {message && (
          <div className="banner blue notice" role="status">
            {message}
            <button className="link push" onClick={() => tell("")}>
              Dismiss
            </button>
          </div>
        )}
        {!s ? (
          <div className="panel pad stack">
            <h2>
              {disabled
                ? "Backup collection is off"
                : failing
                  ? "Cannot read backup evidence"
                  : "Reading backup evidence…"}
            </h2>
            {(disabled || failing) && (
              <p>
                {disabled
                  ? "Enable the development collector after the independent log tables and restricted provider readers are ready."
                  : "Check the monitoring database, schema, grants and admin session. No backup health can be inferred."}
              </p>
            )}
          </div>
        ) : (
          <>
            {s.cape && page === "overview" && <CapeOverview s={snapshot ?? s} paused={unavailable} routes={routes}
              wall={wall} manual={manual} nav={nav} inspect={inspect} />}
            {s.cape && page === "status" && <CapeRecovery s={snapshot ?? s} paused={unavailable} />}
            {s.cape && page === "points" && <CapePoints s={snapshot ?? s} paused={unavailable} nav={nav} />}
            {!s.cape && page === "overview" && (
              <div className="stack bm-overview">
                <Metrics s={snapshot ?? s} nav={nav} progress={overviewProgress(live, paused)} />
                {performance && <div className="panel spread wrap" style={{ padding: "9px 14px", gap: 8 }}>
                  <b>Offsite performance</b>
                  <button className={"link " + (performance.ageing ? "amber" : "")} onClick={nav.points}>{performance.clock}</button>
                  <small>Last pass / warning</small>
                  {(["copy", "restore"] as const).map(k => <button key={k} className={"link " + (performance[k].warning ? "amber" : "")}
                    onClick={() => nav.logs(performance[k].run ? { run: performance[k].run } : { source: "aws", kind: k })}>
                    {k === "copy" ? "Copy" : "Scheduled restore"} · {performance[k].text}
                  </button>)}
                  <button className="btn" onClick={() => open({ type: "limits" })}>Targets</button>
                </div>}
                {finding && plan && (
                  <section className={"banner notice bm-finding " + plan.color} role="status">
                    <Icon name="TriangleAlert" />
                    <div>
                      <b>{plan.category} · {labels[finding.source] ?? finding.source} · {finding.problem}</b>
                      {finding.ack && <small> · Acknowledged</small>}
                      <p>{plan.impact} {plan.next}</p>
                    </div>
                    <button className="link" onClick={() => go("alerts")}>View findings ({alertCount})</button>
                  </section>
                )}
                {showingDemo && <p className="bm-sim" role="status">Simulation · Only the R2 route is simulated. Coverage and alerts still show recorded evidence.</p>}
                <div className="bm-workspace">
                  <BackupMap key={String(showingDemo)} routes={routes} inspect={inspect} />
                  <div className="stack">
                  {onCheck && !showingDemo && <BackupDiagnostic s={s} nav={nav} check={onCheck}
                    confirm={onConfirm} apply={apply} disabled={paused || busy} now={clock / 1000} />}
                  {!sheet && error && <p role="alert">{error}</p>}
                  {paused && !alertCount ? (
                    <section className="panel attention">
                      <h2>Backup status unconfirmed</h2>
                      <p>Refresh the overview to check for new findings.</p>
                    </section>
                  ) : (!onCheck || showingDemo || (alertCount > 0 && attentionFinding(s.alerts)?.source !== "vault")) && (
                    <Attention s={s} nav={nav} viewFindings={finding ? undefined : () => go("alerts")} />
                  )}
                  </div>
                </div>
                <CoverageMenu s={snapshot ?? s} routes={live} nav={nav} />
                <details className="panel bm-panel" onToggle={e=>expand(e.currentTarget.open)}>
                  <summary>CloudWatch &amp; recent activity</summary>
                  {monitoring && (
                    <div className="split">
                      <Chart s={s} nav={nav} />
                      <Feed s={s} nav={nav} open={(e) => nav.logs(e.run ? { run: e.run } : { source: e.source })} />
                    </div>
                  )}
                </details>
              </div>
            )}
            {!s.cape && page === "status" && <Status s={s} nav={nav} group={group} />}
            {page === "logs" && (
              <BackupLogs key={counter} s={s} initial={filters} web={web} load={onLogs} download={onExport} />
            )}
            {!s.cape && page === "points" && <Points s={s} nav={nav} verify={(id) => open({ type: "verify", id })} />}
            {page === "alerts" && <Alerts s={s} inspect={nav.alert} limits={() => open({ type: "limits" })} />}
            {sheet && (
              <Sheet
                drawer={sheet.type === "route"}
                busy={busy}
                asking={asking}
                close={() => {
                  open(null);
                  warn("");
                }}
                title={
                  {
                    route: sheet.type === "route" ? routes.find(r => r.id === sheet.id)?.title ?? "TradeApp database" : "",
                    alert: "Investigate finding",
                    retry: "Request backup",
                    verify: "Confirm test",
                    details: "Protection details",
                    limits: "Alert thresholds",
                  }[sheet.type]
                }
              >
                {sheet.type === "route" && s.cape ? (
                  <CapeDetails id={sheet.id} routes={routes} s={snapshot ?? s} paused={unavailable} nav={nav} />
                ) : sheet.type === "route" ? (
                  <>
                    {onCheck && !showingDemo && (sheet.id === "media" || sheet.id === "vault") && (
                      <BackupDiagnostic s={s} nav={nav} check={onCheck} confirm={onConfirm} apply={apply} disabled={paused || busy} now={clock / 1000} />
                    )}
                    <RouteDetails id={sheet.id} s={snapshot ?? s} routes={routes} nav={nav} inspect={inspect} />
                  </>
                ) : sheet.type === "details" ? (
                  <Details s={s} id={sheet.id} nav={nav} />
                ) : sheetWaits(sheet.type, paused) ? (
                  <p>Refresh the data before taking action.</p>
                ) : sheet.type === "limits" ? (
                  <Thresholds s={s} apply={apply} paused={paused} />
                ) : sheet.type === "alert" ? (
                  active ? (
                    <Investigate
                      s={s}
                      a={active}
                      key={active.source + active.problem}
                      check={onCheck}
                      overview={() => go("overview")}
                      apply={apply}
                      retry={() => open({ type: "retry", id: active.source })}
                      logs={() => nav.logs(active.id ? { run: active.id } : { source: active.source })}
                    />
                  ) : (
                    <p>The alert has changed. Review the latest evidence.</p>
                  )
                ) : (
                  <Confirm action={sheet.type} target={sheet.id} apply={apply} />
                )}
                {error && <p role="alert">{error}</p>}
                {busy && <p>Recording action…</p>}
              </Sheet>
            )}
          </>
        )}
        <footer className="spread">
          <span>TradeApp &nbsp; / &nbsp; Backup NOC &nbsp; / &nbsp; {titles[page]}</span>
          <span>{s?.history_limited ? "Latest 750 events · " : ""}SAST · Dedicated backup logs</span>
        </footer>
      </main>
    </div>
    </div>
  );
}
