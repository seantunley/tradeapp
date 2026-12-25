/** The list of page code (#1444): a page missing from it opens about 300 ms late, and nothing else would show why. */
import fs from "fs";
import path from "path";
import { describe, expect, it, jest } from "@jest/globals";
import { Platform } from "react-native";
import { loadPage, pageFor, warmDealerPages } from "@/src/navigation/pageCode";
import { MENU, MORE_LIST, TABS } from "@/src/redesign/nav";

const APP = path.join(__dirname, "..", "app");
// The design samples are for developers only.
const UNLISTED = ["/design"];

const pages = (dir: string): string[] => fs.readdirSync(path.join(APP, dir), { withFileTypes: true }).flatMap(f =>
  f.isDirectory() ? pages(`${dir}/${f.name}`) : f.name.startsWith("_") ? [] : [`${dir}/${f.name}`]);
const address = (file: string) => file.replace(/^\(app\)/, "").replace(/\.tsx$/, "").replace(/\/index$/, "") || "/";

describe("page code", () => {
  it("lists every signed-in page", () => {
    const missing = pages("(app)").map(address).filter(p => !UNLISTED.includes(p) && pageFor(p) !== p);
    expect(missing).toEqual([]);
  });

  it("lists every page the menus lead to", () => {
    expect([...MENU, ...TABS, ...MORE_LIST].map(i => i.to).filter(to => !pageFor(to))).toEqual([]);
  });

  it("matches a car's own address and nothing it doesn't know", () => {
    expect(pageFor("/vehicle/car-1")).toBe("/vehicle/[id]");
    expect(pageFor("/cover/car-1")).toBe("/cover/[id]");
    expect(pageFor("/covers/car-1")).toBe("/covers/[id]");
    expect(pageFor("/vehicle/complete/car-1")).toBe("/vehicle/complete/[id]");
    for (const other of ["/vehicle/car-1/x", "/nowhere", "/constructor", "/share"]) expect(pageFor(other)).toBeUndefined();
    expect(loadPage("/nowhere")).toBeUndefined();
  });

  it("does nothing on a phone app, or when the reader is saving data", () => {
    jest.useFakeTimers();
    const os = jest.replaceProperty(Platform, "OS", "ios");
    try {
      warmDealerPages();
      expect(jest.getTimerCount()).toBe(0);
      os.replaceValue("web");
      const nav = window.navigator as { connection?: unknown };
      nav.connection = { saveData: true };
      warmDealerPages();
      expect(jest.getTimerCount()).toBe(0);
      delete nav.connection;
      const stop = warmDealerPages();
      expect(jest.getTimerCount()).toBe(1);
      stop();
      expect(jest.getTimerCount()).toBe(0);
    } finally { os.restore(); jest.useRealTimers(); }
  });
});
