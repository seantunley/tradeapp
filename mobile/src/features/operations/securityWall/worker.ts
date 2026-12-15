import { clock, number, type Dataset, type Decision, type WorkerSample } from "./model";
import type { Detail } from "./panels";

export const development = (d: Dataset) => !d.replay && d.edge.status === "not_configured" ? d.worker : undefined;
const labels = { available: "Reporting", no_data: "No samples", unavailable: "Unavailable", not_configured: "Check setup" };
const limits: Decision[] = ["api", "auth", "sensitive"];

export function readWorker(w: WorkerSample, now: number) {
  const { traffic: t, decisions: s, start, end } = w;
  const mins = t.minutes ?? [], points = s.points ?? [];
  const observed = s.status === "available" && points.length > 0;
  const count = (keys?: Decision[]) => observed
    ? points.reduce((sum, [, key, value]) => sum + (!keys || keys.includes(key) ? value : 0), 0) : null;
  const times = Array.from({ length: 15 }, (_, i) => start + i * 60);
  const prev = mins.filter(([at]) => at < start);
  const recent = mins.filter(([at]) => at >= start);
  const requests = t.status === "available" ? t.requests ?? null : null;
  const errors = t.status === "available" ? t.errors ?? null : null;
  const series = times.map(at => recent.find(([time]) => time === at));
  const traffic = series.map(r => r?.[1] ?? null), failures = series.map(r => r?.[2] ?? null);
  const limited = times.map(at => {
    const matches = points.filter(([time]) => time === at);
    return matches.length ? matches.reduce((n, [, key, v]) => n + (limits.includes(key) ? v : 0), 0) : null;
  });
  const sum = (col: 1 | 2) => prev.length ? prev.reduce((n, r) => n + r[col], 0) : null;
  const previous = sum(1), previousErrors = sum(2);
  const peak = recent.reduce<typeof recent[number] | undefined>((best, row) =>
    !best || row[1] > best[1] ? row : best, undefined);
  const delays = now - end > 125 || end > now;
  const throttled = count(limits), screened = count(["screened"]);
  const failed = count(["unavailable", "proxy_missing", "ip_missing"]);
  const limiterFailed = count(["unavailable"]), proxyMissing = count(["proxy_missing"]), ipMissing = count(["ip_missing"]);
  const reported = count();
  const partial = requests == null || reported == null || requests !== reported || !!s.sampled;
  // A comparison prompt only. A small or absent baseline cannot establish a surge.
  const surge = !delays && previous != null && previous >= 20 && requests != null && requests >= 2 * previous;
  const attention = !!(errors || failed || throttled || screened || surge);
  const status = delays ? "Delayed" : proxyMissing || ipMissing ? "Proxy setup" : limiterFailed ? "Limiter failed" : errors ? "Worker errors" :
    throttled ? "Rate limited" : screened ? "Refusals" : surge ? "Traffic surge" :
    t.status !== "available" ? labels[t.status] : s.status !== "available" ? "Traffic only" :
    partial ? "Partial data" : "Reporting";
  const outcome = (n: number | null) => n == null ? "—" : !n && partial ? "0 seen" :
    (s.sampled ? "≈" : "") + number(n);
  const headline = proxyMissing ? "Proxy credential missing" : ipMissing ? "Visitor address missing" :
    limiterFailed ? outcome(limiterFailed) + " limiter " + (limiterFailed === 1 ? "failure" : "failures") :
    errors ? number(errors) + " Worker " + (errors === 1 ? "error" : "errors") :
    throttled ? outcome(throttled) + " rate limited" : screened ? outcome(screened) + " refused early" : status;
  const window = clock(start, false) + "–" + clock(end, false) + " SAST";
  return { status, headline, partial, attention, surge, delays, window, requests, errors, reported, previous, previousErrors,
    traffic, failures, limited, peak, screened, throttled, failed, limiterFailed, proxyMissing, ipMissing, count, outcome, times,
    trafficLabel: labels[t.status], decisionLabel: s.sampled ? "Sampled" : labels[s.status] };
}

export function workerDetail(w: WorkerSample, d: Dataset, title = "Cloudflare Worker"): Detail {
  const m = readWorker(w, d.end);
  const context = d.records.filter(r => r.at >= w.start && r.at < w.end &&
    ["failure", "factor", "lock", "denied", "rate", "probing", "automation"].includes(r.kind));
  const checks: [string, string][] = [];
  const add = (subject: string, action: string, verify: string) => checks.push([subject, action + " " + verify]);
  if (m.delays) add("Reading delayed", "Refresh the wall.", "Confirm that the sample time advances before acting.");
  if (m.proxyMissing) add("Proxy credential missing · 503 · " + m.outcome(m.proxyMissing),
    "The Worker stopped requests before they reached the app. Check the API and web credentials on the active test version.",
    "Confirm the home screen and API health check both load and new refusals stop.");
  if (m.ipMissing) add("Visitor address missing · 503 · " + m.outcome(m.ipMissing),
    "The Worker could not identify the connection for rate limiting. Check the request route through Cloudflare.",
    "Retry through the test address and confirm new refusals stop. Keep rate limiting enabled.");
  if (m.limiterFailed) add("Rate limiter unavailable · 503 · " + m.outcome(m.limiterFailed),
    "The Worker could not check these requests. Verify the three limiter bindings and the latest deployment.",
    "Confirm a normal request succeeds and new failures stop.");
  if (m.errors || title === "Worker errors") {
    const errorAt = m.times.filter((_, i) => !!m.failures[i]).pop();
    add(m.errors ? "Worker errors" + (errorAt ? " · latest " + clock(errorAt, false) : "") : "Execution status",
      m.errors ? "Compare the error minute with the last release and the affected dealer screen." :
        "A successful Worker run can still return an application error. Check API failures in Operations.",
      "Confirm a new request completes on the affected screen.");
  }
  if (m.throttled || title === "Rate limited" || title === "Worker limits and sign-ins") {
    const when = m.times.filter((_, i) => !!m.limited[i]).pop();
    add(m.throttled ? m.outcome(m.throttled) + " rate limited · 429" + (when ? " · latest " + clock(when, false) : "") : "Rate limits",
      m.throttled ? "Check the category below. Look for repeated retries or a shared dealer network." :
        "Requests stopped by the Worker can be absent from the app logs. Compare the dealer’s time with the minute table.",
      "After the retry period, confirm a normal request succeeds.");
  }
  if (m.screened) add(m.outcome(m.screened) + " refused before the app",
    "The Worker rejected a request method or path. Compare the time with legitimate work reported as blocked.",
    "Check the intended screen before changing any protection.");
  if (m.surge) add("Traffic at least doubled",
    number(m.requests) + " requests compared with " + number(m.previous) + " in the previous 15 minutes. Check sign-ins and deployments around the peak.",
    "Extra traffic alone cannot confirm an attack.");
  if (m.partial) add(m.decisionLabel + " · screening",
    m.requests != null && m.reported != null
      ? "Cloudflare reported " + number(m.requests) + " requests and " + (w.decisions.sampled ? "an estimated " : "") + number(m.reported) + " screening decisions. Sampling or reporting delays can affect the comparison."
      : "A reading is missing. Check normal traffic, the analytics permission and the counter binding.",
    "Refresh after the next full minute. Zero seen applies only to the recorded sample.");
  if (!checks.length) add("Verify the dealer’s report",
    "Compare the relevant minute with the API errors in Operations.",
    "Confirm the dealer can complete the task on a fresh attempt.");
  const first = title === "Worker errors" ? /Worker errors|Execution status/ :
    title === "Rate limited" || title === "Worker limits and sign-ins" ? /rate limited|Rate limits/ :
    title === "Worker requests" ? /Traffic/ : null;
  if (first && !m.delays) checks.sort((a,b) => Number(first.test(b[0])) - Number(first.test(a[0])));
  return { title, control: "Cloudflare", worker: true, rows: context, checks,
    text: "Development · " + m.window + ". Only traffic reaching this Worker is shown. Firewall, DDoS and crawler reports await domain activation.",
    facts: [
      ["Worker traffic", m.trafficLabel], ["Requests", number(m.requests)],
      ["Previous 15 min", number(m.previous)], ["Peak minute", m.peak ? clock(m.peak[0], false) + " · " + number(m.peak[1]) + " requests" : "No sample"],
      ["Execution errors", number(m.errors)], ["Previous errors", number(m.previousErrors)],
      ["Worker CPU · p99", w.traffic.cpu_p99_ms == null ? "—" : w.traffic.cpu_p99_ms.toFixed(2) + " ms"],
      ["Screening records", m.decisionLabel + " · " + number(m.reported)],
      ["Rate limited · 429", m.outcome(m.throttled)], ["General API", m.outcome(m.count(["api"]))],
      ["Sign-in and MFA", m.outcome(m.count(["auth"]))], ["Account changes", m.outcome(m.count(["sensitive"]))],
      ["Early refusals", m.outcome(m.screened)], ["Screening failures · 503", m.outcome(m.failed)],
    ] };
}
