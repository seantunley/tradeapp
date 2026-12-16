import React from "react";
import type { Callbacks } from "./WallSurface";
import type { Tone, Wall } from "./readings";
import type { Open } from "./parts";
import { Icon, type Glyph } from "./Icon";
export type DetailProps = { w: Wall; id: string; open: Open; actions: Callbacks };
export const Part = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="part">
    <h3>{title}</h3>
    {children}
  </section>
);
export const Links = ({ children }: { children: React.ReactNode }) => <div className="links">{children}</div>;
export function Jump({
  id,
  title,
  detail,
  open,
  tone = "grey",
  icon = "Activity",
}: {
  id: string;
  title: string;
  detail?: string;
  open: Open;
  tone?: Tone;
  icon?: Glyph;
}) {
  return (
    <button className="jump" onClick={() => open(id)}>
      <span className={tone}>
        <Icon name={icon} />
      </span>
      <span>
        <b>{title}</b>
        {detail && <small>{detail}</small>}
      </span>
      <Icon name="ChevronLeft" />
    </button>
  );
}
export const Note = ({ tone = "grey", children }: { tone?: Tone; children: React.ReactNode }) => (
  <div role="status" className={"note " + tone}>
    <Icon name="Info" />
    <p>{children}</p>
  </div>
);
export function Steps({ plan }: { plan: import("./diagnosis").Guidance }) {
  return <section className="ops-steps" aria-label="How to investigate">
    <p><b>What the reading shows</b>{plan.evidence}</p>
    <p><b>Next step</b>{plan.next}</p>
    <p><b>Confirm recovery</b>{plan.verify}</p>
  </section>;
}
export function Readouts({ rows }: { rows: [string, string, Tone?][] }) {
  return (
    <div className="readouts">
      {rows.map(([title, value, role]) => (
        <div key={title}>
          <small>{title}</small>
          <b className={role || "white"}>{value}</b>
        </div>
      ))}
    </div>
  );
}
