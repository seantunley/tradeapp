import React, { useRef, useState } from "react";

type Check = { label: string; value: string; state: "ok" | "bad" | "unknown"; advice: string };
export type Report = { at: number; checks: Check[] };
export type CheckNow = () => Promise<Report>;

const colors = { ok: "#72dfbf", bad: "#ff9299", unknown: "#f5c277" };

export function CheckRows({ checks }: { checks: Check[] }) {
  return <div style={{ display: "grid", gap: 0 }}>
    {checks.map(row => <div key={row.label} style={{ borderBottom: "1px solid #30363e", padding: "9px 0" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
        <span style={{ color: "#d2d9e3" }}>{row.label}</span>
        <strong style={{ color: colors[row.state], textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
          {row.state === "ok" ? "✓ " : row.state === "bad" ? "! " : "? "}{row.value}
        </strong>
      </div>
      {row.advice && <div style={{ color: "#b3bfcd", fontSize: "0.94em", marginTop: 4, whiteSpace: "normal" }}>{row.advice}</div>}
    </div>)}
  </div>;
}

const style = `
button.noc-check{background:#1c3332;color:#8de8ce;border:1px solid #375e57;font:inherit;font-size:13px;
  font-weight:600;white-space:nowrap;cursor:pointer;padding:8px 12px;border-radius:7px;line-height:1.2}
button.noc-check:hover{background:#24463f}
button.noc-check:disabled{opacity:.55;cursor:default}
dialog.noc-results{margin:auto;padding:22px;width:min(480px,90vw);max-height:85vh;overflow:auto;text-align:left;
  color:#eef4fa;background:#191d24;border:1px solid #414953;border-radius:14px;box-shadow:0 18px 60px #0008;
  font:inherit;font-size:14px;line-height:1.45;white-space:normal;letter-spacing:normal}
dialog.noc-results::backdrop{background:#070a10b8}
.noc-results .noc-bar{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.noc-results .noc-bar button{font-size:13px;padding:8px 11px;color:#e1ebf6;background:#262e38;border:1px solid #394550;
  border-radius:6px;cursor:pointer}
`;

export function Diagnostics({ title, check, disabled, links }: {
  title: string; check?: CheckNow; disabled: boolean; links: [string, () => void][];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [report, setReport] = useState<Report>();
  const [pending, setPending] = useState(false);
  if (!check) return null;
  const run = async () => {
    if (disabled || pending) return;
    dialog.current?.showModal();
    setPending(true);
    setReport(undefined);
    try {
      setReport(await check());
    } catch {
      setReport(undefined);
    } finally {
      setPending(false);
    }
  };
  const issue = report?.checks.find(c => c.state === "bad") ?? report?.checks.find(c => c.state !== "ok");
  return <>
    <style>{style}</style>
    <button className="noc-check" disabled={disabled} onClick={() => pending ? dialog.current?.showModal() : void run()}>
      {pending ? "Checking…" : "Check now"}
    </button>
    <dialog className="noc-results" aria-label={title} ref={dialog} onKeyDown={event => event.stopPropagation()}>
      <div className="noc-bar"><strong style={{ fontSize: 18 }}>{title}</strong>
        <button onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <div role="status" style={{ margin: "14px 0 6px", color: !report || issue ? "#f5c277" : colors.ok }}>
        {pending ? "Checking…" : !report ? "Unable to check. Confirm your connection and admin session."
          : (issue ? issue.label + " · " + issue.value : "All listed checks passed") + " · " +
            new Date(report.at * 1000).toLocaleTimeString("en-GB", { timeZone: "Africa/Johannesburg" }) + " SAST"}
      </div>
      {report && <CheckRows checks={report.checks} />}
      <div className="noc-bar" style={{ marginTop: 18 }}>
        {links.map(([label, action]) => <button key={label} onClick={() => { dialog.current?.close(); action(); }}>{label}</button>)}
        <button disabled={disabled || pending} onClick={() => void run()}>Recheck</button>
      </div>
    </dialog>
  </>;
}
