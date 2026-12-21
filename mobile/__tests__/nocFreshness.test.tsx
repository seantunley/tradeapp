/** @jest-environment jsdom */
import React, { act } from "react";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { useReadingClock, useSnapshotStale } from "@/src/features/operations/useReadingClock";
import { buildWall, snapshotView, wallDeadlines, type Inputs } from "@/src/features/operations/wall/readings";
import { DEFAULT_THRESHOLDS } from "@/src/features/operations/noc/thresholds";

type Root = { render: (node: React.ReactNode) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRoot } = require("react-dom/client") as { createRoot: (el: Element) => Root };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.fetch = async () => { throw new Error("Unexpected wall request"); };

const start = 1700000000000;
const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  jest.useFakeTimers({ now: start });
  host = document.createElement("main");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  jest.useRealTimers();
});

test("operations retains the wall until the main, database or edge reading goes stale", () => {
  const input: Inputs = {
    at: start, frame: snapshotView(null, "live"), manual: false, held: false, busy: false,
    db: { receivedAt: start - 1000, failing: false, data: null },
    edge: { receivedAt: start, failing: false, data: null },
    dbTrend: [], requestDB: false, th: DEFAULT_THRESHOLDS, thresholdsFallback: false,
  };
  const deadlines = wallDeadlines(input);
  const rendered = jest.fn();
  function Board() {
    const now = useReadingClock(deadlines.main, deadlines.db, deadlines.edge);
    rendered();
    const wall = buildWall(input, now);
    return <span>{wall.live ? "live" : "stale"}{wall.dbOld && " db"}{wall.edgeOld && " edge"}</span>;
  }
  act(() => root.render(<Board />));
  advance(30000);
  expect(rendered).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("live");
  advance(1);
  expect(host.textContent).toBe("stale");
  advance(64000);
  expect(host.textContent).toBe("stale db");
  advance(1000);
  expect(host.textContent).toBe("stale db edge");
  expect(rendered).toHaveBeenCalledTimes(4);
  expect(wallDeadlines({ ...input, manual: true })).toEqual({
    main: start + 300000, edge: start + 300000, db: start + 299000,
  });
});

test("billing and security reschedule for new readings, on-demand mode and resume", () => {
  const rendered = jest.fn();
  function Board({ stamp, manual }: { stamp: number | null; manual: boolean }) {
    const stale = useSnapshotStale(stamp, manual);
    rendered();
    return <span>{stale ? "stale" : "live"}</span>;
  }
  const show = (stamp: number | null, manual = false) => act(() => root.render(<Board stamp={stamp} manual={manual} />));
  show(start);
  advance(60000);
  expect(rendered).toHaveBeenCalledTimes(1);
  show(Date.now());
  advance(120000);
  expect(host.textContent).toBe("live");
  advance(1);
  expect(host.textContent).toBe("stale");
  show(start, true);
  expect(host.textContent).toBe("live");
  jest.setSystemTime(start + 300001);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(host.textContent).toBe("stale");
  show(Date.now());
  expect(host.textContent).toBe("live");
  jest.setSystemTime(Date.now() + 120001);
  act(() => { window.dispatchEvent(new Event("pageshow")); });
  expect(host.textContent).toBe("stale");
  show(null);
  expect(host.textContent).toBe("stale");
  expect(jest.getTimerCount()).toBe(0);
});
