/** #332 (review of #339): the shared change watcher. A list reloads once on the first reading, then only when this
 * account's opaque version changes (or the server restarts); never on `null`, never while the app is in the
 * background, never on an answer meant for another sign-in; it stops when no screen watches. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, render } from "@testing-library/react-native";
import { AppState, Platform } from "react-native";

import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { changed, resetChangeWatch, useChangeWatch, WATCH_MS } from "@/src/redesign/useChangeWatch";

let answers: (() => Promise<unknown>)[] = [];
const mockApiFetch = jest.fn((_path: string) => (answers.shift() ?? (() => Promise.resolve({ version: null })))());
const mockStream = jest.fn<() => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path), openChangeStream: () => mockStream() }));
jest.mock("expo-router", () => {
  const R = require("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]) };
});

const reply = (version: unknown) => () => Promise.resolve({ version });

function Watcher({ onChange }: { onChange: () => void }) {
  useChangeWatch(onChange);
  return null;
}

async function poll() { // exactly one check: the jitter is pinned to 1.0 below
  await act(async () => { await jest.advanceTimersByTimeAsync(WATCH_MS); });
}

describe("reading the version", () => {
  const fresh = () => ({ digests: new Map<string, string>(), signal: false });

  it("reloads on a server's first reading and on a new digest; never on the same or garbage", () => {
    const seen = fresh();
    expect(changed(seen, "ab12.cd34")).toBe(true); // first reading: once, so nothing between load and baseline is lost
    expect(changed(seen, "ab12.cd34")).toBe(false);
    expect(changed(seen, "ab12.ef56")).toBe(true);
    expect(changed(seen, "ff00.ef56")).toBe(true); // restarted, or another server: its first reading
    for (const v of [undefined, 3, "", "x.y", "ab12"]) expect(changed(seen, v)).toBe(false);
  });

  it("two servers alternating don't reload every check: a baseline per epoch", () => {
    const seen = fresh();
    expect(changed(seen, "e1.aa")).toBe(true);
    expect(changed(seen, "e2.bb")).toBe(true);
    for (let i = 0; i < 3; i++) {
      expect(changed(seen, "e1.aa")).toBe(false);
      expect(changed(seen, "e2.bb")).toBe(false);
    }
    expect(changed(seen, "e2.cc")).toBe(true); // a real change on one of them
  });

  it("null right after a version reloads once (the server dropped this session's copy); more nulls don't", () => {
    const seen = fresh();
    expect(changed(seen, null)).toBe(false); // no signal yet
    changed(seen, "e1.aa");
    expect(changed(seen, null)).toBe(true);
    expect(changed(seen, null)).toBe(false);
    expect(changed(seen, "e1.aa")).toBe(true); // a fresh baseline after the reload
  });
});

describe("the shared watcher", () => {
  let jitter: ReturnType<typeof jest.spyOn> | undefined;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllTimers();
    jitter = jest.spyOn(Math, "random").mockReturnValue(0.5); // jitter factor 0.8 + 0.5 * 0.4 = 1.0
    resetChangeWatch();
    answers = [];
    mockApiFetch.mockClear();
    (AppState as any).currentState = "active";
  });
  afterEach(() => {
    resetChangeWatch();
    jitter?.mockRestore();
    jest.useRealTimers();
  });

  it("lets versioned lists restore a missing first signal once per session without retrying every poll", async () => {
    const restore = jest.fn();
    const ordinary = jest.fn();
    function Versioned() {
      useChangeWatch(restore, true, undefined, true);
      return null;
    }
    answers = [reply(null), reply(null), reply(null), reply("e1.aa")];
    await render(<><Versioned /><Watcher onChange={ordinary} /></>);
    await poll();
    await poll();
    expect(restore.mock.calls).toEqual([[null]]);
    expect(ordinary).not.toHaveBeenCalled();
    bumpAuthGeneration();
    await poll();
    await poll();
    expect(restore.mock.calls).toEqual([[null], [null], ["e1.aa"]]);
    expect(ordinary.mock.calls).toEqual([["e1.aa"]]);
  });

  it("reloads on the baseline, a change, and once when the signal is lost; not on the same version", async () => {
    const onChange = jest.fn();
    answers = [reply("e1.aa"), reply("e1.aa"), reply("e1.bb"), reply(null), reply(null), reply("e1.bb")];
    await render(<Watcher onChange={onChange} />);
    const counts: number[] = [];
    for (let i = 0; i < 6; i++) {
      await poll();
      counts.push(onChange.mock.calls.length);
    }
    // baseline, same, changed, signal lost (one reload re-establishes it), still none, fresh baseline
    expect(counts).toEqual([1, 1, 2, 3, 3, 4]);
    expect(onChange.mock.calls).toEqual([["e1.aa"], ["e1.bb"], [null], ["e1.bb"]]);
  });

  it("an answer from an earlier visit is dropped when the screen is left and opened again meanwhile", async () => {
    const onChange = jest.fn();
    let release: (v: unknown) => void = () => undefined;
    answers = [() => new Promise((r) => { release = r; }), reply("e1.aa")];
    const first = await render(<Watcher onChange={onChange} />);
    await poll(); // a check is in flight
    await first.unmount(); // render and unmount are async in this testing library: always awaited
    const again = await render(<Watcher onChange={onChange} />); // opened again before the answer arrives
    await act(async () => { release({ version: "e9.zz" }); });
    expect(onChange).not.toHaveBeenCalled(); // the earlier visit's answer is dropped
    await poll();
    expect(onChange).toHaveBeenCalledTimes(1); // this visit's own baseline
    expect(mockApiFetch).toHaveBeenCalledTimes(2); // never two checks at once
    await again.unmount();
  });

  it("one request for every watching screen, and none while the app is in the background", async () => {
    const a = jest.fn(), b = jest.fn();
    answers = [reply("e1.aa"), reply("e1.aa")];
    await render(<><Watcher onChange={a} /><Watcher onChange={b} /></>);
    await poll();
    await poll();
    const asked = mockApiFetch.mock.calls.length;
    expect(asked).toBe(2); // one request per check (two checks), not one per watching screen
    expect(a).toHaveBeenCalledTimes(1); // both screens reload on the one baseline
    expect(b).toHaveBeenCalledTimes(1);
    (AppState as any).currentState = "background";
    await poll();
    await poll();
    expect(mockApiFetch).toHaveBeenCalledTimes(asked); // nothing while in the background
  });

  it("shares one visible web stream, handles split frames and reconciles via polling on disconnect", async () => {
    const original = Platform.OS;
    const env = globalThis as any;
    const globals = { document: env.document, ReadableStream: env.ReadableStream, TextDecoder: env.TextDecoder };
    let visibility = () => {};
    const doc = { visibilityState: "visible", removeEventListener: jest.fn(),
      addEventListener: (_: string, cb: () => void) => { visibility = cb; } };
    Object.assign(env, { document: doc, ReadableStream: class {}, TextDecoder: class { decode(v: string) { return v; } } });
    let finish = (_: unknown) => {};
    const response = () => ({ ok: true, headers: { get: () => "text/event-stream" },
      body: { getReader: () => ({ read: () => new Promise(resolve => { finish = resolve; }) }) } });
    const advance = async () => act(async () => { await jest.advanceTimersByTimeAsync(2); });
    try {
      Platform.OS = "web";
      mockStream.mockResolvedValue(response());
      const a = jest.fn(), b = jest.fn();
      const view = await render(<><Watcher onChange={a} /><Watcher onChange={b} /></>);
      await advance();
      await act(async () => { finish({ value: 'data: {"version":"a.' }); });
      await act(async () => { finish({ value: 'aa"}\n\ndata: {"version":"a.bb"}\n\n' }); });
      await poll();
      expect(a.mock.calls).toEqual([["a.aa"], ["a.bb"]]);
      expect(b.mock.calls).toEqual(a.mock.calls);
      expect(mockStream).toHaveBeenCalledTimes(1);
      expect(mockApiFetch).not.toHaveBeenCalled();
      doc.visibilityState = "hidden";
      visibility();
      await act(async () => { finish({ value: 'data: {"version":"a.cc"}\n\n' }); });
      await poll();
      expect(a).toHaveBeenCalledTimes(2);
      doc.visibilityState = "visible";
      visibility();
      await advance();
      expect(mockStream).toHaveBeenCalledTimes(2);
      answers = [reply("a.dd")];
      await act(async () => { finish({ done: true }); });
      await advance();
      expect(a).toHaveBeenLastCalledWith("a.dd");
      expect(mockApiFetch).toHaveBeenCalledTimes(1);
      await view.unmount();
      expect(doc.removeEventListener).toHaveBeenCalled();
    } finally {
      resetChangeWatch();
      Platform.OS = original;
      Object.assign(env, globals);
    }
  });

  it("drops an answer that arrives after another sign-in, and stops when no screen watches", async () => {
    const onChange = jest.fn();
    let release: (v: unknown) => void = () => undefined;
    answers = [() => new Promise((r) => { release = r; })];
    const view = await render(<Watcher onChange={onChange} />);
    await poll();
    bumpAuthGeneration(); // signed out and in as someone else while the request was out
    await act(async () => { release({ version: "e1.aa" }); });
    expect(onChange).not.toHaveBeenCalled();
    await view.unmount();
    mockApiFetch.mockClear();
    await poll();
    await poll();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});
