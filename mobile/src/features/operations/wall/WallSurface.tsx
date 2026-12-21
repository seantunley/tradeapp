"use dom";

import { Diagnostics } from "../Diagnostics";
import { operationEvidence } from "./evidence";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DOMProps } from "expo/dom";
import { Asset } from "expo-asset";
import { formatClock, formatSpan } from "../model";
import { WallBoard } from "./WallBoard";
import { Dot, WallTools } from "./parts";
import { buildWall, ms, type Inputs, type Target, type Wall } from "./readings";
import { Icon } from "./Icon";
import { Inspector } from "./Inspector";
import { styles } from "./styles";

export type Callbacks = {
  onExit: (view?: Target) => Promise<void>;
  onToggle: () => Promise<void>;
  onBackups?: () => Promise<void>;
  onOwnership?: () => Promise<void>;
  onCheck?: import("../Diagnostics").CheckNow;
  onRefresh: () => Promise<void>;
  onInspectDB: () => Promise<void>;
  onAcknowledge: (id: string, note: string) => Promise<boolean>;
  notice: { tone: "ok" | "error"; text: string } | null;
};
type Props = Callbacks & { dom?: DOMProps; input: Inputs };
const font = Asset.fromModule(require("../../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
const logo = Asset.fromModule(require("../../../../assets/images/logo-tradeapp.png")).uri;
const css =
  `@font-face{font-family:NocSchibsted;src:url("${font}") format("woff2");font-weight:400 900;font-display:swap}` +
  styles;

function Clock({ w }: { w: Wall }) {
  const [now, set] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const tone = w.held ? "blue" : w.stale ? "amber" : !w.at || w.manual ? "grey" : "green";
  const text = w.held
    ? "Paused"
    : !w.at
      ? w.stale
        ? "Offline"
        : "Connecting"
      : (w.stale ? "Last · " : "") + formatSpan(w.at, now) + " ago";
  return (
    <div className="clock">
      <b>
        {formatClock(now, true)}
        <small>SAST</small>
      </b>
      <div id="fresh" className={tone}>
        <Dot tone={tone} />
        {text}
      </div>
    </div>
  );
}

/** No network, authentication state or HTML injection inside the renderer. Native uses the same local bundle. */
export default function WallSurface(props: Props) {
  const { input, onToggle, onExit, onRefresh } = props;
  const [now, check] = useState(() => Date.now());
  const [history, setHistory] = useState<string[]>([]);
  const [menu, show] = useState(false),
    [full, setFull] = useState(false),
    [message, warn] = useState("");
  const root = useRef<HTMLDivElement>(null),
    picker = useRef<HTMLDivElement>(null);
  const modal = history.length > 0;
  const w = useMemo(() => buildWall(input, Math.max(now, input.at ?? 0)), [input, now]);
  const { frame: f, manual, held, banner } = w;
  const open = useCallback(
    (id: string) => {
      show(false);
      const next = id === "incident" ? (w.main ? "issue:" + w.main.key : "list") : id;
      setHistory((prev) => (prev[prev.length - 1] === next ? prev : [...prev.slice(-19), next]));
    },
    [w.main],
  );
  const close = useCallback(() => setHistory([]), []);
  const toggle = useCallback(() => {
    show(false);
    if (manual) void onRefresh();
    else void onToggle();
  }, [manual, onToggle, onRefresh]);
  const toggleFull = useCallback(async () => {
    try {
      if (document.fullscreenElement === root.current) await document.exitFullscreen();
      else if (root.current?.requestFullscreen) await root.current.requestFullscreen();
      else warn("Full screen is unavailable in this browser.");
    } catch {
      warn("Full screen is unavailable in this browser.");
    }
  }, []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => warn(""), 4000);
    return () => clearTimeout(timer);
  }, [message]);
  useEffect(() => {
    const tick = () => check(Date.now());
    const timer = setInterval(tick, 5000);
    const changed = () => setFull(!!document.fullscreenElement && document.fullscreenElement === root.current);
    document.addEventListener("visibilitychange", tick);
    document.addEventListener("fullscreenchange", changed);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      document.removeEventListener("fullscreenchange", changed);
    };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (modal || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
      if (e.key === "Escape") {
        if (menu) show(false);
        else if (!document.fullscreenElement) void onExit();
      } else if (e.key.toLowerCase() === "f") void toggleFull();
      else if (e.key.toLowerCase() === "p") toggle();
      else if (e.key === "?") open("help");
    };
    const outside = (e: Event) => {
      if (!picker.current?.contains(e.target as Node)) show(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [modal, menu, onExit, open, toggle, toggleFull]);

  const badge = held
    ? "CirclePause"
    : w.stale
      ? "CloudOff"
      : banner.tone === "red"
        ? "OctagonAlert"
        : banner.tone === "amber"
          ? "TriangleAlert"
          : banner.tone === "green"
            ? "CircleCheck"
            : "Activity";
  const evidence = operationEvidence(w);
  const responseTarget = evidence.target ?? banner.target;
  const stage = f.stage ? f.stage[0].toUpperCase() + f.stage.slice(1) : "Operations";
  return (
    <div ref={root} className="ops-noc">
      <style>{css}</style>
      <div className={["app", w.stale ? "scene-stale" : "", held ? "held" : ""].join(" ")}>
        <header>
          <div className="identity">
            <img className="logo" src={logo} alt="TradeApp" />
            <span className="seam" />
            <div className="noc">
              <b>NOC wall</b>
              <span className="muted" title={w.server}>
                {stage} · {w.server.length > 10 ? w.server.slice(0, 8) : w.server}
              </span>
            </div>
          </div>
          <button
            className="headline"
            onClick={() => open(banner.target)}
            title={banner.title + " · " + banner.detail}
          >
            <span className={"emblem " + banner.tone}>
              <Icon name={badge} />
            </span>
            <span>
              <b className={banner.tone}>{banner.title}</b>
              <small>{banner.detail}</small>
            </span>
          </button>
          <div className="tools">
            <div className="sampleSelect" ref={picker}>
              <button className="pick" onClick={() => show(!menu)} aria-expanded={menu} aria-controls="choices">
                <span id="choiceIcon">
                  <Icon name="SlidersHorizontal" />
                </span>
                <span>
                  <small>Monitoring</small>
                  <strong>
                    {held
                      ? "Paused"
                      : w.stale
                        ? "Signal lost"
                        : manual
                          ? "On demand"
                          : w.at
                            ? "Live readings"
                            : "Connecting"}
                  </strong>
                </span>
                <span id="selectArrow">
                  <Icon name="ChevronDown" />
                </span>
              </button>
              <div className="choices" id="choices" hidden={!menu}>
                <div className="eyebrow">Wall controls</div>
                <button
                  disabled={held}
                  onClick={() => {
                    show(false);
                    void onRefresh();
                  }}
                >
                  <Icon name="RefreshCw" />
                  <span>Refresh readings</span>
                </button>
                <button onClick={() => open("services")}>
                  <Icon name="Network" />
                  <span>All services</span>
                </button>
                {props.onOwnership && <button onClick={() => void props.onOwnership?.()}>
                  <Icon name="SlidersHorizontal" />
                  <span>Ownership History</span>
                </button>}
                <button onClick={() => open("help")}>
                  <Icon name="CircleHelp" />
                  <span>Data sources &amp; controls</span>
                  <kbd>?</kbd>
                </button>
                <button onClick={() => void onExit()} data-testid="noc-exit">
                  <Icon name="ArrowLeft" />
                  <span>Exit NOC wall</span>
                  <kbd>Esc</kbd>
                </button>
              </div>
            </div>
            <Clock w={w} />
            <WallTools manual={manual} held={held} full={full} toggle={toggle} toggleFull={toggleFull} onExit={onExit} />
          </div>
        </header>
        <Diagnostics key={f.instance ?? "connecting"} title="Operations · serving instance" check={props.onCheck}
          evidence={evidence} blocked={held ? "Monitoring paused" : undefined} stale={!w.live}
          indicators={[
            { name: "API p95", value: ms(w.rt), warn: ["red", "amber"].includes(w.latency), open: () => open("latency") },
            { name: "DB", value: ms(w.dbMs), warn: ["red", "amber"].includes(w.dbTone), open: () => open("database") },
            { name: "Flows at risk", value: f.workflows?.rows.some(r => r.complete && r.requests) ? String(w.affected.length) : "—",
              warn: !!w.affected.length, open: () => open("workflows") },
          ]}
          actions={[
            ["Investigate", () => open(responseTarget)], ["Jobs", () => open("jobs")],
            ["Incidents", () => onExit("incidents")], ["Runbooks", () => onExit("runbooks")],
            ["Performance", () => onExit("performance")], ["Limits", () => onExit("thresholds")],
          ]}
          routes={[
            [["Background jobs"], ["Inspect jobs", () => open("jobs")]],
            [["Database"], ["Inspect database", () => open("database")]],
            [["Errors last minute"], ["Review errors", () => open("errors")]],
            [["API readiness", "Schema"], ["Open infrastructure", () => onExit("infrastructure")]],
          ]} />
        <WallBoard w={w} open={open} />
      </div>
      {modal && (
        <Inspector
          w={w}
          id={history[history.length - 1]}
          open={open}
          actions={props}
          onClose={close}
          onBack={history.length > 1 ? () => setHistory((h) => h.slice(0, -1)) : undefined}
        />
      )}
      {message && (
        <div role="status" id="toast">
          {message}
        </div>
      )}
    </div>
  );
}
