import React from "react";
import { Icon, type Glyph } from "./Icon";
import type { Tone } from "./readings";
export type Open = (id: string) => void;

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
