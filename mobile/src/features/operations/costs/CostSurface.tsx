"use dom";
import { capeDev } from "../cape";
import React, { useState } from "react";
import { Asset } from "expo-asset";
import type { DOMProps } from "expo/dom";
import { styles } from "./styles";
import { type CostBook, type Preferences, csv, fmt, sast, usd } from "./model";
import Overview, { type Pane } from "./Overview";
import Inspector from "./Inspector";

const font = Asset.fromModule(require("../../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
const logo = Asset.fromModule(require("../../../../assets/images/logo-tradeapp.png")).uri;
const css =
  `@font-face{font-family:CostSchibsted;src:url("${font}") format("woff2");font-weight:400 900;font-display:swap}` +
  styles;
type Props = {
  data: CostBook | null;
  failed: boolean;
  readAt: number | null;
  manual: boolean;
  web: boolean;
  /** The passkey or code check is on screen, above this dashboard. */
  asking: boolean;
  dom?: DOMProps;
  onExit: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onSave: (revision: number, p: Preferences) => Promise<string>;
};
function Toggle({
  first,
  last,
  value,
  change,
}: {
  first: string;
  last: string;
  value: boolean;
  change: (v: boolean) => void;
}) {
  return (
    <div className="switch">
      <button aria-pressed={!value} onClick={() => change(false)}>
        {first}
      </button>
      <button aria-pressed={value} onClick={() => change(true)}>
        {last}
      </button>
    </div>
  );
}
export default function CostSurface({ data: b, failed, readAt, manual, web, asking, onSave, onExit, onRefresh }: Props) {
  const [prod, production] = useState(false),
    [trial, include] = useState(false),
    [dollars, currency] = useState(false);
  const [pane, open] = useState<Pane | null>(null);
  const money = (v: number | null | undefined) =>
    dollars
      ? usd(v)
      : v == null || !b
        ? "—"
        : "R" + fmt(v * b.preferences.fx, v > 0 && v * b.preferences.fx < 0.01 ? 4 : 2);
  const download = () => {
    if (!b) return;
    const url = URL.createObjectURL(
      new Blob(["\ufeff" + csv(b, prod, trial)], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "TradeApp-costs-" + b.month + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  };
  return (
    <div className="running-costs">
      <style>{css}</style>
      <header>
        <div className="wrap line">
          <button className="tiny btnBack" onClick={onExit}>
            Back
          </button>
          <img alt="TradeApp" className="logo" src={logo} />
          <span className="divider" />
          <b className="caption">Cost dashboard</b>
          <span className="spacer" />
          <span className="lock">Private</span>
          {b && (
            <>
              <Toggle first="ZAR" last="USD" value={dollars} change={currency} />
              <button aria-label="Budget and settings" className="tiny" onClick={() => open("settings")}>
                ⚙
              </button>
              {web && (
                <button className="dl" aria-label="Export CSV" onClick={download}>
                  CSV<span className="hide">export</span>
                </button>
              )}
            </>
          )}
        </div>
      </header>
      <main className="wrap">
        <div className="between top">
          <div>
            <h1>Running costs</h1>
            {capeDev && <p>AWS Cape Town · R2 primary storage · Railway and Neon recovery only.<br />
              Historical figures can include the original site. Verify provider scope before using totals.</p>}
            <p>
              {b?.month} {b && "· "}
              {prod ? "Production API scenario" : "Current usage"} ·{" "}
              <button className="soft" onClick={onRefresh}>
                Refresh
              </button>
            </p>
          </div>
          {b && (
            <>
              <Toggle
                first={b.commercial ? "API usage" : "Current AI"}
                last={b.commercial ? "API forecast" : "Production API"}
                value={prod}
                change={production}
              />
              {capeDev ? <span>Lago runs on the AWS development host</span> : <Toggle first="Core app" last="With billing trial" value={trial} change={include} />}
            </>
          )}
        </div>
        {b && failed && (
          <p role="status" className="notice gold">
            Refresh failed. Showing the figures read at {sast(readAt)}.{" "}
            {manual ? "Refresh to try again." : "Trying again every five minutes."}
          </p>
        )}
        {b ? (
          <>
            <Overview {...{ b, prod, trial, money, open }} />
            {pane && (
              <Inspector
                {...{ b, prod, trial, money, open, pane, asking }}
                key={pane}
                close={() => open(null)}
                save={onSave}
              />
            )}
          </>
        ) : (
          <p role="status">
            {failed
              ? "Costs unavailable. Check owner access and your connection, then refresh."
              : "Loading private cost readings…"}
          </p>
        )}
      </main>
    </div>
  );
}
