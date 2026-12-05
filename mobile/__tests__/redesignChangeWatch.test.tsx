/** #332 (review of #339): the shared change watcher. A list reloads once on the first reading, then only when this
 * account's opaque version changes (or the server restarts); never on `null`, never while the app is in the
 * background, never on an answer meant for another sign-in; it stops when no screen watches. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, render } from "@testing-library/react-native";
import { AppState } from "react-native";

import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { changed, resetChangeWatch, useChangeWatch, WATCH_MS } from "@/src/redesign/useChangeWatch";

let answers: (() => Promise<unknown>)[] = [];
const mockApiFetch = jest.fn((_path: string) => (answers.shift() ?? (() => Promise.resolve({ version: null })))());
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("expo-router", () => {
  const R = require("react");
  return { useFocusEffect: (fn: () => void | (() => void)) => R.useEffect(fn, [fn]) };
});

const reply = (version: unknown) => () => Promise.resolve({ version });

function Watcher({ onChange }: { onChange: () => void }) {
  useChangeWatch(onChange);
  return null;
}

async function poll() {
  await act(async () => { await jest.advanceTimersByTimeAsync(WATCH_MS * 1.3); });
}

describe("reading the version", () => {
  it("reloads on the first reading, a new digest or a new epoch; never on the same, null or garbage", () => {
    const seen = { epoch: null, digest: null };
    expect(changed(seen, "ab12.cd34")).toBe(true); // first reading: once, so nothing between load and baseline is lost
    expect(changed(seen, "ab12.cd34")).toBe(false);
    expect(changed(seen, "ab12.ef56")).toBe(true);
    expect(changed(seen, "ff00.ef56")).toBe(true); // restarted server
    for (const v of [null, undefined, 3, "", "x.y", "ab12"]) expect(changed(seen, v)).toBe(false);
  });
});

describe("the shared watcher", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    resetChangeWatch();
    answers = [];
    mockApiFetch.mockClear();
    (AppState as any).currentState = "active";
  });
  afterEach(() => {
    resetChangeWatch();
    jest.useRealTimers();
  });

  it("reloads on the baseline and on a change, not on the same version or null", async () => {
    const onChange = jest.fn();
    answers = [reply("e1.aa"), reply("e1.aa"), reply("e1.bb"), reply(null), reply("e1.bb")];
    await render(<Watcher onChange={onChange} />);
    await poll();
    expect(onChange).toHaveBeenCalledTimes(1); // baseline
    await poll();
    expect(onChange).toHaveBeenCalledTimes(1);
    await poll();
    expect(onChange).toHaveBeenCalledTimes(2); // a car or cover changed for this account
    await poll();
    await poll();
    expect(onChange).toHaveBeenCalledTimes(2); // null (no signal) and the same version again
  });

  it("one request for every watching screen, and none while the app is in the background", async () => {
    const a = jest.fn(), b = jest.fn();
    answers = [reply("e1.aa")];
    await render(<><Watcher onChange={a} /><Watcher onChange={b} /></>);
    await poll();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    (AppState as any).currentState = "background";
    await poll();
    await poll();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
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
    view.unmount();
    mockApiFetch.mockClear();
    await poll();
    await poll();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});
