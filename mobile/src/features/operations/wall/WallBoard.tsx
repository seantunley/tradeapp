import { capeDev } from "../cape";
import React from "react";
import { formatClock, formatDateTime, formatSpan, parseTime } from "../model";
import { Icon, type Glyph } from "./Icon";
import {
  colour,
  count,
  ms,
  names,
  providerLabel,
  providerName,
  providerTone,
  type Tone,
  type Wall,
} from "./readings";
import { DatabasePanel, Micro, Traffic } from "./Charts";
import { Dot, Head, glyph, type Open } from "./parts";
type Props = { w: Wall; open: Open };

function Metrics({ w, open }: Props) {
  const { frame: f, series, pace, rate, n, e, rt, dbMs, dbTone, latency, edge, edgeOld, limit, risk } = w;
  const stat = (
    id: string,
    ic: Glyph,
    label: string,
    value: string,
    unit: string,
    note: string,
    tone: Tone,
    extra: React.ReactNode,
  ) => (
    <button className={"metric" + (id === "edge" && edgeOld ? " old" : "")} onClick={() => open(id)}>
      <span className="mlab">
        <Icon name={ic} />
        {label}
      </span>
      <span className="stat">
        <b className={tone + (value.length > 5 ? " long" : "")}>{value}</b>
        <span className="unit">{unit}</span>
        {extra}
      </span>
      <small>{note}</small>
    </button>
  );
  const op = edge.data,
    cf = op?.status === "available" ? op : null;
  const err = risk("api_error_rate", rate);
  const dbText =
    f.db?.status === "failed"
      ? "Probe failed"
      : w.manual || f.db?.measurement === "on_demand_only"
        ? "Probe on demand"
        : "No reading";
  const partial = w.traffic?.inbound.complete === false || (!!w.traffic && (pace?.minutes ?? 0) < 5);
  const length = partial ? "Partial · 5 min" : pace ? count(pace.total) + " in 5 full min" : "No reading";
  return (
    <section className="metrics" aria-label="Key readings">
      {stat(
        "api",
        "Activity",
        "API requests",
        partial || !pace ? "—" : count(Number(pace.rate.toFixed(1))),
        "/min",
        length,
        "white",
        <Micro values={series.map((p) => p.requests)} tone="blue" />,
      )}
      {stat(
        "latency",
        "Timer",
        "API p95",
        rt == null ? "—" : ms(rt).split(" ")[0],
        rt == null ? "" : rt >= 1000 ? "s" : "ms",
        f.api?.isolated_slow ? count(f.api.over_limit) + " of " + count(f.api.requests) + " slow · 1 min"
          : "Last minute · " + ms(limit) + " limit",
        latency === "green" ? "white" : latency,
        <Micro values={series.map((p) => p.p95_ms)} tone={latency === "green" ? "blue" : latency} />,
      )}
      {stat(
        "errors",
        "CircleAlert",
        "Server errors",
        rate == null ? "—" : (100 * rate).toFixed(2),
        "%",
        count(e) + " of " + count(n) + (w.traffic?.inbound.complete === false ? " · Partial" : " · 5 min"),
        err === "green" ? "white" : err,
        <Micro values={series.map((p) => p.server_errors)} bars tone={e && err === "green" ? "amber" : err} />,
      )}
      {stat(
        "database",
        "Database",
        "Database latency",
        dbMs == null ? "—" : ms(dbMs).split(" ")[0],
        dbMs == null ? "" : dbMs >= 1000 ? "s" : "ms",
        dbMs == null ? dbText : "Primary · Round trip",
        dbTone === "green" ? "white" : dbTone,
        dbMs == null ? (
          <Icon name={dbTone === "red" ? "CircleAlert" : "CirclePause"} />
        ) : (
          <Micro values={w.dbTrend} tone={dbTone} />
        ),
      )}
      {stat(
        "edge",
        "Cloud",
        capeDev ? "Cloudflare Tunnel" : "Cloudflare Worker",
        capeDev ? "—" : cf ? count(cf.requests) : op?.status === "not_configured" ? "Off" : "—",
        cf ? "req" : "",
        capeDev ? "Zone analytics unavailable" : edgeOld
          ? "Last read unavailable or old"
          : cf
            ? count(cf.errors) + " errors · 15 min"
            : op?.status === "not_configured"
              ? "Analytics disconnected"
              : op?.status === "no_data"
                ? "No samples"
                : op
                  ? "Analytics unavailable"
                  : "Checking analytics",
        cf?.errors ? "amber" : cf ? "white" : "grey",
        cf ? (
          <span className="cpumini">
            <strong>{ms(cf.cpu_p99_ms)}</strong>CPU p99
          </span>
        ) : (
          <Icon name="CloudOff" />
        ),
      )}
    </section>
  );
}

function Workflows({ w, open }: Props) {
  return (
    <section className="panel wf">
      <Head
        title="Dealer workflows"
        icon="ListChecks"
        meta="15 min"
        action="Details"
        onClick={() => open("workflows")}
      />
      <div className="cols wcols">
        <span>Workflow</span>
        <span>Samples</span>
        <span>Failed</span>
        <span>p95</span>
        <span>Volume</span>
      </div>
      <div className="rows">
        {Object.entries(names).map(([key, name]) => {
          const r = w.rows.find((item) => item.key === key);
          const c = r?.key === "home" && r.status === "unknown" && r.requests ? "blue" : colour(r?.status);
          const alert = c === "red" || c === "amber";
          return (
            <button
              key={key}
              className={"tbl wcols" + (alert ? " tint " + c : "")}
              onClick={() => open("wf:" + key)}
              title={!r ? "No reading" : !r.complete ? "Partial window" : r.status}
            >
              <span className="name">
                <Dot tone={c} />
                {name}
              </span>
              <span>{r ? count(r.requests) + (!r.complete ? "*" : "") : "—"}</span>
              <span className={r?.server_errors ? c : "muted"}>{r?.requests ? count(r.server_errors) : "—"}</span>
              <b className={alert || (!r?.p95_ms && r?.p95_ms !== 0) ? c : "white"}>{ms(r?.p95_ms)}</b>
              <span>{r?.requests ? <Micro values={r.series.map((p) => p.requests)} tone={c} bars /> : "—"}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Providers({ w, open }: Props) {
  const list = w.providers.slice(0, 6);
  return (
    <section className="panel sv">
      <Head
        title="External services"
        icon="Waypoints"
        meta="5 min"
        action="All services"
        onClick={() => open("providers")}
      />
      <div className="cols pcols">
        <span>Provider</span>
        <span>Calls</span>
        <span>Failed</span>
        <span>p95</span>
        <span>State</span>
      </div>
      {!list.length && !w.quiet.length ? (
        <button className="empty" onClick={() => open("services")}>
          {w.t ? "No provider calls in this window" : "Waiting for provider readings"}
        </button>
      ) : (
        <div className="rows">
          {list.map((r) => {
            const c = providerTone(r),
              alert = c === "red" || c === "amber";
            return (
              <button
                key={r.key}
                className={"tbl pcols" + (alert ? " tint " + c : "")}
                onClick={() => open("flow:" + r.key)}
              >
                <span className="name">
                  <Icon name={glyph(r.key)} />
                  <span className="clip">{providerName(r)}</span>
                </span>
                <span>{count(r.requests)}</span>
                <span className={r.failures ? c : "muted"}>{count(r.failures)}</span>
                <b className={alert ? c : "white"}>{ms(r.p95_ms)}</b>
                <span className={"tag " + c}>
                  <Dot tone={c} />
                  {providerLabel(r)}
                </span>
              </button>
            );
          })}
          {w.quiet.map((key) => (
            <button
              key={key}
              className="tbl pcols"
              onClick={() => open("flow:" + key)}
            >
              <span className="name">
                <Icon name={glyph(key)} />
                <span className="clip">
                  {key === "File storage SDK" ? "File storage" : key === "Google (FCM)" ? "Google FCM" : key}
                </span>
              </span>
              {w.lastSuccess[key] ? (
                <span className="last-ok clip" title={formatDateTime(parseTime(w.lastSuccess[key])) + " SAST"}>
                  Last OK · {formatDateTime(parseTime(w.lastSuccess[key]))}
                </span>
              ) : (
                <><span>—</span><span>—</span><b>—</b></>
              )}
              <span className="tag grey">
                <Dot tone="grey" />
                No calls
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function ServiceMap({ w, open }: Props) {
  const { t, nodes, node, linked } = w;
  const paths: React.ReactNode[] = [];
  function box(id: string, title: string, lane: number, y: number) {
    const item = node(id),
      rows = linked(item).filter((p) => p.requests);
    const calls = rows.reduce((sum, r) => sum + r.requests, 0);
    const source = lane === 0 ? w.traffic?.sources?.[id] : undefined;
    const measured = source ? source.requests > 0 : id === "database" ? w.dbMs != null : calls > 0;
    const status = colour(item?.status);
    const c = source && measured && status === "grey" ? "blue" : status,
      role = lane === 1 && c === "green" ? "blue" : c;
    const note =
      lane === 0
        ? source
          ? source.requests
            ? item?.latency_only
              ? "Slow · " + count(source.requests) + (source.complete ? "" : "*")
              : count(source.requests) + (source.complete ? " req" : " req*")
            : source.complete ? "No traffic" : "Collecting"
          : ""
        : lane === 1
          ? count(w.n) + " requests"
          : id === "database"
            ? w.dbMs != null
              ? ms(w.dbMs)
              : c === "red"
                ? "Failed"
                : "No probe"
            : id === "storage" && rows.length === 1
              ? ms(rows[0].p95_ms)
              : calls
                ? count(calls) + " calls"
                : c === "grey"
                  ? "No reading"
                  : item?.status;
    const edge = t?.edges.some((e) =>
      lane === 0 ? e.from === id && e.to === "api" : e.from === "api" && e.to === id,
    );
    if (edge && lane !== 1) {
      const d =
        lane === 0
          ? "M220 " + y * 5 + " C302 " + y * 5 + " 277 250 365 250"
          : "M585 250 C676 250 634 " + y * 5 + " 730 " + y * 5;
      const ink = "var(--" + (measured ? c : "grey") + ")";
      paths.push(
        <g key={id}>
          <path
            d={d}
            stroke={ink}
            strokeWidth={c === "amber" ? 2.9 : 1.8}
            vectorEffect="non-scaling-stroke"
            strokeOpacity=".6"
            strokeDasharray={measured ? undefined : "4 5"}
            fill="none"
          />
          {measured && w.live && !w.manual && (
            <circle r="4.7" fill={ink}>
              <animateMotion
                dur={c === "amber" ? "3.3s" : "2.25s"}
                begin={-y * 0.04 + "s"}
                repeatCount="indefinite"
                path={d}
              />
            </circle>
          )}
        </g>,
      );
    }
    return (
      <button
        key={id}
        title={source ? item?.source : undefined}
        style={{ top: y + "%" }}
        className={"node lane" + lane + " " + role}
        onClick={() => open("node:" + id)}
      >
        <Icon name={glyph(id)} />
        <span>
          <b>{title}</b>
          {note && <small>{note}</small>}
        </span>
        {lane === 2 && <Dot tone={c} />}
      </button>
    );
  }
  const boxes = t
    ? [
        box("web", "Web app", 0, 16),
        box("mobile", "Mobile", 0, 50),
        box("webhooks", "Webhooks", 0, 84),
        box("api", "TradeApp API", 1, 50),
        box("database", "PostgreSQL", 2, 11),
        box(
          "storage",
          linked(node("storage")).some((r) => r.key === "File storage SDK") ? "R2 storage" : "File storage",
          2,
          37,
        ),
        box("vehicle_reports", "Vehicle data", 2, 63),
        box("push", "Push", 2, 89),
      ]
    : null;
  return (
    <section className="panel mp">
      <Head
        title="Service map"
        icon="Network"
        meta="5 min"
        action={t ? nodes.length + " services" : "Details"}
        onClick={() => open("services")}
      />
      {boxes ? (
        <div className="topo">
          <svg viewBox="0 0 1000 500" preserveAspectRatio="none" aria-hidden="true">
            {paths}
          </svg>
          {boxes}
        </div>
      ) : (
        <span className="empty">Waiting for a matching API snapshot</span>
      )}
      <div className="key">
        <span>
          <i />
          Measured
        </span>
        <span>
          <i className="dash" />
          Declared only
        </span>
        <span className="clip">
          {w.server.length < 12 ? w.server + " · " : ""}
          {w.frame.region || "Current server"}
        </span>
      </div>
    </section>
  );
}

function Incident({ w, open }: Props) {
  const { frame: f, main: i, live, stale } = w;
  const store = f.store === "available",
    off = f.store === "not_configured",
    stored = i?.incidentId;
  const ack = stored && !i.acknowledged && live && f.operator;
  const previous = i?.service === "api" && i.handedOver;
  const problem = i?.unconfirmedSince || previous,
    old = stale || w.held;
  const role = old ? "grey" : problem ? "amber" : "red";
  const name = problem
    ? "Confirming recovery"
    : i?.acknowledged
      ? "Acknowledged"
      : stored
        ? "Unacknowledged"
        : "Live observation";
  const impact = i && w.sameServer(i) && i.service === "api" ? w.affected[0] : null;
  const recent = f.incidents.find((r) => r.resolved_at);
  const title = old
    ? "Current status unknown"
    : !f.at
      ? "Connecting"
      : f.open
        ? "Open incidents"
        : off
          ? "Live checks only"
          : !store
            ? "History unavailable"
            : "No open incidents";
  const brief = old
    ? "Refresh before taking action."
    : !f.at
      ? "Waiting for the first reading."
      : f.open
        ? "Open the full list for the latest records."
        : off
          ? "History and acknowledgements are paused. Current checks stay available."
          : !store
            ? "Only current observations are available."
            : recent
              ? "Last reported resolution at " + formatClock(Date.parse(recent.resolved_at!)) + " SAST."
              : "No open incidents in the shared store.";
  const slow =
    !previous && i?.service === "api" && w.sameServer(i) && i.message.includes("slowest 5%") && w.rt != null && w.rt > w.limit;
  const age = i?.openedAt && f.at ? formatSpan(i.openedAt, Date.parse(f.at)) : "";
  return (
    <section className="panel inc">
      <Head
        title="Incidents"
        icon="BellRing"
        meta={
          old ? "Last known" : store ? f.open + " open" : f.issues.length ? f.issues.length + " observed" : ""
        }
        action={f.issues.length > 1 || f.open > 1 ? "View all" : undefined}
        onClick={() => open("list")}
      />
      <div className="casebody">
        {i ? (
          <>
            <div className={"case " + role}>
              <div className="casetop">
                <span className="severity">{i.severity}</span>
                <strong>{old ? "Last known" : name}</strong>
                <span>{age}</span>
              </div>
              <b className="ititle">
                {!previous && i.service === "api" && i.message.includes("slowest 5%")
                  ? "API response time"
                  : i.title === i.message
                    ? i.service.replace(/_/g, " ")
                    : i.title}
              </b>
              <div className="icopy" title={i.message}>
                {slow ? "p95 reached " + ms(w.rt) + ", above the " + ms(w.limit) + " critical limit." : i.message}
              </div>
              <div className="follow">
                <Icon name={i.acknowledged ? "ClipboardCheck" : "FileText"} />
                <span className="clip">
                  {previous ? "Check the current server before closing" : i.acknowledged
                    ? "Acknowledgement logged"
                    : impact
                      ? names[impact.key] + " · " + impact.server_errors + " failures"
                      : i.instance || "Current server"}
                </span>
              </div>
            </div>
            <div className="btnrow">
              <button className="primary" onClick={() => open("issue:" + i.key)}>
                <Icon name="FileSearch" />
                Investigate
              </button>
              <button
                className="primary quiet"
                disabled={!!ack && w.busy}
                onClick={() => open((ack ? "ack:" : "guide:") + i.key)}
              >
                {ack ? "Acknowledge" : "Runbook"}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="clearcase">
              <div className={"stand " + (old || !store || f.open ? "grey" : "green")}>
                <Icon name={old || !store || f.open ? "CirclePause" : "CircleCheck"} />
              </div>
              <b>{title}</b>
              <p>{brief}</p>
            </div>
            <button className="primary quiet" onClick={() => open(store ? "list" : "store")}>
              <Icon name={store ? "History" : "Database"} />
              {store ? "Incident history" : "Monitoring coverage"}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

export function WallBoard({ w, open }: Props) {
  return (
    <div className="body">
      <Metrics w={w} open={open} />
      <div className="matrix">
        <Workflows w={w} open={open} />
        <ServiceMap w={w} open={open} />
        <Incident w={w} open={open} />
        <Traffic w={w} open={open} />
        <Providers w={w} open={open} />
        <DatabasePanel w={w} open={open} />
      </div>
      <footer>
        {w.status.map((s) => (
          <button key={s.id} className={"flag " + s.tone} onClick={() => open(s.id)}>
            <Icon name={glyph(s.id)} />
            <span>
              <small>{s.name}</small>
              <b>{s.value}</b>
            </span>
          </button>
        ))}
      </footer>
    </div>
  );
}
