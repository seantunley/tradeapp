/** @jest-environment jsdom */
/** Backup console (#1499): check times keep up with the pulse, and a missed reading never closes the limits form. */
import React, { act } from "react";
import { expect, jest, test } from "@jest/globals";
import { Alerts, Investigate, Thresholds } from "@/src/features/backups/Controls";
import { capeRoutes, capeState, CapeOverview, CapeDetails, CapePoints } from "@/src/features/backups/CapeMap";
import { CapeRecovery, type CapeReport } from "@/src/features/backups/CapeRecovery";
import { overviewState, sheetWaits } from "@/src/features/backups/overview";
import { when, withChecks, type Entry, type Summary } from "@/src/features/backups/model";

jest.mock("@/src/features/operations/wall/Icon", () => ({ Icon: () => null }));
type Root = { render: (node: React.ReactNode) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRoot } = require("react-dom/client") as { createRoot: (el: Element) => Root };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const now = Math.floor(Date.now() / 1000);
const sample: Summary = {
  now, enabled: true, operator: true, strong: true, heartbeat: now,
  settings: { revision: 2, limits: { age: [24, 26], railway: [25, 30], restore: [600, 1080], task: [15, 20] } },
  actions: { verify: false, retry: false },
  sources: {
    db: { data: { count: 3 }, fresh: true, code: "ok", at: now - 900, success: now - 900 },
    redis: { data: {}, fresh: false, code: "denied", at: now - 900, success: now - 9000 },
  },
  history: [], history_limited: false, feed: [], alerts: [],
};

test("Cape Town distinguishes a weekly drill, a newer copy and expired or missing evidence", () => {
  const host = document.body.appendChild(document.createElement("main"));
  const root = createRoot(host);
  const show = (overrides: CapeReport) => {
    const cape = { at: now, copy: now - 10, restore: now - 86400, matched: true, timer: true,
      kit_verified: true, railway_verified: true, ...overrides };
    act(() => root.render(<CapeRecovery s={{ ...sample, cape }} paused={false} />));
    return host.textContent;
  };
  try {
    expect(show({})).toContain("Weekly drill current · latest copy unconfirmed");
    expect(show({ restore: now })).toContain("recorded after this copy");
    expect(show({ restore_failed: true })).toContain("Drill failed");
    expect(show({ restore: now - 7 * 86400 })).toContain("No verified drill in seven days");
    expect(show({})).toContain("Drill verified · manual activation");
    expect(show({ railway_verified: false })).toContain("Drill unconfirmed · manual activation");
    expect(show({ at: now - 181 })).not.toContain("Drill verified");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

test("a check that found nothing new still moves its time; an older or missing time changes nothing", () => {
  const next = withChecks(sample, { db: [now, now], redis: [now - 10, now - 9000], vault: [now, now] });
  expect(next.sources.db).toEqual({ ...sample.sources.db, at: now, success: now });
  expect(next.sources.redis).toEqual({ ...sample.sources.redis, at: now - 10 });
  expect(next.sources.vault).toBeUndefined(); // never invents a reading the overview did not have
  expect(withChecks(sample, { db: [now - 5000, now - 5000] }).sources).toEqual(sample.sources);
  expect(withChecks(sample, undefined)).toBe(sample); // an older server
});

test("a missed reading keeps the limits form and what was typed; only Save waits", () => {
  // The console (a "use dom" page Jest can't mount) asks this which sheet gives way to "Refresh the data".
  expect(["alert", "retry", "verify", "limits"].map((type) => sheetWaits(type, true))).toEqual([true, true, true, false]);
  const host = document.body.appendChild(document.createElement("main"));
  const root = createRoot(host);
  const apply = jest.fn(async () => {});
  const show = (paused: boolean) => act(() => root.render(<Thresholds s={sample} apply={apply} paused={paused} />));
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === text)!;
  const type = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  const hours = () => host.querySelector<HTMLInputElement>("[aria-label=\"Recovery age (h) critical\"]");
  try {
    show(false);
    type(hours()!, "31");
    type(host.querySelector<HTMLSelectElement>("[aria-label=\"Reason\"]")!, "policy");
    expect(button("Save thresholds").disabled).toBe(false);
    show(true);
    expect(hours()?.value).toBe("31");
    expect(button("Save thresholds").disabled).toBe(true);
    expect(host.textContent).toContain("Refresh the data before saving. Your values are kept.");
    show(false);
    expect(hours()!.value).toBe("31");
    expect(button("Save thresholds").disabled).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

const receipt = { at: now, copy: now - 900, restore: now - 3600, matched: true, last_failed: false, restore_failed: false,
  timer: true, media: 9, bytes: 123456, db_backup: true, ops_backup: true };
const summary = { ...sample, cape: receipt };
const navStub = { logs: jest.fn(), points: jest.fn(), inspect: jest.fn(), category: jest.fn(), alert: jest.fn() };

test("a failed job keeps only the newest prior Cape pass for each timestamp, without upgrading any status", () => {
  const event = (kind: string, ago: number, extra: Partial<Entry> = {}): Entry =>
    ({ source: "aws", run: "", kind, occurred: now - ago, result: "passed", detail: {}, ...extra });
  const s = { ...sample, cape: { at: now, last_failed: true, restore_failed: true, matched: false },
    history: [event("copy", 600, { detail: { objects: 23 } }), event("restore", 900),
      event("copy", 60, { run: "earlier-deployment" }), event("copy", 30, { source: "vault" }),
      event("copy", 1800), event("copy", -60), event("restore", 60, { result: "failed" }), event("restore", 1800)] };
  const map = capeRoutes(s, false);
  expect(map.slice(0, 6).every(r => r.at === now - 600 && r.status === "Failed" && r.tone === "bad")).toBe(true);
  expect(map.slice(6).every(r => !r.at)).toBe(true);
  expect(capeState(s, false)).toMatchObject({ matched: false, weekly: false });
  expect(capeRoutes({ ...s, cape: {} }, false).every(r => r.tone === "unknown")).toBe(true);
  const host = document.body.appendChild(document.createElement("main"));
  const root = createRoot(host);
  try {
    act(() => root.render(<CapePoints s={s} paused={false} nav={navStub} />));
    expect(host.textContent).toContain("Last pass · " + when(now - 600));
    expect(host.textContent).toContain("Last pass · " + when(now - 900));
    expect(host.textContent).toContain("23 files");
    expect(host.querySelectorAll(".tag.red")).toHaveLength(2);
    expect(host.textContent).not.toMatch(/Readbacks matched|Weekly drill current/);
    expect(host.querySelectorAll('[role="img"][aria-label*="SAST"]')).toHaveLength(28);
    act(() => root.render(<CapeDetails s={s} paused={false} routes={map} id="media" nav={navStub} />));
    expect(host.querySelector(".tag.red")?.textContent).toBe("Failed");
    expect(host.textContent).toContain("23 archived files");
    act(() => root.render(<CapeOverview s={s} paused={false} routes={map} nav={navStub} inspect={navStub.inspect} />));
    expect(host.querySelectorAll(".metric .label.red")).toHaveLength(2);
    expect(host.querySelector(".bm-time")?.textContent).toContain(when(now - 600));
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

test("Cape risk and gap cards, alert check times and coverage distinguish an unavailable reading from a failed job", () => {
  const s = { ...summary, cape: { ...receipt, at: now - 60 }, alerts: [
    { source: "restore", id: null, severity: "critical", problem: "Restore drill failed", action: "Inspect the drill" },
    { source: "kit", id: null, severity: "gap", problem: "Kit unconfirmed", action: "Check the kit" },
  ] };
  const host = document.body.appendChild(document.createElement("main"));
  const root = createRoot(host);
  try {
    const manual = overviewState(s, true, false, now, now + 241);
    expect(manual).toEqual({ unavailable: false, paused: true });
    act(() => root.render(<CapeOverview s={s} paused={manual.unavailable} routes={capeRoutes(s, manual.unavailable)}
      nav={navStub} inspect={navStub.inspect} wall manual />));
    expect(host.querySelector("button.panel .tag.red")?.textContent).toBe("Recovery risk");
    expect(host.querySelector("button.panel .tag.blue")?.textContent).toBe("Monitoring gap");
    expect(host.querySelector("details.bm-coverage")?.hasAttribute("open")).toBe(false);
    expect(host.querySelector(".metric")?.textContent).toContain("Routes at refresh6/ 8");
    act(() => root.render(<CapeOverview s={s} paused routes={capeRoutes(s, true)} nav={navStub} inspect={navStub.inspect} />));
    expect(host.querySelector(".metric .value")?.textContent).toBe("—");
    expect(host.querySelector(".metric small")?.textContent).toBe("Unconfirmed");
    expect(host.querySelector(".bm-panel [aria-label='Receipt history']")).not.toBeNull();
    act(() => root.render(<CapeDetails s={s} paused routes={capeRoutes(s, true)} id="media" nav={navStub} />));
    expect(host.querySelector(".tag.grey")?.textContent).toBe("Last known");
    const legacy = { ...s, sources: { restore: sample.sources.db } };
    act(() => root.render(<Alerts s={legacy} inspect={navStub.alert} limits={navStub.points} />));
    expect(host.textContent?.match(/Last check · 1m ago/g)).toHaveLength(2);
    act(() => root.render(<Alerts s={{ ...legacy, cape: {} }} inspect={navStub.alert} limits={navStub.points} />));
    expect(host.textContent?.match(/Last check · No reading/g)).toHaveLength(2);
    act(() => root.render(<Alerts s={{ ...legacy, cape: undefined }} inspect={navStub.alert} limits={navStub.points} />));
    expect(host.textContent).toContain("Last check · 15m ago");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

test("Cape routes distinguish readbacks from drills and reject stale, failed and incomplete evidence", () => {
  const map = (update: CapeReport = {}, paused = false) => capeRoutes({ ...sample, cape: { ...receipt, ...update } }, paused);
  expect(map().map(r => r.tone)).toEqual([...Array(6).fill("saved"), "review", "review"]);
  expect(map({ at: now - 181, kit_verified: true }).every(r => r.tone === "unknown")).toBe(true);
  expect(map({ at: now + 1 }).every(r => r.tone === "unknown")).toBe(true);
  expect(map({}, true).every(r => r.tone === "unknown")).toBe(true);
  expect(map({ web_verified: true })[6]).toMatchObject({ status: "Tested", at: undefined });
  expect(map({ media: undefined })[2].tone).toBe("unknown");
  expect(map({ ops_backup: false })[3].tone).toBe("unknown");
  expect(map({ matched: false })[1].tone).toBe("unknown");
  expect(map({ copy: now + 1 })[0].tone).toBe("unknown");
  expect(map({ timer: false })[0].status).toBe("Timer off");
  expect(map({ copy: now - 24 * 3600 })[0].status).toBe("Ageing");
  expect(map({ copy: now - 26 * 3600 })[0].status).toBe("Stale");
  expect(map({ last_failed: true })[0].status).toBe("Failed");
  expect(capeState(summary, false).weekly).toBe(true);
  expect(capeState({ ...sample, cape: { ...receipt, restore_failed: true } }, false).weekly).toBe(false);
});

test("Cape Town reuses the interactive map without former provider routes or controls", () => {
  const host = document.body.appendChild(document.createElement("main"));
  const root = createRoot(host);
  const inspect = jest.fn();
  const nav = { logs: jest.fn(), points: jest.fn(), inspect: jest.fn(), category: jest.fn(), alert: jest.fn() };
  const routes = capeRoutes(summary, false);
  try {
    act(() => root.render(<CapeOverview s={summary} paused={false} routes={routes} nav={nav} inspect={inspect} />));
    expect(host.querySelectorAll(".bm-wire")).toHaveLength(8);
    expect(host.querySelectorAll(".bm-motion")).toHaveLength(6);
    expect(host.textContent).toContain("RDS · Cape Town");
    expect(host.textContent).toContain("Cloudflare R2 · primary");
    expect(host.textContent).toContain("Neon · Frankfurt");
    expect(host.textContent).toContain("Railway · Amsterdam");
    expect(host.textContent).not.toMatch(/Neon · PostgreSQL|Railway · Redis|Test restore|Request backup/);
    act(() => host.querySelector<HTMLButtonElement>(".bm-tile")!.click());
    expect(inspect).toHaveBeenCalledWith("database");
    act(() => host.querySelector<HTMLButtonElement>(".bm-chip.bm-bad")!.click());
    expect(host.querySelectorAll(".bm-wire")).toHaveLength(2);
    act(() => root.render(<CapeDetails id="database" s={summary} paused={false} routes={routes} nav={nav} />));
    expect(host.textContent).toContain("Independent copy");
    act(() => root.render(<CapePoints s={summary} paused={false} nav={nav} />));
    expect(host.textContent).toContain("Restoration of this exact copy remains unconfirmed");
    const a = { source: "web", id: null, problem: "AWS frontend restore unconfirmed",
      action: "Check the released files", severity: "gap" };
    act(() => root.render(<Investigate s={summary} a={a} apply={async () => {}} overview={nav.points}
      retry={nav.points} logs={nav.points} check={async () => {}} />));
    expect(host.textContent).toContain("Check the released files");
    expect(host.textContent).toContain("active Cape Town release");
    expect(host.textContent).not.toMatch(/GitHub recovery workflow|Recheck|Request snapshot/);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
