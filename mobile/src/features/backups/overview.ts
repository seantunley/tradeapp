import { type Alert, type Summary, sourceKey } from "./model";
import { isCurrent, routes, type Route } from "./routes";

// Manual reads are snapshots. Compare the two server times from the same overview.
// The running clock still limits how long that snapshot can authorise changes.
export function overviewState(s: Summary | null, manual: boolean, failing: boolean, beat: number | undefined, now: number) {
  const heartbeat = manual ? s?.heartbeat ?? beat : beat;
  const asOf = manual && s ? s.now : now;
  const unavailable = failing || (!!s && (!heartbeat || (manual && heartbeat > asOf + 60) || asOf - heartbeat > 240));
  const paused = unavailable || (!!s && (!beat || now - beat > 240 || (manual && now - s.now > 240)));
  return { unavailable, paused };
}

/** A sheet that takes an action waits for current data. The limits form stays open, so typed values are kept (#1499). */
export const sheetWaits = (type: string, paused: boolean) => paused && type !== "limits";

const mappedSources = new Set(routes.map((r) => sourceKey(r.id)));

export function attentionFinding(alerts: Alert[]) {
  return alerts.find((a) => !a.ack) ?? alerts[0];
}

export function overviewFinding(alerts: Alert[]) {
  // Compare the actual entries. Unacknowledged findings can share a null id.
  const primary = attentionFinding(alerts);
  const outside = attentionFinding(alerts.filter((a) => !mappedSources.has(a.source)));
  return outside === primary ? undefined : outside;
}

// Count the same recorded routes as Backup coverage, even during the local R2 simulation.
export function overviewProgress(live: Route[], paused: boolean) {
  const total = live.length;
  if (paused || !total) return { count: "—", total, percent: 0, note: "Unconfirmed", color: "grey" };
  const count = live.filter(isCurrent).length;
  const missing = total - count;
  return {
    count, total, percent: (count / total) * 100,
    note: missing ? "Check " + missing + (missing === 1 ? " workload" : " workloads") : "All current",
    color: missing ? "amber" : "green",
  };
}
