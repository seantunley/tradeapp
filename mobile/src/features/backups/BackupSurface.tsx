"use dom";

import React, { useEffect, useRef, useState } from "react";
import { Asset } from "expo-asset";
import type { DOMProps } from "expo/dom";
import { Icon, type Glyph } from "../operations/wall/Icon";
import { type Summary, type Alert, type Command, type Filters, type Page, when, access } from "./model";
import { type Nav, Metrics, Coverage, Attention, Chart, Feed, Details, Points, Status, Tag } from "./Panels";
import { Thresholds, Alerts, Confirm, Investigate } from "./Controls";
import { BackupLogs, type Journal } from "./BackupLogs";
import { styles } from "./styles";

const font = Asset.fromModule(require("../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
const logo = Asset.fromModule(require("../../../assets/images/logo-tradeapp.png")).uri;
const css =
  '@font-face{font-family:BackupSchibsted;src:url("' +
  font +
  '") format("woff2");font-weight:400 900;font-display:swap}' +
  styles;
type Props = {
  dom?: DOMProps;
  input: { data: Summary | null; disabled: boolean; failing: boolean; manual: boolean; web: boolean; beat?: number };
  onLogs: (filters: Filters) => Promise<Journal>;
  onControl: (command: Command) => Promise<{ result: string }>;
  onExport: (filters: Filters) => Promise<{ csv: string }>;
  onRefresh: () => Promise<void>;
  onExit: () => Promise<void>;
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
type View = { type: "details" | "verify" | "retry"; id: string } | { type: "limits" } | { type: "alert"; item: Alert };
function Sheet({
  children,
  close,
  title,
  busy,
}: {
  children: React.ReactNode;
  close: () => void;
  title: string;
  busy: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = ref.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
  return (
    <dialog
      ref={ref}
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
export default function BackupSurface({ input, onLogs, onRefresh, onExit, onControl, onExport }: Props) {
  const [page, setPage] = useState<Page>("overview"),
    [group, setGroup] = useState("all"),
    [wall, toggle] = useState(false);
  const [sheet, open] = useState<View | null>(null),
    [filters, filter] = useState<Filters>({}),
    [counter, reset] = useState(0);
  const [busy, setBusy] = useState(false),
    [message, tell] = useState(""),
    [error, warn] = useState("");
  const [clock, tick] = useState(Date.now);
  const root = useRef<HTMLDivElement>(null);
  const { data: s, disabled, failing, web, manual, beat } = input;
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const late = !!s && (!beat || clock / 1000 - beat > 240);
  const blocked = failing || late;
  function go(p: Page) {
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
    if (!s || busy || blocked || access(s)) return;
    warn("");
    setBusy(true);
    try {
      const { result } = await onControl(cmd);
      open(null);
      tell(
        result === "recorded"
          ? "Saved to Backup Logs."
          : result === "submitted"
            ? "Request submitted. Check the next provider reading for completion."
            : "Outcome unconfirmed. Inspect Backup Logs and the provider before retrying.",
      );
    } catch {
      warn(
        "Could not confirm this change. Refresh and check Backup Logs, operator access, recent MFA and the 30-minute action limit before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }
  const active =
    sheet?.type === "alert" ? s?.alerts.find((a) => a.source === sheet.item.source && a.id === sheet.item.id) : null;
  const alertCount = s?.alerts.length ?? 0;
  return (
    <div ref={root} className={"backup-noc" + (wall ? " wall" : "")}>
      <style>{css}</style>
      <header>
        <button className="logo" aria-label="Backup overview" onClick={() => go("overview")}>
          <img alt="TradeApp" src={logo} />
        </button>
        <div className="brandtitle">Backup NOC</div>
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
              {p === "alerts" && alertCount > 0 && <span className="count">{alertCount}</span>}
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
          <button className="square" aria-label="Close Backup NOC" onClick={() => onExit()}>
            <Icon name="X" />
          </button>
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
                    blocked
                      ? "Check data"
                      : alertCount
                        ? alertCount + (alertCount === 1 ? " finding" : " findings")
                        : "Current"
                  }
                  color={blocked || alertCount ? "amber" : "green"}
                />
              )}
            </div>
            <div className="sub">
              <i className={"dot " + (blocked ? "amber" : s ? "green" : "grey")} />
              {manual ? "Manual refresh" : "Development"} · {beat ? when(beat) + " SAST" : "Awaiting collector"}
            </div>
          </div>
          <div className="row wrap">
            <button
              className="btn"
              onClick={() => {
                onRefresh();
                reset((n) => n + 1);
              }}
            >
              <Icon name="RefreshCw" />
              Refresh
            </button>
            {s && page !== "points" && (
              <button className="btn primary" onClick={nav.points}>
                <Icon name="ShieldCheck" />
                Test restore
              </button>
            )}
          </div>
        </div>
        {s && blocked && (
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
            {page === "overview" && (
              <div className="stack">
                <Metrics s={s} nav={nav} />
                <div className="split">
                  <Coverage s={s} nav={nav} />
                  <Attention s={s} nav={nav} />
                </div>
                <div className="split">
                  <Chart s={s} nav={nav} />
                  <Feed s={s} nav={nav} open={(e) => nav.logs(e.run ? { run: e.run } : { source: e.source })} />
                </div>
              </div>
            )}
            {page === "status" && <Status s={s} nav={nav} group={group} />}
            {page === "logs" && (
              <BackupLogs key={counter} s={s} initial={filters} web={web} load={onLogs} download={onExport} />
            )}
            {page === "points" && <Points s={s} nav={nav} verify={(id) => open({ type: "verify", id })} />}
            {page === "alerts" && <Alerts s={s} inspect={nav.alert} limits={() => open({ type: "limits" })} />}
            {sheet && (
              <Sheet
                busy={busy}
                close={() => {
                  open(null);
                  warn("");
                }}
                title={
                  {
                    alert: "Investigate finding",
                    retry: "Request backup",
                    verify: "Confirm test",
                    details: "Protection details",
                    limits: "Alert thresholds",
                  }[sheet.type]
                }
              >
                {sheet.type === "details" ? (
                  <Details s={s} id={sheet.id} nav={nav} />
                ) : blocked ? (
                  <p>Refresh the data before taking action.</p>
                ) : sheet.type === "limits" ? (
                  <Thresholds s={s} apply={apply} />
                ) : sheet.type === "alert" ? (
                  active ? (
                    <Investigate
                      s={s}
                      a={active}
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
  );
}
