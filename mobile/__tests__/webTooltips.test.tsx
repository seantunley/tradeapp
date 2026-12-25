/**
 * @jest-environment jsdom
 */
/** Web tooltips: a mouse hover shows one; a tap on a phone never does, so none floats over the next screen. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { Platform } from "react-native";
import { act, render } from "@testing-library/react-native";

jest.mock("@/src/theme/ThemeContext", () => ({ useThemeColors: () => ({ text: "#000", bg: "#fff" }) }));

// eslint-disable-next-line import/first
import { WebTooltips } from "@/src/components/feedback/WebTooltips";

function button(label: string) {
  const el = document.createElement("button");
  el.setAttribute("aria-label", label);
  document.body.appendChild(el);
  return el;
}
const pointer = (el: Element, type: string, pointerType: string) => {
  const e = new Event(type, { bubbles: true });
  Object.assign(e, { pointerType });
  el.dispatchEvent(e);
};
const later = () => act(async () => { jest.advanceTimersByTime(400); });

const realOS = Platform.OS;
beforeEach(() => { jest.useFakeTimers(); document.body.innerHTML = ""; (Platform as any).OS = "web"; });
afterEach(() => { jest.useRealTimers(); (Platform as any).OS = realOS; });

describe("WebTooltips", () => {
  it("shows an icon button's label on a mouse hover", async () => {
    const s = await render(<WebTooltips />);
    pointer(button("Close"), "pointerover", "mouse");
    await later();
    expect(s.queryByText("Close")).toBeTruthy();
  });

  it("never shows one for a touch, even when the tap focuses the button", async () => {
    const s = await render(<WebTooltips />);
    const el = button("Close");
    pointer(el, "pointerover", "touch");
    pointer(el, "pointerdown", "touch");
    el.focus(); // a tap focuses it, without a keyboard focus ring
    await later();
    expect(s.queryByText("Close")).toBeNull();
  });

  it("drops a pending tip whose button left the page (the screen changed)", async () => {
    const s = await render(<WebTooltips />);
    const el = button("Close");
    pointer(el, "pointerover", "mouse");
    el.remove();
    await later();
    expect(s.queryByText("Close")).toBeNull();
  });

  it("keyboard focus still shows the label (Tab to an icon button)", async () => {
    const s = await render(<WebTooltips />);
    const el = button("Close");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    el.focus();
    await later();
    expect(s.queryByText("Close")).toBeTruthy();
  });

  it("Tab moves a sideways strip until all of the focused chip shows; a tap leaves it (#1003)", async () => {
    await render(<WebTooltips />);
    const strip = document.createElement("div");
    strip.style.overflowX = "auto";
    document.body.appendChild(strip);
    const at = (left: number, right: number) => () => ({ left, right }) as DOMRect;
    Object.defineProperties(strip, { scrollWidth: { value: 900 }, clientWidth: { value: 356 } });
    strip.getBoundingClientRect = at(16, 372);
    const chip = (left: number, right: number) => {
      const el = strip.appendChild(button("No deal"));
      el.getBoundingClientRect = at(left, right);
      return el;
    };
    const [off, whole, before] = [chip(371, 519), chip(100, 200), chip(-84, 28)];
    pointer(off, "pointerdown", "touch");
    off.focus();
    expect(strip.scrollLeft).toBe(0);
    off.blur();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    off.focus();
    expect(strip.scrollLeft).toBe(147); // its right edge meets the strip's
    whole.focus();
    expect(strip.scrollLeft).toBe(147);
    before.focus();
    expect(strip.scrollLeft).toBe(47); // Shift+Tab: its left edge meets the strip's
  });

  it("beside the collapsed menu a tip shows to the right of its icon, not cut off by the window's edge (#1551)", async () => {
    const s = await render(<WebTooltips />);
    const rail = document.body.appendChild(document.createElement("div"));
    rail.setAttribute("data-tooltip-side", "right");
    const el = rail.appendChild(button("Valuation History"));
    el.getBoundingClientRect = () => ({ left: 6, right: 49, width: 43, top: 300, bottom: 335, height: 35 }) as DOMRect;
    pointer(el, "pointerover", "mouse");
    await later();
    expect(s.getByText("Valuation History").parent).toHaveStyle({ left: 57, top: 317.5, transform: "translateY(-50%)" });
  });

  it("a click hides a tip that is showing", async () => {
    const s = await render(<WebTooltips />);
    const el = button("Close");
    pointer(el, "pointerover", "mouse");
    await later();
    expect(s.queryByText("Close")).toBeTruthy();
    await act(async () => { el.click(); });
    expect(s.queryByText("Close")).toBeNull();
  });
});
