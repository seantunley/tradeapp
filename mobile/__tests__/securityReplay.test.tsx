/** @jest-environment jsdom */
import React, { act } from "react";
import { expect, jest, test } from "@jest/globals";
import { Replay } from "@/src/features/operations/securityWall/Replay";
import { priority, type Dataset, type Reading } from "@/src/features/operations/securityWall/model";

jest.mock("@/src/features/operations/wall/Icon", () => ({ Icon: () => null }));
type Root = { render: (node: React.ReactNode) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRoot } = require("react-dom/client") as { createRoot: (el: Element) => Root };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.fetch = async () => { throw new Error("Unexpected replay request"); };

test("priority uses the latest open event in the highest tier, even at tied timestamps", () => {
  const finding: Reading = { at: 1, feed: "findings", kind: "signin_spray" };
  const first = { ...finding, severity: "high", case: "A" };
  const second = { ...finding, severity: "high", case: "B" };
  const critical = { ...finding, severity: "critical", case: "C" };
  const after: Reading = { at: 2, feed: "audit", kind: "after" };
  const rows = [critical, first, second, after, { ...finding, at: 3 }];
  expect(priority(rows)).toBe(critical);
  rows.unshift({ ...critical, kind: "ack" });
  expect(priority(rows)).toBe(second);
  rows.push({ ...second, kind: "closed" });
  expect(priority(rows)).toBe(first);
  rows.push({ ...first, kind: "ack" });
  expect(priority(rows)).toBe(after);
});

test("replay advances a full log without remounting shared events and updates zoom and selection", () => {
  const data: Dataset = {
    start: 0, end: 86400, replay: true, edge: { status: "unavailable" },
    sources: { audit: "available", threats: "available", findings: "available" },
    records: Array.from({ length: 100 }, (_, i): Reading => ({
      at: i * 100, feed: "audit", kind: "failure", severity: i === 79 ? "high" : undefined,
    })),
  };
  data.records.push({ at: 30000, feed: "threats", kind: "rate" });
  const host = document.createElement("main");
  document.body.appendChild(host);
  const root = createRoot(host);
  const click = (label: string) => act(() => {
    Array.from(host.querySelectorAll("button")).find(b => b.title === label || b.textContent === label)!.click();
  });
  const log = () => host.querySelectorAll<HTMLButtonElement>(".r-event");
  const bins = () => host.querySelectorAll(".r-lane.red rect").length;
  try {
    act(() => root.render(<Replay data={data} logo="test" onExit={() => {}} />));
    const selected = log()[0];
    const scroll = host.querySelector<HTMLElement>(".r-scroll")!;
    scroll.scrollTop = 150;
    click("Next event");
    expect(scroll.scrollTop).toBe(0);
    expect(log()).toHaveLength(80);
    expect(log()[1]).toBe(selected);
    expect(selected.hasAttribute("aria-current")).toBe(false);
    expect(log()[0].getAttribute("aria-current")).toBe("step");
    const initial = bins();
    click("1 hour");
    expect(bins()).toBeGreaterThan(initial);
    act(() => selected.click());
    expect(log()[0]).toBe(selected);
    expect(selected.getAttribute("aria-current")).toBe("step");
    click("App");
    expect(log()).toHaveLength(1);
    expect(bins()).toBe(0);
    expect(host.querySelector("input")?.value).toBe("30000");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
