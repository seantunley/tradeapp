import { capeDev } from "../cape";
import React, { useEffect, useRef, useState } from "react";
import { formatBytes, formatClock, formatDateTime, parseTime } from "../model";
import { tasks } from "../workflowTasks";
import { colour, count, jobFailed, ms, names, nodeLabel, providerLabel, providerName, providerTitle, providerTone, time, type Tone } from "./readings";
import { Icon, type Glyph } from "./Icon";
import { glyph } from "./parts";
import { InboundDetails } from "./InboundDetails";
import { IncidentDetails } from "./IncidentDetails";
import { diagnosis, delivery, jobLabel } from "./diagnosis";
import { Jump, Links, Note, Readouts, Steps, Part, type DetailProps } from "./sections";

const signInSteps: Record<string, string> = {
  turnstile: "Cloudflare verification", admission: "Attempt limits", account_read: "Account lookup",
  password_check: "Password check", release_attempt: "Release sign-in slot", account_status: "Account eligibility",
  issue: "Session and final checks", audit: "Record sign-in", profile: "Prepare profile",
};

function Directory({ id, w, open }: DetailProps) {
  const [query, search] = useState(""),
    [tab, setTab] = useState("All");
  const options =
    id === "providers"
      ? [
          ...w.providers.map((r) => ({
            id: "flow:" + r.key,
            name: providerName(r),
            tone: providerTone(r),
            detail: providerLabel(r) + " · " + r.requests + " calls · " + ms(r.p95_ms),
            ic: glyph(r.key),
          })),
          ...w.inactive.map((key) => ({
            id: "flow:" + key,
            name: providerTitle(key),
            tone: "grey" as const,
            detail: w.lastSuccess[key]
              ? "Last success · " + formatDateTime(parseTime(w.lastSuccess[key])) + " SAST"
              : "No calls in 5 min",
            ic: glyph(key),
          })),
        ]
      : w.nodes.map((n) => ({
          id: "node:" + n.id,
          name: n.name,
          tone: colour(n.status),
          detail: nodeLabel(n) + " · " + n.source,
          ic: glyph(n.id),
        }));
  const list = options.filter(
    (r) =>
      (r.name + " " + r.detail).toLowerCase().includes(query.trim().toLowerCase()) &&
      (tab === "All" || (tab === "Needs attention" ? ["red", "amber"].includes(r.tone) : r.tone === "grey")),
  );
  return (
    <>
      <label className="search">
        <Icon name="Search" />
        <input
          type="search"
          aria-label="Find a service"
          placeholder="Find a service"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <div className="filters">
        {["All", "Needs attention", "No reading"].map((label) => (
          <button key={label} onClick={() => setTab(label)} aria-pressed={tab === label}>
            {label}
          </button>
        ))}
      </div>
      {list.length ? (
        <Links>
          {list.map((r) => (
            <Jump id={r.id} key={r.id} title={r.name} tone={r.tone} icon={r.ic} open={open} detail={r.detail} />
          ))}
        </Links>
      ) : (
        <Note>No matching readings in this window.</Note>
      )}
      <button className="primary quiet" onClick={() => open(id === "providers" ? "services" : "providers")}>
        {id === "providers" ? "All services" : "Provider calls"}
      </button>
    </>
  );
}

export function EmailActivity({ w, open }: Pick<DetailProps, "w" | "open">) {
  const mail = w.node("email");
  if (!mail?.providers?.includes("Postmark")) return null;
  const calls = w.linked(mail);
  const sends = calls.find((r) => r.key === "Postmark");
  const refused = sends?.message_refusals ?? 0;
  const last = w.lastSuccess.Postmark;
  return (
    <Part title="Postmark · Last 5 minutes">
      {sends ? (
        <Readouts rows={[
          ["Attempts", count(sends.requests)],
          ["Accepted", count(sends.failures == null ? null : sends.requests - sends.failures - refused)],
          ["Unconfirmed", count(sends.failures), sends.failures ? "amber" : "white"],
        ]} />
      ) : <Note>No Postmark sends in this window.</Note>}
      {refused > 0 && <p>Message refusals · {count(refused)}. These attempts are excluded from provider failures.</p>}
      <p>Acceptance doesn’t confirm inbox delivery. Check the notification log before resending an unconfirmed message.</p>
      <Links>
        <Jump id="flow:Postmark" title="Postmark sends" icon="Mail" open={open}
          tone={sends ? providerTone(sends) : "grey"}
          detail={sends ? ms(sends.p95_ms) + " p95 · Call history" : "Last acceptance · " +
            (last ? formatDateTime(parseTime(last)) + " SAST" : "None since startup")} />
        {calls.filter((r) => r.key !== "Postmark").map((r) => (
          <Jump key={r.key} id={"flow:" + r.key} title={r.key === "Postmark check" ? "Postmark connection checks" : providerName(r)}
            icon="Mail" open={open} tone={providerTone(r)} detail={count(r.requests) + (r.requests === 1 ? " call · " : " calls · ") + ms(r.p95_ms) + " p95"} />
        ))}
      </Links>
    </Part>
  );
}

function details(props: DetailProps) {
  const { id, w, open, actions } = props;
  const { frame: f } = w;
  const key = id.slice(id.indexOf(":") + 1);
  const page = (title: string, ic: Glyph, tone: Tone, body: React.ReactNode, label = "Operations") => ({
    title,
    ic,
    tone,
    body,
    label,
  });
  const wf = (which: string) => {
    const r = w.rows.find((row) => row.key === which);
    return (
      <Jump
        key={which}
        id={"wf:" + which}
        title={names[which]}
        icon={glyph(which)}
        tone={colour(r?.status)}
        detail={
          r ? r.requests + " samples · " + r.server_errors + " failed · " + ms(r.p95_ms) + " p95" : "No reading"
        }
        open={open}
      />
    );
  };
  if (["issue", "ack", "guide"].includes(id.split(":")[0]) || id === "list") {
    const issue = f.issues.find((i) => i.key === key);
    return page(
      id.startsWith("ack:") ? "Acknowledge incident" : (issue?.title ?? "Incident history"),
      "BellRing",
      issue ? "red" : "blue",
      <IncidentDetails {...props} />,
      issue
        ? issue.severity +
            " · " +
            (issue.acknowledged ? "Acknowledged" : issue.incidentId ? "Open" : "Observation")
        : "Incident history",
    );
  }
  if (id === "services" || id === "providers")
    return page(
      id === "services" ? "All services · " + w.nodes.length : "External services",
      "Network",
      "blue",
      <Directory key={id} {...props} />,
      "Service map · 5 min",
    );
  if (id === "workflows")
    return page(
      "Dealer workflows",
      "ListChecks",
      "blue",
      <>
        <p>
          API requests and sampled Home loads during the last 15 completed minutes. The same vehicle can appear in
          several requests.
        </p>
        <Links>{Object.keys(names).map(wf)}</Links>
        <Note>
          An asterisk marks a partial window. A dash means there is no reliable reading. Home includes device and
          network time and uses separate sampling permissions.
        </Note>
      </>,
    );
  if (id.startsWith("wf:")) {
    const r = w.rows.find((row) => row.key === key);
    const [title, about, check] = tasks[key] ?? [key, "Requests", "Check the endpoint."];
    const delta = r?.previous_ms != null && r.p95_ms != null ? r.p95_ms - r.previous_ms : null;
    const max = Math.max(1, ...(r?.series.map((p) => p.requests ?? 0) ?? []));
    return page(
      title,
      glyph(key),
      colour(r?.status),
      <>
        <p className="lede">{about} · 15-minute window on this server</p>
        {r && (r.status === "degraded" || r.status === "failed") && <Steps plan={{
          evidence: r.server_errors ? count(r.server_errors) + " of " + count(r.requests) + " samples failed."
            : "The workflow is slow. A slow request may still have completed.",
          next: check,
          verify: key === "home" ? "Compare a fresh set of Home loads with the previous period on the same platform."
            : "Confirm the expected result on the affected record and check a new completed window for errors and response time.",
        }} />}
        {r ? (
          <>
            <Readouts
              rows={[
                ["Samples", count(r.requests)],
                ["Failed", count(r.server_errors)],
                ["Failure rate", r.requests ? ((100 * r.server_errors) / r.requests).toFixed(1) + "%" : "—"],
                ["p95", ms(r.p95_ms), colour(r.status)],
                ["Prior 15 min", ms(r.previous_ms)],
                ["Change", delta == null ? "—" : (delta > 0 ? "+" : "") + ms(delta)],
              ]}
            />
            {(!r.complete || r.p95_ms == null) && (
              <Note>
                {!r.complete ? "Partial window. " : ""}p95 needs 20 samples. Missing values stay unknown.
              </Note>
            )}
            <Part title="Samples by minute">
              <div className="volbars">
                {r.series.map((p) => (
                  <div
                    key={p.at}
                    className={colour(r.status)}
                    style={{ height: p.requests == null ? 0 : Math.max(3, (100 * p.requests) / max) + "%" }}
                    title={formatClock(p.at * 1000) + " · " + count(p.requests)}
                  />
                ))}
              </div>
              <div className="spread">
                <small>{formatClock((f.workflows!.end - 900) * 1000)}</small>
                <small>SAST</small>
                <small>{formatClock(f.workflows!.end * 1000)}</small>
              </div>
            </Part>
          </>
        ) : (
          <Note>
            No reading.{" "}
            {key === "home"
              ? "Home requires client sampling and a security operator."
              : "Refresh to get the latest window."}
          </Note>
        )}
        {r?.status !== "degraded" && r?.status !== "failed" && <Part title="What to check"><p>{check}</p></Part>}
        {r?.route && <code>{r.route}</code>}
        <Links>
          {["photos", "trust_report"].includes(key) && (
            <>
              <Jump id="node:storage" title="File storage" open={open} icon="HardDrive" />
              {wf(key === "photos" ? "trust_report" : "photos")}
            </>
          )}
          <Jump id="api" title="API traffic" open={open} />
          <Jump id="list" title="Incidents" icon="BellRing" open={open} />
        </Links>
      </>,
      "Dealer workflow · " + (r?.status || "No reading"),
    );
  }
  if (id === "api" || id === "node:api" || id === "latency" || id === "errors") {
    return page(
      id === "errors" ? "Server errors" : id === "latency" ? "API response time" : "API traffic",
      "Activity",
      w.latency,
      <>
        <Readouts
          rows={[
            ["Requests · 5 min", count(w.n)],
            ["5xx · 5 min", count(w.e)],
            ["p95 · 1 min", ms(w.rt), w.latency],
          ]}
        />
        <Steps plan={diagnosis("api", w)} />
        {f.signInTimings?.length ? (
          <Part title="Sign-in steps · p95 over 5 min">
            <Readouts rows={f.signInTimings.map(r => [signInSteps[r.key] ?? r.key, ms(r.p95_ms) + " · " + count(r.requests) + " calls"])} />
            <Note>Each step covers the attempts that reached it on this server. Times can come from different sign-ins and cannot be added together.</Note>
          </Part>
        ) : null}
        <Note>
          {w.traffic?.inbound.complete === false ? "The five-minute window is partial. " : ""}The chart and the
          rate per minute use finished minutes. The five-minute counts include the current minute, so a new failure
          shows at once. The p95 tile covers the most recent complete minute. The critical limit is{" "}
          {ms(w.limit)}.
        </Note>
        <Links>
          {Object.entries(w.traffic?.sources ?? {}).map(([source, row]) => (
            <Jump key={source} id={"node:" + source} open={open} title={w.node(source)?.name || source}
              detail={count(row.requests) + " requests"} icon={glyph(source)} tone={colour(row.status)} />
          ))}
          <Jump id="workflows" open={open} title="Dealer workflows" icon="ListChecks" />
          <Jump id="list" open={open} title="Incidents" icon="BellRing" />
        </Links>
        {w.traffic?.sources && w.n != null && (
          <p>Other API traffic · {count(w.n - Object.values(w.traffic.sources).reduce((n, s) => n + s.requests, 0))} requests
            including preflights and clients without a recognised source.</p>
        )}
        <Part title="Minute readings · SAST">
          <table>
            <thead>
              <tr>
                <th>Minute</th>
                <th>Requests</th>
                <th>5xx</th>
                <th>p95</th>
              </tr>
            </thead>
            <tbody>
              {w.series
                .slice()
                .reverse()
                .map((p) => (
                  <tr key={p.at}>
                    <td>{time(p.at)}</td>
                    <td>{count(p.requests)}</td>
                    <td>{count(p.server_errors)}</td>
                    <td className={w.risk("api_p95_ms", p.p95_ms)}>{ms(p.p95_ms)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Part>
        <button className="primary quiet" onClick={() => void actions.onExit("endpoints")}>
          Inspect endpoints
        </button>
      </>,
      f.region || "API server",
    );
  }
  if (id === "database" || id === "node:database") {
    const s = w.stats;
    return page(
      "PostgreSQL",
      "Database",
      w.dbTone,
      <>
        <Steps plan={diagnosis("database", w)} />
        {f.db?.poolBusy != null && <p>{diagnosis("database_pool", w).evidence}</p>}
        {w.requestDB ? (
          <>
            <Note>Development reads database details on demand. Reading them can wake the primary database.</Note>
            <button className="primary" disabled={w.held} onClick={() => void actions.onInspectDB()}>
              Read database details
            </button>
          </>
        ) : (
          <Note tone={w.dbOld ? "amber" : "grey"}>
            {w.dbOld ? "Last known details. " : s && !s.complete ? "Partial reading. " : ""}
            {w.db.receivedAt
              ? "Received " + formatClock(w.db.receivedAt, true) + " SAST · Cached for " + s?.age_seconds + " s"
              : w.db.failing
                ? "Database detail unavailable."
                : "Waiting for the database reading."}
          </Note>
        )}
        <Readouts
          rows={[
            ["Round trip", ms(w.dbMs)],
            ["Connections", w.conn ? w.conn.total + " / " + w.conn.max : "—"],
            ["Cache hit · since reset", w.hit != null ? (100 * w.hit).toFixed(1) + "%" : "—"],
            ["Size", formatBytes(s?.size.bytes ?? f.db?.size)],
            ["Waiting locks", count(s?.waiting_locks)],
            ["Deadlocks · since reset", count(s?.deadlocks)],
          ]}
        />
        <Note>Cache hit and deadlocks add up from the last time PostgreSQL reset its statistics. They are not a recent
          reading, so an old deadlock stays in the count.</Note>
        {w.used != null && (
          <Part title="Connection headroom">
            <div className="hbar">
              <i style={{ width: Math.min(w.used, 100) + "%" }} />
            </div>
            <small>
              Warning at {w.th.db_connections_pct.warn}% · Critical at {w.th.db_connections_pct.crit}%
            </small>
          </Part>
        )}
        <Links>
          {["tls", "store", "backup"].map((k) => (
            <Jump key={k} id={k} title={w.status.find((r) => r.id === k)!.name} icon={glyph(k)} open={open} />
          ))}
        </Links>
        <button className="primary quiet" onClick={() => void actions.onExit("database")}>
          Open database view
        </button>
      </>,
      "Primary database",
    );
  }
  if (id === "edge") {
    if (capeDev) return page("Cloudflare Tunnel", "Cloud", "blue",
      <Note tone="amber">Inspect the tunnel process in Topology and API traffic in Operations. Zone firewall analytics are not connected.</Note>);
    const r = w.edge.data;
    return page(
      "Cloudflare Worker",
      "Cloud",
      "blue",
      <>
        {w.edgeOld && <Note tone="amber">The analytics reading is stale or unavailable.</Note>}
        {r?.status === "available" ? (
          <Readouts
            rows={[
              ["Requests", count(r.requests)],
              ["Errors", count(r.errors)],
              ["CPU p99", ms(r.cpu_p99_ms)],
              ["Subrequests", count(r.subrequests)],
              ["From", time(r.start)],
              ["Until", time(r.end)],
            ]}
          />
        ) : (
          <Note>
            {r?.status === "not_configured"
              ? "Worker analytics are disconnected."
              : r?.status === "no_data"
                ? "No samples in this interval."
                : r?.status === "invalid_configuration"
                  ? "Check the Worker and account configuration."
                  : "No current Worker readings."}
          </Note>
        )}
        <p>
          Worker requests include frontend traffic and calls to the origin. CPU p99 excludes time waiting for the
          API. Worker errors and API failures are counted separately.
        </p>
        <Links>
          <Jump id="api" title="API traffic" open={open} />
          <Jump id="node:edge" title="Edge zone probe" open={open} icon="Cloud" />
        </Links>
      </>,
      "Independent source · Last 15 completed minutes",
    );
  }
  if (id.startsWith("flow:")) {
    const r = w.flows.find((row) => row.key === key);
    const parent = w.nodes.find((n) => n.providers?.includes(key));
    return page(
      providerTitle(key),
      glyph(key),
      colour(r?.status),
      <>
        {r ? (
          <Readouts
            rows={[
              [key === "Postmark" ? "Attempts" : "Calls", count(r.requests)],
              [key === "Postmark" ? "Unconfirmed" : "Failed", count(r.failures)],
              ["p95", ms(r.p95_ms)],
            ]}
          />
        ) : (
          <Note>No calls in the latest reading.</Note>
        )}
        {(!r || !r.requests || r.status === "failed" || r.status === "degraded") && (
          <Steps plan={diagnosis("provider:" + key, w)} />
        )}
        {w.traffic?.provider_last_success && key !== "Other" && (
          <p>Last success on this server · {w.lastSuccess[key]
            ? formatDateTime(parseTime(w.lastSuccess[key])) + " SAST"
            : "None recorded since startup"}</p>
        )}
        {key === "Postmark" && <p>Message refusals · {count(r?.message_refusals ?? 0)}. These count as calls only.
          Unconfirmed attempts include account errors, throttling, and missing or invalid replies.</p>}
        {key === "Postmark check" && <p>Connection checks verify access to the server. They send no email.</p>}
        {(key === "CarTrust" || key === "TransUnion") && (
          <p>{key === "CarTrust"
            ? "Report orders via Kredo. Incoming deliveries appear under Webhooks."
            : "Trade and retail value requests via Kredo."}</p>
        )}
        {w.traffic?.series.providers[key]?.length ? (
          <Part title="Five-minute call history · SAST">
            <table>
              <thead>
                <tr>
                  <th>Minute</th>
                  <th>Calls</th>
                  <th>Failed</th>
                  <th>p95</th>
                </tr>
              </thead>
              <tbody>
                {w.traffic.series.providers[key].map((p) => (
                  <tr key={p.at}>
                    <td>{time(p.at)}</td>
                    <td>{count(p.requests)}</td>
                    <td>{count(p.failures)}</td>
                    <td>{ms(p.p95_ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Part>
        ) : null}
        <p>{w.traffic?.outbound_scope || "Measured outbound calls from this API server."}</p>
        {parent?.id === "storage" && (
          <Note>
            Storage timings include retries. Calls are shared across workflows and cannot be attributed to a
            specific PDF.
          </Note>
        )}
        <Links>
          {parent && <Jump id={"node:" + parent.id} title={parent.name} open={open} icon={glyph(parent.id)} />}
          {parent?.id === "storage" && (
            <>
              {wf("trust_report")}
              {wf("photos")}
            </>
          )}
          <Jump id="providers" title="All external services" icon="Waypoints" open={open} />
        </Links>
      </>,
      "External service · 5 min",
    );
  }
  if (id.startsWith("node:")) {
    const n = w.node(key),
      links = w.linked(n);
    const inbound = w.traffic?.sources?.[key];
    const grade = inbound && n?.status === "unknown"
      ? inbound.requests ? "Measured" : inbound.complete ? "No traffic" : "Collecting"
      : nodeLabel(n);
    const pairs = w.t?.edges.filter((e) => e.from === key || e.to === key) ?? [];
    return page(
      n?.name || key,
      glyph(key),
      colour(n?.status),
      <>
        <p className="lede">{n?.source || "No current reading for this node."}</p>
        {inbound && <InboundDetails source={inbound} billing={w.frame.billing} />}
        {n?.needs && <Note>{n.needs}</Note>}
        {n && !inbound && ["failed", "degraded"].includes(n.status) && <Steps plan={diagnosis(key, w)} />}
        {key === "background_jobs" && <Jump id="jobs" title="Check job runs" icon="Timer" open={open} />}
        {links.length > 0 && (
          <Part title="Measured calls">
            <Links>
              {links.map((r) => (
                <Jump
                  key={r.key}
                  open={open}
                  id={"flow:" + r.key}
                  title={providerName(r)}
                  detail={r.requests + " calls · " + ms(r.p95_ms) + " p95"}
                  icon={glyph(r.key)}
                  tone={providerTone(r)}
                />
              ))}
            </Links>
          </Part>
        )}
        {key === "storage" && (
          <Links>
            {wf("trust_report")}
            {wf("photos")}
          </Links>
        )}
        {key === "edge" && (
          <Links>
            <Jump id="edge" open={open} title="Worker analytics" icon="Cloud" />
          </Links>
        )}
        {pairs.length > 0 && (
          <Part title="Declared connections">
            <Links>
              {pairs.map((e) => {
                const other = e.from === key ? e.to : e.from;
                return (
                  <Jump
                    key={other}
                    id={"node:" + other}
                    icon={glyph(other)}
                    open={open}
                    title={w.node(other)?.name || other}
                    detail={e.from === key ? "Depends on" : "Used by"}
                  />
                );
              })}
            </Links>
          </Part>
        )}
        <button className="primary quiet" onClick={() => open("services")}>
          All services
        </button>
      </>,
      "Service map · " + grade,
    );
  }
  const flag = w.status.find((r) => r.id === id);
  if (flag)
    return page(
      flag.name,
      glyph(id),
      flag.tone,
      <>
        {id === "alert" ? <Steps plan={delivery(f)} /> : <p className="lede">{flag.detail}</p>}
        {id === "jobs" && <>
          {!f.jobs.length && <Note>No scheduler readings on this server. Check the deployment and worker registration.</Note>}
          {f.jobs.some(jobFailed) && <Steps plan={diagnosis("background_jobs", w)} />}
          {[...f.jobs].sort((a, b) => Number(jobFailed(b)) - Number(jobFailed(a))).map((j) => (
            <Part key={j.id} title={jobLabel(j.id)}>
              <p><b className={jobFailed(j) ? "red" : undefined}>{j.health_error === "RunOverdue" ? "Running too long"
                : j.health_error === "NextCheckOverdue" ? "Scheduled run overdue" : j.status === "stopped" ? "Stopped"
                : jobFailed(j) ? "Failed" : j.in_progress ? "Running now" : j.health || j.status}</b>
                {j.backlog != null && " · Backlog " + count(j.backlog)}</p>
              <p>Last success {formatDateTime(parseTime(j.last_success))} · Next run {formatDateTime(parseTime(j.next_run))} SAST</p>
              <small>{j.id}</small>
            </Part>
          ))}
        </>}
        {id === "store" && f.store !== "available" && <Note tone="amber">Keep an independent incident log while history is unavailable. Confirm new readings are stored before relying on alerts or acknowledgements.</Note>}
        {id === "billing" && <Note>Open Billing NOC in Operations to check invoice queues and the last successful sync. Confirm a new successful run before treating billing as operational.</Note>}
        {(id === "backup" || id === "tls") && <>
          <Steps plan={diagnosis(id === "backup" ? "backups" : "database_tls", w)} />
          <button className="primary quiet" onClick={() => void actions.onExit("protection")}>Open Encryption &amp; backups</button>
        </>}
        {id === "email" && <>
          <EmailActivity w={w} open={open} />
          <Steps plan={diagnosis("email", w)} />
          {!w.node("email")?.providers?.includes("Postmark") &&
            <Jump id="flow:E-mail" title="Inspect email calls" icon="Mail" open={open} />}
        </>}
        <Links>
          <Jump id="services" open={open} title="Service directory" icon="Network" />
          <Jump id="list" open={open} title="Incident history" icon="History" />
        </Links>
      </>,
      "Coverage · " + flag.value,
    );
  return page(
    "Data sources & controls",
    "CircleHelp",
    "blue",
    <>
      <p>
        F toggles full screen. P pauses live readings or refreshes on demand. Esc closes the current panel or
        exits the wall. Select a metric, row or node for details.
      </p>
      <Part title="Reading the wall">
        <p>
          Solid lines show measured activity. Dashed lines show declared routes. A moving dot represents traffic,
          never an individual request. A grey reading is unknown, off or unmeasured.
        </p>
        <p>
          Workflows cover 15 completed minutes. The request rate and traffic chart use finished minutes. Error and
          provider counts use five minutes including the current one. The primary database, Worker and incident store report independently.
        </p>
      </Part>
      <Note tone={w.thresholdsFallback ? "amber" : "blue"}>
        {w.thresholdsFallback
          ? "Thresholds are loading or unavailable. The last readings or defaults apply."
          : "Thresholds received."}{" "}
        API critical limit · {ms(w.limit)}.
      </Note>
      <button className="primary quiet" onClick={() => void actions.onExit("thresholds")}>
        Review thresholds
      </button>
    </>,
  );
}
export function Inspector(props: DetailProps & { onClose: () => void; onBack?(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { id, w, onClose, onBack, actions } = props;
  const page = details(props);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    ref.current!.scrollTop = 0;
    ref.current?.querySelector<HTMLButtonElement>(".close")?.focus({ preventScroll: true });
  }, [id]);
  return (
    <dialog
      id="side"
      ref={ref}
      aria-labelledby="noc-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current && e.clientX < e.currentTarget.getBoundingClientRect().left) onClose();
      }}
    >
      <div className="insHead">
        {onBack ? (
          <button className="back" onClick={onBack}>
            <Icon name="ChevronLeft" />
            Back
          </button>
        ) : (
          <span className="eyebrow">TradeApp · Operations</span>
        )}
        <button className="close" onClick={onClose} aria-label="Close panel">
          <Icon name="X" />
        </button>
      </div>
      <div className="inside">
        <div className="dtitle">
          <span className={"dsymbol " + (w.live ? page.tone : "grey")}>
            <Icon name={page.ic} />
          </span>
          <div>
            <div className={"dlabel " + (w.live ? page.tone : "grey")}>{page.label}</div>
            <h1 id="noc-title">{page.title}</h1>
          </div>
        </div>
        <small className="context">
          {w.server} · {formatDateTime(parseTime(w.frame.at))} SAST
        </small>
        {!w.live && (
          <Note tone="amber">
            {w.held
              ? "Readings paused."
              : w.stale
                ? "Current status unknown. Showing the last available readings."
                : "Waiting for readings."}
          </Note>
        )}
        {page.body}
        {!w.held && !id.startsWith("ack:") && (
          <button className="primary quiet" disabled={w.busy} onClick={() => void actions.onRefresh()}>
            <Icon name="RefreshCw" />{id.startsWith("issue:") ? "Refresh incident evidence" : "Refresh server reading"}
          </button>
        )}
      </div>
    </dialog>
  );
}
