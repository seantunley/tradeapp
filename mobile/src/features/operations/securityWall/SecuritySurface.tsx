"use dom";

import React, { useEffect, useRef, useState } from "react";
import type { DOMProps } from "expo/dom";
import { Asset } from "expo-asset";
import { styles } from "../wall/styles";
import { Icon } from "../wall/Icon";
import { type Dataset } from "./model";
import { Replay } from "./Replay";
import { SecurityBoard } from "./SecurityBoard";
import { securityStyles } from "./securityStyles";

export type Destination = "security" | "audit" | "findings" | "health";
export type Actions = {
  onInspect: (target: Destination, scan?: { rule: string; at: number }) => Promise<void>;
  onExit: () => Promise<void>;
  onSwitch: (target?: string) => Promise<void>;
  onToggle: () => Promise<void>;
  onCheck?: import("../Diagnostics").CheckNow;
  onRefresh: () => Promise<void>;
  onAck: (key: string, note: string) => Promise<boolean>;
};
type Props = Actions & {
  dom?: DOMProps;
  input: {
    data: Dataset | null;
    receivedAt: number | null;
    manual: boolean;
    paused: boolean;
    pending: boolean;
    replay: boolean;
    failing: boolean;
    focus?: string;
  };
};
const font = Asset.fromModule(require("../../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
const logo = Asset.fromModule(require("../../../../assets/images/logo-tradeapp.png")).uri;
const css =
  `@font-face{font-family:NocSchibsted;src:url("${font}") format("woff2");font-weight:400 900;font-display:swap}` +
  styles +
  securityStyles;

export default function SecuritySurface({ input, dom: _, ...actions }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const { data, manual, paused, failing, replay, receivedAt, pending, focus } = input;
  const [time, tick] = useState(Date.now);
  const [wide, setWide] = useState(false),
    [warning, warn] = useState(false);
  const stale = failing || !receivedAt || time - receivedAt > (manual ? 300000 : 120000);
  useEffect(() => {
    if (replay) return;
    const timer = setInterval(() => tick(Date.now()), 5000);
    const change = () => setWide(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", change);
    return () => {
      clearInterval(timer);
      document.removeEventListener("fullscreenchange", change);
    };
  }, [replay]);
  const full = async () => {
    try {
      if (wide) await document.exitFullscreen();
      else await root.current?.requestFullscreen();
    } catch {
      warn(true);
    }
  };
  return (
    <div className="ops-noc" ref={root}>
      <style>{css}</style>
      {!data ? (
        <div className="sec-wait">
          <img width="160" alt="TradeApp" src={logo} />
          <h2>{replay ? "24-hour replay" : "Security NOC"}</h2>
          <p role="status">
            {failing
              ? "Readings are unavailable. Check your administrator access and the API connection."
              : "Loading security readings…"}
          </p>
          <div className="btnrow">
            {failing && (
              <button className="primary" onClick={() => void actions.onRefresh()}>
                <Icon name="RefreshCw" />
                Retry
              </button>
            )}
            <button
              className="primary"
              onClick={() => {
                if (replay) void actions.onSwitch();
                else void actions.onExit();
              }}
            >
              {replay ? "Security wall" : "Back to Operations"}
            </button>
          </div>
        </div>
      ) : replay ? (
        <Replay
          data={data}
          logo={logo}
          focus={focus}
          onExit={() => void actions.onSwitch()}
          key={receivedAt}
        />
      ) : (
        <SecurityBoard
          {...actions}
          logo={logo}
          data={data}
          stale={stale}
          manual={manual}
          paused={paused}
          pending={pending}
          wide={wide}
          full={full}
        />
      )}
      {warning && (
        <button className="sec-warning" onClick={() => warn(false)}>
          Full screen is unavailable. Dismiss
        </button>
      )}
    </div>
  );
}
