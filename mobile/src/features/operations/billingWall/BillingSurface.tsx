"use dom";

import { capeDev } from "../cape";
import { Diagnostics } from "../Diagnostics";
import { useSnapshotStale } from "../useReadingClock";
import { billingEvidence } from "./evidence";
import React, { useEffect, useRef, useState } from "react";
import type { DOMProps } from "expo/dom";
import { Asset } from "expo-asset";
import { Icon, type Glyph } from "../wall/Icon";
import { Inspector } from "./Inspector";
import { Metrics, Panels, Services } from "./Panels";
import { needsRegister } from "./Register";
import { type Snapshot, dateLabel, exceptions, fromSast, monthLabel } from "./model";
import { styles } from "./styles";

type Props = {
  dom?: DOMProps;
  input: { data: Snapshot | null; months: number; details: boolean; manual: boolean; paused: boolean; web: boolean;
    failing: boolean; receivedAt: number | null };
  onCheck?: import("../Diagnostics").CheckNow;
  onRefresh: () => Promise<void>;
  onExit: () => Promise<void>;
  onPause: () => Promise<void>;
  onDetails: (show: boolean) => Promise<void>;
  onCycle: (ago: number) => Promise<void>;
};
const font = Asset.fromModule(require("../../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
const logo = Asset.fromModule(require("../../../../assets/images/logo-tradeapp.png")).uri;
const css = `@font-face{font-family:BillingSchibsted;src:url("${font}") format("woff2");font-weight:400 900;font-display:swap}` + styles;

function Square({ name, label, onPress, disabled }: { name: Glyph; label: string; onPress: () => void; disabled?: boolean }) {
  return <button className="square" title={label} aria-label={label} onClick={onPress} disabled={disabled}><Icon name={name} /></button>;
}
function Clock() {
  const [time, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const now = new Date(time + 7200000).toISOString();
  return <div className="clock">{now.slice(11, 19)} <em>SAST</em><small>{dateLabel(now)}</small></div>;
}

export default function BillingSurface({ input, onExit, onCheck, onRefresh, onPause, onCycle, onDetails }: Props) {
  const { data, months, manual, details, paused, web, failing, receivedAt } = input;
  const [stack, navigate] = useState<string[]>([]);
  const [wide, expand] = useState(false);
  const [warning, warn] = useState(false);
  const stale = useSnapshotStale(receivedAt, manual);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const change = () => expand(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  const full = async () => {
    try {
      if (wide) await document.exitFullscreen();
      else await root.current?.requestFullscreen();
    } catch { warn(true); }
  };
  const close = () => { navigate([]); if (details) void onDetails(false); };
  const open = (key: string) => {
    if (needsRegister(key) && !details) void onDetails(true);
    navigate(old => [...old.slice(-15), key]);
  };
  const choose = (n: number) => { navigate([]); void onCycle(n); };
  const d = data?.enabled ? data : null;
  const flagged = d ? exceptions(d) : [];
  const unverified = d && (d.jobs.sync.health !== "healthy" || d.jobs.checks.health !== "healthy");
  const red = flagged.some(r => r[1] === "rose");
  const tone = failing ? "gold" : !d || paused ? "dim" : stale ? "gold" : red ? "rose" : flagged.length ? "gold" : unverified ? "dim" : "mint";
  const headline = failing ? "Refresh failed" : !d ? "Billing off" : paused ? "Refresh paused" : stale ? "Reading is stale" :
    d.jobs.circuit_open ? "Lago circuit open" : flagged.length ? "Billing needs attention" :
    unverified ? "Worker status unverified" : "No flagged exceptions";
  const readAt = receivedAt ? new Date(receivedAt + 7200000).toISOString().slice(11, 16) : "—";
  const page = stack[stack.length - 1];
  return <div className="billing-noc" ref={root}>
    <style>{css}</style>
    {!data ? <div className="wait">
      <img alt="TradeApp" width="160" src={logo} /><h2>Billing NOC</h2>
      <p role="status">{failing ? "Readings unavailable. Check access, connectivity and display limits." + (manual || details ? "" : " Trying again every minute.") :
        details ? "Opening the billing register…" : "Loading billing status…"}</p>
      {failing && <button className="btn" onClick={() => void onRefresh()}>Retry</button>}
      {details && <button className="btn" onClick={close}>Return to wall</button>}
      <button className="btn" onClick={() => void onExit()}>Back</button>
    </div> : <div id="wall">
      <header>
        <div className="brand"><img alt="TradeApp" src={logo} /><i /><div><h1>Billing NOC</h1><small>{capeDev ? "Lago test · Cape Town · ZAR" : "Operations · ZAR"}</small></div></div>
        <button className={"status " + tone} onClick={() => open(d ? "queue" : "off")}>
          <span className="halo"><Icon name={tone === "dim" ? "CirclePause" : tone === "mint" ? "CircleCheck" : "TriangleAlert"} /></span>
          <span><b>{headline}</b><small>{!d ? "No billing reads · refresh on demand" :
            (failing ? "Showing " : details ? "Fixed reading · " : manual ? "On demand · " : "Last read · ") + readAt + " SAST · " +
            (failing && !manual && !paused && !details ? "retrying" : flagged.length + " flagged")}</small></span>
        </button>
        <div className="tools">
          {d && <label className="picker period"><Icon name="History" /><span><small>Invoice cycle</small><strong>{monthLabel(d.cycle)}</strong></span>
            <Icon name="ChevronDown" /><select value={months} aria-label="Invoice cycle" onChange={e => choose(Number(e.target.value))}>
              {Array.from({ length: 12 }, (_, i) => <option value={i} key={i}>{monthLabel(fromSast(d.today, i))}</option>)}
            </select></label>}
          <Clock />
          <div className="readout">
            <Square name="RefreshCw" label="Refresh billing" onPress={() => void onRefresh()} disabled={paused} />
            {d && !manual && <Square name={paused ? "Play" : "Pause"} label={paused ? "Resume refresh" : "Pause refresh"} onPress={() => void onPause()} />}
            {web && <Square name={wide ? "Minimize" : "Maximize"} label={wide ? "Exit full screen" : "Full screen"} onPress={() => void full()} />}
            <Square name="X" label="Back" onPress={() => void onExit()} />
          </div>
        </div>
      </header>
      <Diagnostics key={d?.cycle ?? "off"} title="Billing · current cycle and queues" check={onCheck}
        evidence={billingEvidence(d, receivedAt)} stale={stale || failing}
        blocked={months !== 0 ? "Historical cycle" : paused ? "Monitoring paused" : !d ? "Billing off" : undefined}
        indicators={d && months === 0 ? [
          { name: "Waiting", value: String(d.backlog.pending), warn: !!d.jobs.circuit_open, open: () => open("pending") },
          { name: "On hold", value: String(d.debt.held), warn: !!d.debt.held, open: () => open("held") },
          { name: "At risk", value: String(d.debt.at_risk), warn: !!d.debt.at_risk, open: () => open("risk") },
        ] : []}
        actions={months !== 0 ? [["Current cycle", () => choose(0)]] : !d ? [["View status", () => open("off")]] : [
          ["Exceptions", () => open("queue")], ["Sync queue", () => open("sync")],
          ["Billing jobs", () => open("schedule")], ["Mail", () => open("mail")],
        ]}
        routes={[
          [["Billing sync", "Sync circuit"], ["Inspect sync", () => open("sync")]],
          [["Account checks"], ["Inspect jobs", () => open("schedule")]],
          [["Seller configuration"], ["Inspect PDFs", () => open("pdf")]],
          [["Webhook configuration"], ["Review webhooks", () => open("hooks")]],
          [["Rejected charges", "Retries exhausted"], ["Review refusals", () => open("rejected")]],
          [["Account conflicts"], ["Inspect payers", () => open("conflicts")]],
          [["Failed mail"], ["Inspect outbox", () => open("mail")]],
        ]} />
      <main><Metrics d={d} open={open} /><Panels d={d} open={open} /><Services d={d} open={open} /></main>
      {page && <Inspector data={data} page={page} web={web} open={open} close={close}
        asOf={readAt} held={paused} stale={stale || failing} refresh={() => void onRefresh()}
        choose={choose} back={stack.length > 1 ? () => navigate(s => s.slice(0, -1)) : undefined} />}
      {warning && <button className="btn notice" onClick={() => warn(false)}>Full screen unavailable · Dismiss</button>}
    </div>}
  </div>;
}
