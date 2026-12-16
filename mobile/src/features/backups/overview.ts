import { type Alert, type Summary, sourceKey } from "./model";
import { routes } from "./routes";

// Manual reads are snapshots. Compare the two server times from the same overview.
// The running clock still limits how long that snapshot can authorise changes.
export function overviewState(s: Summary | null, manual: boolean, failing: boolean, beat: number | undefined, now: number) {
  const heartbeat = manual ? s?.heartbeat ?? beat : beat;
  const asOf = manual && s ? s.now : now;
  const unavailable = failing || (!!s && (!heartbeat || (manual && heartbeat > asOf + 60) || asOf - heartbeat > 240));
  const paused = unavailable || (!!s && (!beat || now - beat > 240 || (manual && now - s.now > 240)));
  return { unavailable, paused };
}

const mappedSources = new Set(routes.map((r) => sourceKey(r.id)));

export function overviewFinding(alerts: Alert[]) {
  // The API orders by severity. Keep the first unacknowledged finding outside the map visible.
  const other = alerts.filter((a) => !mappedSources.has(a.source));
  return other.find((a) => !a.ack) ?? other[0];
}
