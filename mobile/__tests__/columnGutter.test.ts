/**
 * #756 (owner, 9 Dec 2026): the Car Feed desktop is the prototype's 1600 px centred column (owner's exception of 7 Dec, #476).
 * Its side gutter is `max(0, (window - 1600) / 2) + 40`: 40 up to 1600, then it grows so the content stays 1600 wide and centred;
 * phones, and anything that is not the web desktop layout, keep the 18 px gutter.
 */
import { describe, expect, it } from "@jest/globals";

import { COLUMN_MAX, gutterFor, isDesk, LAYOUT } from "@/src/redesign/tokens";

describe("the desktop page column (prototype desktop.css --col, --gut)", () => {
  it("is 1600 wide", () => {
    expect(COLUMN_MAX).toBe(1600);
  });

  it.each([
    [960, 40],     // the smallest desktop
    [1280, 40],
    [1440, 40],    // a laptop: unchanged, identical to the prototype
    [1600, 40],    // the column exactly fills the window
    [1601, 40.5],
    [1920, 200],   // (1920 - 1600) / 2 + 40: the content is 1520 wide inside the 1600 column
    [2560, 520],
  ])("on the web at %i wide the gutter is %d", (width, gutter) => {
    expect(gutterFor(width, "web")).toBe(gutter);
  });

  it("keeps the content width at 1600 less 2 x 40 however wide the window gets", () => {
    for (const width of [1600, 1700, 1920, 2560, 3840]) {
      expect(width - 2 * gutterFor(width, "web")).toBeLessThanOrEqual(COLUMN_MAX - 2 * LAYOUT.gutterDesk);
    }
    expect(1920 - 2 * gutterFor(1920, "web")).toBe(1520);
  });

  it("never changes a phone, a narrow window or a native app", () => {
    expect(gutterFor(390, "web")).toBe(LAYOUT.gutter);          // a phone's browser
    expect(gutterFor(959, "web")).toBe(LAYOUT.gutter);          // just under the desktop layout
    expect(gutterFor(390, "ios")).toBe(LAYOUT.gutter);
    expect(gutterFor(1920, "ios")).toBe(LAYOUT.gutter);         // a native tablet is not the web desktop
    expect(gutterFor(1920, "android")).toBe(LAYOUT.gutter);
    expect(isDesk(959, "web")).toBe(false);
    expect(isDesk(960, "web")).toBe(true);
  });
});
