import React, { useId, useState } from "react";
import { formatBytes } from "../model";
import { count, ms, time, type Tone, type Wall } from "./readings";
import { Dot, Head, type Open } from "./parts";

type Values = (number | null)[];
const good = (v: number | null): v is number => v != null && Number.isFinite(v);
const coord = (i: number, length: number, width: number) => (length === 1 ? width : (width * i) / (length - 1));

/** A gap is missing information. Do not interpolate it or draw it as zero. */
function Line({
  values,
  x,
  y,
  floor,
  big = false,
}: {
  values: Values;
  x: (i: number) => number;
  y: (value: number) => number;
  floor: number;
  big?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const chunks: string[][] = [];
  values.forEach((v, i) => {
    if (!good(v)) return;
    if (i === 0 || !good(values[i - 1])) chunks.push([]);
    chunks[chunks.length - 1].push(x(i) + "," + y(v));
  });
  return (
    <>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity=".3" />
          <stop offset="100%" stopColor="currentColor" stopOpacity=".01" />
        </linearGradient>
      </defs>
      {chunks.map((pts, i) => {
        const first = pts[0].split(",")[0],
          [last, cy] = pts[pts.length - 1].split(",");
        return (
          <g key={i}>
            <polygon
              points={first + "," + floor + " " + pts.join(" ") + " " + last + "," + floor}
              fill={"url(#" + id + ")"}
            />
            <polyline
              points={pts.join(" ")}
              strokeWidth={big ? 3.6 : 2.2}
              strokeLinejoin="round"
              fill="none"
              stroke="currentColor"
            />
            <circle
              cx={last}
              cy={cy}
              r={big ? 5 : 3}
              fill="currentColor"
              stroke="var(--surface)"
              strokeWidth={big ? 2 : 0}
            />
          </g>
        );
      })}
    </>
  );
}

export function Micro({ values, tone, bars = false }: { values: Values; tone: Tone; bars?: boolean }) {
  const measured = values.filter(good);
  if (!measured.length) return null;
  const max = Math.max(...measured, 1),
    min = bars ? 0 : Math.min(...measured) * 0.86;
  const x = (i: number) => 3 + coord(i, values.length, 124),
    y = (v: number) => 37 - ((v - min) / (max - min)) * 31;
  return (
    <svg className={"spark " + tone} aria-hidden="true" viewBox="0 0 132 42" preserveAspectRatio="none">
      {bars ? (
        values.map(
          (v, i) =>
            good(v) && (
              <rect
                key={i}
                x={x(i) - 2}
                y={v ? y(v) : 36}
                width="5"
                height={v ? 38 - y(v) : 2}
                fill="currentColor"
                opacity={v ? 0.95 : 0.35}
                rx="1"
              />
            ),
        )
      ) : (
        <Line values={values} x={x} y={y} floor={40} />
      )}
    </svg>
  );
}

function Plot({ values, limit, tone }: { values: Values; limit?: number; tone: Tone }) {
  const max = Math.max(...values.filter(good), 1);
  const step = 10 ** Math.floor(Math.log10(max));
  const peak = limit ? Math.max(limit * 1.5, max) : Math.ceil(max / step) * step;
  const x = (i: number) => 14 + coord(i, values.length, 532),
    y = (v: number) => 92 - (v / peak) * 84;
  const mark = limit ? y(limit) : 50;
  const axis = (n: number) => (n > 9999 ? Number((n / 1000).toFixed(1)) + "k" : String(n));
  return (
    <div className="plot">
      <div className="ylabels">
        <b>{limit ? ms(peak) : axis(peak)}</b>
        <b style={{ top: mark + "%", visibility: mark > 77 ? "hidden" : "visible" }}>
          {limit ? axis(limit) : axis(peak / 2)}
        </b>
        <b>0</b>
      </div>
      {values.some(good) ? (
        <svg className={tone} aria-hidden="true" viewBox="0 0 560 100" preserveAspectRatio="none">
          <path d="M0 8H560 M0 50H560 M0 92H560" stroke="#323b42" />
          {limit ? (
            <>
              <path
                d={"M0 " + mark + " H560"}
                stroke="var(--amber)"
                strokeWidth="1.35"
                strokeDasharray="6 6"
                opacity=".7"
              />
              <Line values={values} x={x} y={y} floor={92} big />
            </>
          ) : (
            values.map(
              (v, i) =>
                good(v) && (
                  <rect
                    key={i}
                    x={x(i) - 11}
                    y={y(v)}
                    height={92 - y(v)}
                    width="22"
                    rx="2.1"
                    fill="currentColor"
                    opacity={i >= values.length - 5 ? 0.94 : 0.58}
                  />
                ),
            )
          )}
        </svg>
      ) : (
        <span className="empty">No samples in this window</span>
      )}
    </div>
  );
}

export function Traffic({ w, open }: { w: Wall; open: Open }) {
  const [hover, set] = useState<{ index: number; left: number; width: number } | null>(null);
  const { series, limit, latency } = w;
  const req = series.map((p) => p.requests),
    peak = req.filter(good);
  const reading = hover && series[hover.index],
    speed = latency === "grey" ? "grey" : latency;
  const n = series.length;
  return (
    <section className="panel tf">
      <Head
        title="API traffic"
        icon="ChartNoAxesCombined"
        meta={n ? n + " min" : ""}
        action="Explore"
        onClick={() => open("api")}
      />
      <button
        className="charts"
        data-testid="noc-traffic"
        onClick={() => open("api")}
        onPointerLeave={() => set(null)}
        onPointerMove={(e) => {
          if (e.pointerType === "touch" || !n) return;
          const plot = e.currentTarget.querySelector(".plot svg")?.getBoundingClientRect();
          if (!plot?.width) return;
          const i = Math.max(
            0,
            Math.min(n - 1, Math.round(((((e.clientX - plot.left) / plot.width) * 560 - 14) * (n - 1)) / 532)),
          );
          if (hover?.index === i) return;
          const r = e.currentTarget.getBoundingClientRect();
          set({
            index: i,
            left: plot.left - r.left + ((14 + coord(i, n, 532)) * plot.width) / 560,
            width: r.width,
          });
        }}
      >
        <span className="subtitle">
          <Dot tone="blue" />
          Requests / min
          <span>
            Peak <b>{peak.length ? count(Math.max(...peak)) : "—"}</b>
          </span>
        </span>
        <Plot values={req} tone="blue" />
        <span className="subtitle">
          <Dot tone={speed} />
          Response time · p95<span className="limit">{ms(limit)} limit</span>
        </span>
        <Plot values={series.map((p) => p.p95_ms)} tone={speed} limit={limit} />
        <span className="axis">
          {series
            .filter((_, i) =>
              [0, Math.round((n - 1) / 4), Math.round((n - 1) / 2), Math.round(0.75 * (n - 1)), n - 1].includes(
                i,
              ),
            )
            .map((p) => (
              <span key={p.at}>{time(p.at)}</span>
            ))}
        </span>
        {hover && reading && (
          <>
            <span id="hoverline" style={{ left: hover.left }} />
            <span
              className="tooltip"
              style={
                hover.left < hover.width / 2
                  ? { left: hover.left + 12 }
                  : { right: hover.width - hover.left + 12 }
              }
            >
              <b>{time(reading.at)} SAST</b>
              <br />
              {count(reading.requests)} requests · {count(reading.server_errors)} errors
              <br />
              p95 {ms(reading.p95_ms)}
            </span>
          </>
        )}
      </button>
    </section>
  );
}

function Gauge({ title, note, value, tone }: { title: string; note: string; value?: number | null; tone: Tone }) {
  const xy = (t: number, r = 65) => {
    const a = Math.PI * (0.96 + 1.08 * t);
    return [90 + r * Math.cos(a), 81 + r * Math.sin(a)].map((n) => n.toFixed(2)).join(" ");
  };
  const line = (t: number) => "M" + xy(0) + " A65 65 0 " + (t > 1 / 1.08 ? 1 : 0) + " 1 " + xy(t);
  return (
    <span className={"gauge " + tone}>
      <span className="arc" style={{ display: "block" }}>
        <svg viewBox="0 0 180 99" aria-hidden="true">
          <path d={line(1)} fill="none" stroke="#323a42" strokeWidth="10" strokeLinecap="round" />
          {Array.from({ length: 25 }, (_, i) => (
            <path
              key={i}
              d={"M" + xy(i / 24, i % 6 === 0 ? 48 : 51) + " L" + xy(i / 24, 55)}
              stroke="#69747d"
              strokeWidth="1.3"
            />
          ))}
          {value != null && value > 0 && (
            <path
              d={line(Math.min(1, value / 100))}
              fill="none"
              stroke="currentColor"
              strokeWidth="10"
              strokeLinecap="round"
            />
          )}
        </svg>
        <b>
          {value == null ? (
            "—"
          ) : (
            <>
              {value}
              <small>%</small>
            </>
          )}
        </b>
      </span>
      <strong>{title}</strong>
      <small>{note}</small>
    </span>
  );
}

export function DatabasePanel({ w, open }: { w: Wall; open: Open }) {
  const { stats: s, conn, used, hit, risk, dbOld, requestDB } = w;
  const label = dbOld ? "Last known" : requestDB ? "On demand" : !s ? "No reading" : "Unavailable";
  const colour = risk("db_connections_pct", used);
  return (
    <section className={"panel db" + (dbOld ? " old" : "")}>
      <Head
        title="PostgreSQL"
        icon="Database"
        action="Inspect"
        meta={dbOld ? (w.db.failing ? "Read failed" : "Stale") : s && !s.complete ? "Partial" : ""}
        onClick={() => open("database")}
      />
      <button className="dbbody" onClick={() => open("database")}>
        <span className="gauges">
          <Gauge
            title="Connections"
            value={used == null ? null : Math.round(used)}
            note={conn && used != null ? conn.total + " of " + conn.max : label}
            tone={colour === "green" ? "blue" : colour}
          />
          <Gauge
            title="Cache hit"
            value={hit == null ? null : Number((hit * 100).toFixed(1))}
            note={hit == null ? label : "Since reset"}
            tone={risk("db_cache_hit", hit)}
          />
        </span>
        <span className="dbmini">
          <span>
            <small>Size</small>
            <b>{formatBytes(s?.size.bytes ?? w.frame.db?.size)}</b>
          </span>
          <span>
            <small>Waiting locks</small>
            <b className={s?.waiting_locks ? risk("waiting_locks", s.waiting_locks) : ""}>
              {count(s?.waiting_locks)}
            </b>
          </span>
          <span>
            <small title="Counted since PostgreSQL last reset its statistics">Deadlocks, total</small>
            <b>{count(s?.deadlocks)}</b>
          </span>
        </span>
      </button>
    </section>
  );
}
