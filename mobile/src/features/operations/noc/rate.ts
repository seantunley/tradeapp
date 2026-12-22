/** Requests a minute over the last finished minutes, from per-minute counts, oldest first. The newest count is the
 * minute still running: treating it as a whole one made the rate read about 10% low (#1465). Null until this server
 * has measured a full minute. */
export function finishedRate(perMinute: (number | null | undefined)[], minutes: number) {
  const counts = perMinute.slice(0, -1).slice(-minutes).filter((n): n is number => n != null);
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.length ? { total, minutes: counts.length, rate: total / counts.length } : null;
}
