/** #704 (owner): the estimate's explanation sits in a tooltip by its amber tag: hidden until the ⓘ is pressed, hovered
 *  or focused, and always read out as the button's hint. #711 review: placed from where the ⓘ is on screen, so it
 *  stays inside the window at phone and desktop widths, and opens above unless there is no room. */
import { describe, expect, it } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { ESTIMATE_LINE, ESTIMATE_TAG } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag, NO_LABEL_BUBBLE, placeTip } from "@/src/redesign/InfoTip";

describe("the estimate tag", () => {
  it("shows the tag, and the explanation only when asked", async () => {
    await render(<EstimateTag />);
    expect(screen.getByText(ESTIMATE_TAG)).toBeTruthy();
    expect(screen.queryByText(ESTIMATE_LINE)).toBeNull();
    expect(screen.getByTestId("estimate-info").props.accessibilityHint).toBe(ESTIMATE_LINE);
    await fireEvent.press(screen.getByTestId("estimate-info"));
    expect(screen.getByText(ESTIMATE_LINE)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("estimate-info"));
    expect(screen.queryByText(ESTIMATE_LINE)).toBeNull();
  });

  it("switches off the page-wide hover label on the ⓘ: its own tooltip is the explanation (#715)", async () => {
    await render(<EstimateTag />);
    expect(screen.getByTestId("estimate-info").props.dataSet).toEqual({ tooltipOff: "1" });
    expect(NO_LABEL_BUBBLE).toEqual({ dataSet: { tooltipOff: "1" } });
  });

  it("draws the ⓘ quietly (16px, thin ring, no disc, in sand) and brighter to white while its tooltip is open (owner: subtle)", async () => {
    const { toJSON } = await render(<EstimateTag />);
    const svg = JSON.stringify(toJSON());
    expect(svg).toContain('"width":16');                       // 16 px, not the bold 20
    expect(svg).toContain('"strokeWidth":1.7');                // a thin ring...
    expect(svg).toContain('"fill":null,"stroke"');             // ...with no filled disc
    expect(svg).toContain('"strokeOpacity":0.8');              // slightly softened at rest
    const sandPayload = JSON.stringify(toJSON()).match(/"stroke":\{"type":0,"payload":(\d+)\}/)?.[1];
    await fireEvent.press(screen.getByTestId("estimate-info"));
    const open = JSON.stringify(toJSON());
    expect(open).toContain('"strokeOpacity":1');               // full strength while open...
    expect(open.match(/"stroke":\{"type":0,"payload":(\d+)\}/)?.[1]).not.toBe(sandPayload); // ...and white, not sand
  });

  it("keeps a 44px touch target around the small icon", async () => {
    await render(<EstimateTag />);
    const box = screen.getByTestId("estimate-info");
    expect(box.props.style).toMatchObject({ padding: 6 });     // 16 + 12 = 28...
    expect(box.props.hitSlop).toBe(8);                         // ...+ 16 = 44
  });

  it("opens on focus and closes on blur, for the keyboard", async () => {
    await render(<EstimateTag />);
    await fireEvent(screen.getByTestId("estimate-info"), "focus");
    expect(screen.getByText(ESTIMATE_LINE)).toBeTruthy();
    await fireEvent(screen.getByTestId("estimate-info"), "blur");
    expect(screen.queryByText(ESTIMATE_LINE)).toBeNull();
  });
});

describe("where the tooltip goes (placeTip)", () => {
  // the tooltip's left edge and right edge in the window, from the ⓘ's box and the placement
  const edges = (at: { x: number; y: number; w: number; h: number }, win: { width: number; height: number }) => {
    const p = placeTip(at, win);
    return { ...p, leftEdge: at.x + p.left, rightEdge: at.x + p.left + p.width };
  };

  it.each([[320, 700], [390, 844], [960, 800], [1440, 900]])("stays inside the window at %i wide, wherever the ⓘ is", (width, height) => {
    const win = { width, height };
    for (const x of [0, 8, 40, Math.round(width / 2), width - 60, width - 24, width - 16]) {
      for (const y of [4, 60, 200, height / 2, height - 40]) {
        const e = edges({ x, y, w: 20, h: 20 }, win);
        expect(e.leftEdge).toBeGreaterThanOrEqual(12 - 0.001);
        expect(e.rightEdge).toBeLessThanOrEqual(width - 12 + 0.001);
        expect(e.width).toBeLessThanOrEqual(280);
      }
    }
  });

  it("`start` opens from the ⓘ rightwards, still inside the window (#726)", () => {
    const win = { width: 1440, height: 900 };
    expect(placeTip({ x: 318, y: 690, w: 28, h: 28 }, win, 280, 130, true).left).toBe(0);
    const nearRight = placeTip({ x: 1420, y: 690, w: 16, h: 16 }, win, 280, 130, true);
    expect(1420 + nearRight.left + nearRight.width).toBeLessThanOrEqual(1440 - 12);
  });

  it("shrinks to fit a window narrower than the tooltip", () => {
    expect(placeTip({ x: 150, y: 300, w: 20, h: 20 }, { width: 250, height: 600 }).width).toBe(226);
  });

  it("opens above when there is room, below when the ⓘ is near the top, above again if below fits worse", () => {
    const win = { width: 390, height: 800 };
    expect(placeTip({ x: 200, y: 400, w: 20, h: 20 }, win).below).toBe(false);
    expect(placeTip({ x: 200, y: 40, w: 20, h: 20 }, win).below).toBe(true);   // no room above: below
    expect(placeTip({ x: 200, y: 700, w: 20, h: 20 }, win).below).toBe(false);  // room above
    expect(placeTip({ x: 200, y: 90, w: 20, h: 20 }, { width: 390, height: 140 }).below).toBe(false); // neither fits: above
  });

  it("pulls an ⓘ at the right edge of a long tag back inside, and an ⓘ at the left edge forward", () => {
    const right = placeTip({ x: 360, y: 300, w: 20, h: 20 }, { width: 390, height: 800 });
    expect(360 + right.left + right.width).toBeLessThanOrEqual(390 - 12);
    const left = placeTip({ x: 2, y: 300, w: 20, h: 20 }, { width: 390, height: 800 });
    expect(2 + left.left).toBeGreaterThanOrEqual(12);
  });
});
