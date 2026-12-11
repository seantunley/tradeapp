/** #631: Submit's Extras fitted chips and Body panels map choose what the server stores, and the car pages read it. */
import { describe, expect, it, jest } from "@jest/globals";
import React, { useEffect, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
// eslint-disable-next-line import/first
import { extrasText, type MarkedPanel, PANELS, panelsText } from "@/src/features/submit/options";
// eslint-disable-next-line import/first
import { PanelMap, PANEL_GEOMETRY } from "@/src/redesign/submit/PanelMap";
// eslint-disable-next-line import/first
import { Extras } from "@/src/redesign/submit/StepVehicle";
// eslint-disable-next-line import/first
import { ReconTab } from "@/src/redesign/vehicle/Tabs";

let last: any = null;
/** The form's three fields as useSubmitFields holds them. */
function Harness({ children }: { children: (vm: any) => React.ReactNode }) {
  const [extrasFitted, setExtrasFitted] = useState<string[]>([]);
  const [extrasOther, setExtrasOther] = useState("");
  const [markedPanels, setMarkedPanels] = useState<MarkedPanel[]>([]);
  const vm = { extrasFitted, setExtrasFitted, extrasOther, setExtrasOther, markedPanels, setMarkedPanels };
  useEffect(() => { last = vm; }); // the test reads the latest, after each render commits
  return <>{children(vm)}</>;
}

describe("Extras fitted", () => {
  it("toggles each extra and takes other extras typed", async () => {
    await render(<Harness>{(vm) => <Extras vm={vm} />}</Harness>);
    expect(screen.getByText("Pick all that apply. Covering dealers ask about these.")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("extra-Tow bar"));
    await fireEvent.press(screen.getByTestId("extra-Canopy"));
    await fireEvent.press(screen.getByTestId("extra-Tow bar"));
    await fireEvent.changeText(screen.getByTestId("extras-other"), "Spotlights");
    expect(last.extrasFitted).toEqual(["Canopy"]);
    expect(last.extrasOther).toBe("Spotlights");
  });
});

describe("Body panels", () => {
  it("keeps all fifteen curved panel outlines within their own non-overlapping touch bounds", () => {
    expect(Object.keys(PANEL_GEOMETRY).sort()).toEqual(PANELS.map(([id]) => id).sort());
    const shapes = Object.entries(PANEL_GEOMETRY);
    for (const [id, { d, hit: [x, y, w, h], label }] of shapes) {
      // M/L/Q/Z use absolute point pairs. Quadratic Béziers stay in the convex hull
      // of their endpoints and control points. An inset also leaves room for the seam.
      expect(d).toMatch(/^[MLQZ0-9 .-]+$/);
      const points = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      expect(points.length % 2).toBe(0);
      expect(points.length).toBeGreaterThan(0);
      for (let i = 0; i < points.length; i += 2) {
        expect(points[i]).toBeGreaterThanOrEqual(x + 1);
        expect(points[i]).toBeLessThanOrEqual(x + w - 1);
        expect(points[i + 1]).toBeGreaterThanOrEqual(y + 1);
        expect(points[i + 1]).toBeLessThanOrEqual(y + h - 1);
      }
      expect(label[0]).toBeGreaterThan(x);
      expect(label[0]).toBeLessThan(x + w);
      expect(label[1]).toBeGreaterThan(y);
      expect(label[1]).toBeLessThan(y + h);
      for (const [other, { hit: [ox, oy, ow, oh] }] of shapes) {
        if (id === other) continue;
        const overlap = Math.min(x + w, ox + ow) > Math.max(x, ox)
          && Math.min(y + h, oy + oh) > Math.max(y, oy);
        expect(overlap).toBe(false);
      }
    }
  });

  it("marks a panel's damage and reading, in the server's panel order, and No damage unmarks it", async () => {
    await render(<Harness>{(vm) => <PanelMap vm={vm} desk />}</Harness>);
    expect(screen.getByText("No panels marked yet")).toBeTruthy();
    expect(screen.getByText("Click a panel to mark damage or a paint-meter reading")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("panel-left_front_door"));
    await fireEvent.changeText(screen.getByTestId("panel-microns"), "180");
    await fireEvent.press(screen.getByTestId("panel-bonnet"));
    await fireEvent.press(screen.getByTestId("pstate-Dents"));
    expect(last.markedPanels).toEqual([{ panel: "bonnet", state: "Dents", microns: null },
      { panel: "left_front_door", state: null, microns: 180 }]);
    expect(screen.getByLabelText("Bonnet: dents")).toBeTruthy();
    expect(screen.getByText("180 microns")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("pstate-No damage"));
    expect(last.markedPanels).toEqual([{ panel: "left_front_door", state: null, microns: 180 }]);
  });

  it("works the same on a phone (owner, 8 Dec), saying tap", async () => {
    await render(<Harness>{(vm) => <PanelMap vm={vm} desk={false} />}</Harness>);
    expect(screen.getByText("Tap a panel to mark damage or a paint-meter reading")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("panel-roof"));
    await fireEvent.press(screen.getByTestId("pstate-Scratches"));
    expect(last.markedPanels).toEqual([{ panel: "roof", state: "Scratches", microns: null }]);
  });
});

describe("car pages", () => {
  it("say the extras and the marked panels, None when submitted with none, a dash for older cars", async () => {
    const sub = { extras_fitted: ["Canopy", "Tow bar"], extras_other: "Spotlights",
      marked_panels: [{ panel: "bonnet", state: "Scratches", microns: null }, { panel: "roof", state: null, microns: 210 }] };
    expect(extrasText(sub)).toBe("Canopy, Tow bar, Spotlights");
    expect(panelsText(sub)).toBe("Bonnet (scratches), Roof (210 microns)");
    expect(extrasText({ extras_fitted: [] })).toBe("None");
    expect(panelsText({ marked_panels: [] })).toBe("None marked");
    expect(extrasText({})).toBe("");
    await render(<ReconTab items={[]} condition="Good" service="Partial" extras={extrasText(sub)} />);
    expect(screen.getByText("Canopy, Tow bar, Spotlights")).toBeTruthy();
    expect(screen.getByTestId("recon-panels")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBe(1);
  });

  it("opens the stored panel map and keeps the captured marks read-only", async () => {
    await render(<ReconTab items={[]} condition="Good" service="Partial" extras=""
      panels={[{ panel: "bonnet", state: "Scratches", microns: null }, { panel: "roof", state: null, microns: 210 }]} />);

    await fireEvent.press(screen.getByTestId("view-body-panels"));
    expect(screen.getByTestId("body-panel-details")).toBeTruthy();
    expect(screen.getByText("Bonnet")).toBeTruthy();
    expect(screen.getByText("Scratches")).toBeTruthy();
    expect(screen.getByText("210 microns")).toBeTruthy();
    expect(screen.queryByTestId("panel-bonnet")).toBeNull();
  });
});
