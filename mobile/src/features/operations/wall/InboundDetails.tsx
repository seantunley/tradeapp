import React from "react";
import { formatClock, formatDateTime, parseTime } from "../model";
import { finishedRate } from "../noc/rate";
import type { InboundSource } from "../noc/types";
import { Micro } from "./Charts";
import { colour, count, ms } from "./readings";
import { Note, Part, Readouts, Steps } from "./sections";

const labels: Record<string, string> = { ios: "iOS", android: "Android", cartrust: "Kredo CarTrust", lago: "Lago" };

export function InboundDetails({ source: s, billing }: { source: InboundSource; billing?: string }) {
  const callbacks = s.duplicates != null;
  const excluded = s.unverified_4xx ?? 0;
  const graded = s.requests - excluded;
  const failures = s.server_errors + (callbacks ? s.client_errors - excluded : 0);
  const rate = graded ? Number(((failures / graded) * 100).toFixed(2)) + "%" : "—";
  const tone = colour(s.status);
  const history = s.history.slice(0, -1);  // the newest count is the minute still running
  const pace = finishedRate(s.history, 5);
  return (
    <>
      <Readouts
        rows={[
          ["Requests / min", s.complete && pace?.minutes === 5 ? count(Number(pace.rate.toFixed(1))) : "—"],
          ["API p95", ms(s.p95_ms)],
          [callbacks ? "Failure rate" : "5xx rate", rate, failures ? "amber" : "white"],
          ["4xx responses", count(s.client_errors)],
          ["5xx responses", count(s.server_errors)],
          callbacks ? ["Duplicates", count(s.duplicates)] : ["Requests", count(s.requests)],
        ]}
      />
      <p>Last activity on this server · {s.last_at ? formatDateTime(parseTime(s.last_at)) + " SAST" : "None recorded"}</p>
      {!s.complete && <Note>* Partial window. The rate per minute appears after five minutes.</Note>}
      {excluded > 0 && (
        <p>
          Traffic includes {count(excluded)} unverified 4xx {excluded === 1 ? "response" : "responses"}.
          {" "}Health, failure rate and p95 exclude these requests.
        </p>
      )}
      {graded > 0 && s.p95_ms == null && <p>Too few requests to show a reliable p95.</p>}
      {!!s.slowest_routes?.length && (
        <Part title="Slowest web requests · 5 min">
          <table className="route-peaks">
            <thead>
              <tr><th>API route</th><th>SAST</th><th>HTTP</th><th>Peak</th></tr>
            </thead>
            <tbody>
              {s.slowest_routes.map((peak) => (
                <tr key={peak.route}>
                  <td>{peak.route}</td>
                  <td>{formatClock(parseTime(peak.at), true)}</td>
                  <td className={peak.status >= 500 ? "red" : undefined}>{peak.status}</td>
                  <td>{ms(peak.peak_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <small>Longest API response per route on this server. The p95 above covers all web requests.</small>
        </Part>
      )}
      {s.breakdown && (
        <Part title={callbacks ? "Webhook deliveries" : "Native apps"}>
          <table>
            <thead>
              <tr>
                <th>{callbacks ? "Provider" : "Platform"}</th>
                <th>Requests</th>
                <th>4xx</th>
                <th>5xx</th>
                {callbacks && <th>Repeats</th>}
              </tr>
            </thead>
            <tbody>
              {Object.entries(s.breakdown).map(([key, row]) => (
                <tr key={key}>
                  <td>{labels[key] || key}</td>
                  <td>{count(row.requests)}</td>
                  <td>{count(row.client_errors)}</td>
                  <td>{count(row.server_errors)}</td>
                  {callbacks && <td>{count(row.duplicates)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </Part>
      )}
      {callbacks && (billing === "disabled" || billing === "incomplete") && (
        <Note>Lago receiving is off on this server. Billing is {billing}.</Note>
      )}
      {(s.status === "degraded" || s.status === "failed") && <Steps plan={{
        evidence: callbacks
          ? count(failures) + " failed deliveries among " + count(graded) + " assessed attempts. Repeated deliveries may describe one update."
          : count(s.server_errors) + " server errors in " + count(s.requests) + " requests. " +
            (s.latency_only ? "The warning is for speed." : "Check slow requests separately."),
        next: callbacks ? "Compare the sender’s delivery time with the receiving record. Check for an existing update before replaying anything."
          : "Compare the affected route with other platforms and the last release. A slow response with a success code may have saved the work.",
        verify: callbacks ? "Confirm a new verified update was applied once to the intended record."
          : "Confirm the dealer can complete the task and inspect the next complete five-minute window on the same server.",
      }} />}
      {history.some((value) => value != null) && (
        <Part title={"Requests per minute · " + history.length + " min"}>
          <div className="source-history" role="img" aria-label={history.map((x) => x ?? "unknown").join(", ")}>
            <Micro values={history} tone={tone === "grey" ? "blue" : tone} bars />
          </div>
          <small>Oldest to last finished minute · Gaps indicate missing data</small>
        </Part>
      )}
      {s.home && <p>Sampled Home load p95 · {ms(s.home.p95_ms)} · {count(s.home.samples)} samples</p>}
      <p>
        {callbacks
          ? "Counts delivery attempts to registered endpoints. Repeats are acknowledged duplicates. A successful HTTP response confirms receipt only. Lago requires billing to be enabled."
          : "API response time excludes network and rendering time. Mobile browsers and installed web apps count as Web app."}
      </p>
    </>
  );
}
