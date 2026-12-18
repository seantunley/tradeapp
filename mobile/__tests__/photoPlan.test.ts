import { expect, it } from "@jest/globals";
import { photoPlan } from "../src/redesign/photoPlan";

const uris = ["front", "side", "back", "inside", "front-quarter", "rear-quarter"];
const fast = { effectiveType: "4g", downlink: 10 };

it("starts with one visible image and limits a passive phone warmup or desktop hover to one", () => {
  expect(photoPlan(uris, 0, 0, false, true, fast)).toEqual({});
  expect(photoPlan(uris, 0, 0, false, true, fast, true)).toEqual({ next: "side" });
  expect(photoPlan(uris, 0, -1, false, true, fast)).toEqual({ next: "rear-quarter" });
});

it("warms at most two slots in the chosen direction, including wraparound", () => {
  expect(photoPlan(uris, 4, 1, true, true, fast)).toEqual({ next: "rear-quarter", later: "front" });
  expect(photoPlan(uris, 1, -1, true, true, fast)).toEqual({ next: "front", later: "rear-quarter" });
  expect(photoPlan(["a", "b"], 1, 1, true, true, fast)).toEqual({ next: "a" });
  expect(photoPlan(["a", "b", "a"], 0, 1, true, true, fast)).toEqual({ next: "b" });
  expect(photoPlan(["a", null, "b"], 0, 1, true, true, fast)).toEqual({});
});

it("respects reduced data and weak networks on every step", () => {
  expect(photoPlan(uris, 0, 1, true, true, { ...fast, saveData: true })).toEqual({});
  expect(photoPlan(uris, 0, 1, true, true, { effectiveType: "slow-2g" })).toEqual({});
  expect(photoPlan(uris, 0, 1, true, true, { effectiveType: "2g" })).toEqual({});
  expect(photoPlan(uris, 0, 1, true, true, { effectiveType: "3g" })).toEqual({ next: "side" });
  expect(photoPlan(uris, 0, 1, true, true, { ...fast, downlink: 1 })).toEqual({ next: "side" });
  expect(photoPlan(uris, 0, 1, true, false)).toEqual({ next: "side" });
  expect(photoPlan(uris, 0, 1, true, true)).toEqual({ next: "side" });
});

it("moves the fourth transfer onto the first step with the same total bytes for a complete gallery", () => {
  // 540 ms transfers, 300 ms taps, 128 KiB per image. Compare the previous one-ahead rule.
  const run = (double: boolean) => {
    const ready = new Map<string, number>([["front", 0], ["side", 540]]);
    let wait = 0;
    for (let at = 1; at < uris.length; at++) {
      const tap = 600 + (at - 1) * 300;
      const done = ready.get(uris[at]) ?? tap + 540;
      if (at === 3) wait = Math.max(0, done - tap);
      const { next, later } = photoPlan(uris, at, 1, true, true, double ? fast : undefined);
      if (next && !ready.has(next)) ready.set(next, tap + 540);
      if (later && !ready.has(later)) ready.set(later, Math.max(done, tap) + 540);
    }
    return { wait, bytes: ready.size * 131072 };
  };
  expect(run(false)).toEqual({ wait: 240, bytes: 786432 });
  expect(run(true)).toEqual({ wait: 0, bytes: 786432 });
});

it("keeps two ahead only after a step on a phone without connection hints", () => {
  expect(photoPlan(uris, 0, 0, false, true, undefined, true, true)).toEqual({ next: "side" });
  expect(photoPlan(uris, 1, 1, true, true, undefined, false, true)).toEqual({ next: "back", later: "inside" });
  expect(photoPlan(uris, 1, 1, true, true, { downlink: 1 }, false, true)).toEqual({ next: "back" });
  expect(photoPlan(uris, 1, 1, true, true, { saveData: true }, false, true)).toEqual({});
});
