import React from "react";
import { Icon, type Glyph } from "./Icon";
import type { Tone } from "./readings";
export type Open = (id: string) => void;

function Tool({ id, icon, label, run }: { id: string; icon: Glyph; label: string; run: () => void }) {
  return (
    <button className="tbtn" data-testid={id} aria-label={label} title={label} onClick={run}>
      <Icon name={icon} />
    </button>
  );
}

export function WallTools({ manual, held, full, toggle, toggleFull, onExit }: {
  manual: boolean; held: boolean; full: boolean; toggle: () => void; toggleFull: () => void; onExit: () => void;
}) {
  return (
    <>
      <Tool
        id={manual ? "noc-refresh" : "noc-pause"}
        icon={manual ? "RefreshCw" : held ? "Play" : "Pause"}
        label={manual ? "Refresh readings" : held ? "Resume readings" : "Pause readings"}
        run={toggle}
      />
      <div id="full">
        <Tool
          id="noc-full"
          icon={full ? "Minimize" : "Maximize"}
          label={full ? "Exit full screen" : "Full screen"}
          run={toggleFull}
        />
      </div>
      <Tool id="noc-close" icon="X" label="Back to Operations" run={() => void onExit()} />
    </>
  );
}

export const Dot = ({ tone }: { tone: Tone }) => <span className={"dot " + tone} />;
export function Head({
  title,
  icon,
  meta,
  action,
  onClick,
}: {
  title: string;
  icon: Glyph;
  meta?: string;
  action?: string;
  onClick?: () => void;
}) {
  return (
    <div className="panelhead">
      <h2>
        <Icon name={icon} />
        {title}
      </h2>
      {meta && <small>{meta}</small>}
      {action && (
        <button className="light" onClick={onClick}>
          {action}
        </button>
      )}
    </div>
  );
}
export const glyph = (key: string): Glyph => {
  const by: Record<string, Glyph> = {
    sign_in: "KeyRound",
    home: "House",
    get_cover: "CarFront",
    give_cover: "HandCoins",
    photos: "ImagePlus",
    trust_report: "FileText",
    web: "Monitor",
    mobile: "Smartphone",
    webhooks: "Webhook",
    api: "Server",
    storage: "HardDrive",
    vehicle_reports: "CarFront",
    push: "Send",
    database: "Database",
    edge: "Cloud",
    email: "Mail",
    Postmark: "Mail",
    "Postmark check": "Mail",
    "E-mail": "Mail",
    jobs: "ListChecks",
    background_jobs: "ListChecks",
    tls: "ShieldCheck",
    store: "History",
    backup: "Layers3",
    backups: "Layers3",
    billing: "CirclePause",
    alert: "BellRing",
    deployment: "GitBranch",
    external_monitor: "RadioTower",
    authentication: "KeyRound",
    "File storage SDK": "HardDrive",
    Storage: "HardDrive",
    Kredo: "CarFront",
    TransUnion: "FileSearch",
    CarTrust: "ShieldCheck",
    OutVIN: "Boxes",
    "Google (FCM)": "BellRing",
    "Apple Push": "BellRing",
  };
  return by[key] ?? "Activity";
};
