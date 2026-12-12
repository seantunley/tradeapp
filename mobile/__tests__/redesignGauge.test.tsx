import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import React from "react";

import { dialScale, Gauge } from "@/src/redesign/Gauge";

jest.mock("@/src/redesign/useReduceMotion", () => ({ useReduceMotion: () => true }));

const sample = {
  min: 440000, max: 540000, lo: 465000, hi: 515000, val: 490000,
  title: "Your cover", amount: 495000, caption: "+1.0%",
};

describe("dealer cover instrument", () => {
  it("keeps the reference and the needle aligned with a numbered scale", () => {
    const scale = dialScale(440000, 540000, 400, 490000);
    expect(scale.labels[0]).toBe("440k");
    expect(scale.labels[5]).toBe("490k");
    expect(scale.labels[10]).toBe("540k");
    expect(scale.fraction(490000)).toBe(0.5);
    expect(scale.fraction(495000)).toBeCloseTo(0.55);
  });

  it("fits extreme covers and uneven references on a narrow dial without negative labels", () => {
    for (const [min, max, trade] of [[120, 1280500, 280000], [1, 490500, 490000], [226000, 349650, 284318]]) {
      const scale = dialScale(min, max, 164, trade);
      const marks = scale.labels.map(label => parseInt(label, 10) * 1000);
      expect(marks).toHaveLength(5);
      expect(marks[0]).toBeGreaterThanOrEqual(0);
      expect(marks[0]).toBeLessThanOrEqual(min);
      expect(marks[4]).toBeGreaterThanOrEqual(max);
      expect(scale.fraction(trade)).toBeCloseTo((trade - marks[0]) / (marks[4] - marks[0]));
    }
  });

  it("announces the amount and estimate, and never presents a placeholder as a cover", async () => {
    const view = await render(<Gauge {...sample} coverComparison={{ estimated: true }} />);
    const label = () => screen.getByTestId("cover-comparison-gauge").props.accessibilityLabel;
    expect(label()).toContain("R 495 000, +1.0% vs estimated trade value");
    await view.rerender(<Gauge {...sample} coverComparison={{ estimated: false, hasAmount: false }} />);
    expect(label()).toContain("No amount vs trade value");
    expect(label()).not.toContain("495");
    await view.rerender(<Gauge {...sample} coverComparison={{ estimated: false, hasReference: false }} />);
    expect(label()).toBe("Trade value unavailable");
  });
});
