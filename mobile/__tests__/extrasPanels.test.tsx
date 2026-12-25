/** #631: Body panels and historical extras on car pages. Extras input is retired. */
import { describe, expect, it, jest } from "@jest/globals";
import React, { useEffect, useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

// Exercise the final selection state without an animation timer racing the interaction assertions.
jest.mock("@/src/redesign/useReduceMotion", () => ({ useReduceMotion: () => true }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
let mockTouch = false; // a computer, unless a test says phone
jest.mock("@/src/features/submit/hooks/usePhotosAndRecon", () => ({
  isTouchScreen: () => mockTouch,
}));
// eslint-disable-next-line import/first
import { apiFetch } from "@/src/api";
// eslint-disable-next-line import/first
import { extrasText, DETAILING, isDetail, type MarkedPanel, MECHANICAL, WHEELS, PANELS, OTHER_PARTS, panelCosts, panelError, statesFor, panelsText, photosOfMarkedPanels } from "@/src/features/submit/options";
// eslint-disable-next-line import/first
import { InteractivePanelDiagram, PanelDiagram, PanelMap, PartPhotos, PANEL_GEOMETRY, viewFor } from "@/src/redesign/submit/PanelMap";
// eslint-disable-next-line import/first
import { ReconTab } from "@/src/redesign/vehicle/Tabs";

let last: any = null;
/** The form's three fields as useSubmitFields holds them. */
function Harness({ children, initialMarks = [] }: { children: (vm: any) => React.ReactNode; initialMarks?: MarkedPanel[] }) {
  const [markedPanels, setMarkedPanels] = useState<MarkedPanel[]>(initialMarks);
  const [panelPhotos, setPanelPhotos] = useState<Record<string, string>>({});
  const vm = { markedPanels, setMarkedPanels, panelPhotos,
    pickPanelPhoto: (panel: string) => setPanelPhotos(previous => ({ ...previous, [panel]: "data:image/jpeg;base64,photo" })),
    removePanelPhoto: (panel: string) => setPanelPhotos(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== panel))),
  };
  useEffect(() => { last = vm; }); // the test reads the latest, after each render commits
  return <>{children(vm)}</>;
}

describe("Body panels", () => {
  it("keeps every outline inside a distinct touch target on its own view", () => {
    expect([...Object.keys(PANEL_GEOMETRY), ...WHEELS, ...Object.keys(MECHANICAL), ...Object.keys(DETAILING),
      ...Object.keys(OTHER_PARTS)]).toEqual(PANELS.map(([id]) => id));
    for (const [id] of PANELS) expect(statesFor(id)).toContain(isDetail(id) && id !== "detail_other" ? "Required" : "Other");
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
        if (id === other || viewFor(id) !== viewFor(other)) continue;
        const overlap = Math.min(x + w, ox + ow) > Math.max(x, ox)
          && Math.min(y + h, oy + oh) > Math.max(y, oy);
        expect(overlap).toBe(false);
      }
    }
  });

  it("marks a panel's damage and cost, in the server's panel order, and No damage unmarks it", async () => {
    await render(<Harness>{(vm) => <PanelMap vm={vm} desk />}</Harness>);
    expect(screen.getByText("No panels marked yet")).toBeTruthy();
    expect(screen.getByText("Click a panel to record damage or a recon cost")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("panel-left_front_door"));
    await fireEvent.changeText(screen.getByTestId("panel-cost"), "2350");
    await fireEvent.press(screen.getByTestId("panel-bonnet"));
    await fireEvent.press(screen.getByTestId("pstate-Dents"));
    expect(last.markedPanels).toEqual([{ panel: "bonnet", state: "Dents", microns: null },
      { panel: "left_front_door", state: null, microns: null, recon_zar: 2350 }]);
    expect(screen.getByLabelText("Bonnet: dents")).toBeTruthy();
    expect(screen.getByText("R 2 350")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("pstate-No damage"));
    expect(screen.getByTestId("condition-Exterior").props.accessibilityLabel).toBe("Exterior, 1 marked");
    expect(last.markedPanels).toEqual([{ panel: "left_front_door", state: null, microns: null, recon_zar: 2350 }]);
  });

  it("keeps other findings editable in their own sections without moving costs or photos between them", async () => {
    const marks = [
      { panel: "body_other", state: "Other", other: "Badge missing", recon_zar: 1000, microns: null },
      { panel: "mechanical_other", state: "Other", other: "Major service", microns: null },
    ];
    await render(<Harness initialMarks={marks}>{vm => <PanelMap vm={vm} desk={false} />}</Harness>);
    const press = (id: string) => fireEvent.press(screen.getByTestId(id));
    const type = (id: string, text: string) => fireEvent.changeText(screen.getByTestId(id), text);
    expect(viewFor("interior_other_2")).toBe("interior");
    expect(viewFor("wheels_other_12")).toBe("wheels");
    await press("panel-row-mechanical_other");
    expect(screen.getByTestId("condition-Mechanical").props.accessibilityState.selected).toBe(true);
    await type("panel-cost", "2250");
    await press("panel-row-body_other");
    await press("add-panel-photo");
    await press("add-other-part");
    await type("panel-other", "Aerial broken");
    await type("panel-cost", "450");
    expect(panelCosts(last.markedPanels)).toEqual([
      { panel: "body_other", name: "Badge missing", amount: 1000 },
      { panel: "body_other_2", name: "Aerial broken", amount: 450 },
      { panel: "mechanical_other", name: "Major service", amount: 2250 },
    ]);
    await press("panel-row-body_other");
    await press("remove-other-part");
    expect(last.panelPhotos).toEqual({});
    expect(last.markedPanels.map((mark: MarkedPanel) => mark.panel)).toEqual(["body_other_2", "mechanical_other"]);
    await press("panel-row-body_other_2");
    await type("panel-other", "");
    expect(panelError(last.markedPanels)).toContain("description");
  });

  it("prices separate lamps, seat and steering wheel and preserves them between views", async () => {
    await render(<Harness>{vm => <PanelMap vm={vm} desk />}</Harness>);
    const press = (id: string) => fireEvent.press(screen.getByTestId(id));
    // Mark the seat first. Badge numbers follow the report layout, independent of tap order.
    await press("condition-Interior");
    await press("panel-right_front_seat");
    await press("pstate-Torn");
    await fireEvent.changeText(screen.getByTestId("panel-cost"), "1850");
    await press("condition-Exterior");
    await press("panel-left_headlight");
    await press("pstate-Cracked");
    await fireEvent.changeText(screen.getByTestId("panel-cost"), "2450");
    await press("panel-right_taillight");
    await press("pstate-Moisture");
    await press("condition-Interior");
    await press("open-dashboard");
    await press("panel-steering_wheel");
    await press("pstate-Worn");
    await fireEvent.changeText(screen.getByTestId("panel-cost"), "950");
    expect(screen.getByTestId("condition-Exterior").props.accessibilityLabel).toBe("Exterior, 2 marked");
    expect(screen.getByTestId("condition-Interior").props.accessibilityLabel).toBe("Interior, 2 marked");
    expect(screen.getByTestId("condition-Interior").props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId("condition-Dashboard").props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId("panel-subtotal").props.children.join("")).toContain("5 250");
    await press("panel-row-left_headlight");
    expect(screen.getByTestId("condition-Exterior").props.accessibilityState.selected).toBe(true);
    expect(screen.queryByTestId("condition-Dashboard")).toBeNull();
    expect(screen.getByTestId("pstate-Cracked").props.accessibilityState.checked).toBe(true);
    expect(last.markedPanels.map((m: MarkedPanel) => m.panel)).toEqual([
      "left_headlight", "right_taillight", "right_front_seat", "steering_wheel",
    ]);
  });

  it("keeps tyre, rim and mechanical findings separate, with a required description for Other", async () => {
    await render(<Harness>{vm => <PanelMap vm={vm} desk={false} />}</Harness>);
    const press = (id: string) => fireEvent.press(screen.getByTestId(id));
    const type = (id: string, text: string) => fireEvent.changeText(screen.getByTestId(id), text);
    await press("condition-Tyres & Rims");
    expect(screen.queryByTestId("panel-map-vehicle")).toBeNull();
    for (const key of WHEELS) expect(screen.getByTestId("panel-" + key)).toBeTruthy();
    await press("panel-left_front_tyre");
    for (const label of ["Uneven wear", "Puncture", "Sidewall damage", "Other"]) {
      expect(screen.queryByTestId("pstate-" + label)).toBeNull();
    }
    expect(screen.queryByTestId("tyre-tread")).toBeNull();
    expect(screen.getByTestId("pstate-No damage").props.accessibilityState.checked).toBe(true);
    await press("pstate-Needs replacing");
    await type("panel-cost", "1650");
    await press("add-panel-photo");
    await press("panel-left_front_rim");
    expect(screen.queryByTestId("tyre-tread")).toBeNull();
    await press("pstate-Kerb rash");
    await type("panel-cost", "850");
    await press("add-panel-photo");
    expect(screen.getByText("Wheel total R 2 500")).toBeTruthy();
    expect(screen.getByTestId("condition-Tyres & Rims").props.accessibilityLabel).toBe("Tyres & Rims, 2 marked");
    expect(screen.getByTestId("condition-Mechanical").props.accessibilityLabel).toBe("Mechanical");
    await press("condition-Mechanical");
    for (const key of Object.keys(MECHANICAL)) expect(screen.getByTestId("panel-" + key)).toBeTruthy();
    await press("pstate-No damage");
    expect(last.markedPanels[2].state).toBe("No issues found");
    await press("pstate-Knocking");
    await press("pstate-Other");
    await type("panel-other", "Loose mount");
    await type("panel-cost", "2450");
    expect(screen.getByTestId("condition-Mechanical").props.accessibilityLabel).toBe("Mechanical, 1 marked");
    await press("add-panel-photo");
    expect(panelError(last.markedPanels)).toBeNull();
    expect(screen.getByTestId("panel-subtotal").props.children.join("")).toContain("4 950");
    expect(last.markedPanels[2]).toMatchObject({ panel: "suspension", state: "Knocking", other: "Loose mount" });
    expect(Object.keys(last.panelPhotos)).toEqual(["left_front_tyre", "left_front_rim", "suspension"]);
    await press("panel-row-left_front_tyre");
    expect(screen.queryByTestId("tyre-tread")).toBeNull();
    expect(screen.getByTestId("pstate-Needs replacing").props.accessibilityState.checked).toBe(true);
    expect(last.markedPanels[0]).toMatchObject({ panel: "left_front_tyre", state: "Needs replacing", recon_zar: 1650 });
    await press("pstate-No damage");
    expect(last.markedPanels.some((mark: MarkedPanel) => mark.panel === "left_front_tyre")).toBe(false);
  });

  it("allows a tyre reminder to be corrected without clearing the price or tread", async () => {
    const original: MarkedPanel = { panel: "left_front_tyre", state: "Puncture", additional_states: ["Other"],
      tread_mm: 2.5, microns: null, recon_zar: 350, other: "Check description 1" };
    await render(<Harness initialMarks={[original]}>{vm => <PanelMap vm={vm} desk={false} />}</Harness>);
    await fireEvent.press(screen.getByTestId("condition-Tyres & Rims"));
    await fireEvent.press(screen.getByTestId("panel-left_front_tyre"));
    expect(panelError(last.markedPanels)).toContain("Describe");
    await fireEvent.changeText(screen.getByTestId("panel-other"), "Nail in tread");
    expect(panelError(last.markedPanels)).toBeNull();
    expect(last.markedPanels[0]).toEqual({ ...original, other: "Nail in tread" });
  });

  it("preserves a historical tyre measurement and detailed finding during a cost-only edit", async () => {
    const original: MarkedPanel = { panel: "left_front_tyre", state: "Uneven wear", tread_mm: 2.5, microns: null };
    await render(<Harness initialMarks={[original]}>{vm => <PanelMap vm={vm} desk={false} />}</Harness>);
    await fireEvent.press(screen.getByTestId("condition-Tyres & Rims"));
    await fireEvent.press(screen.getByTestId("panel-left_front_tyre"));
    expect(screen.queryByTestId("tyre-tread")).toBeNull();
    expect(screen.queryByTestId("pstate-Uneven wear")).toBeNull();
    await fireEvent.changeText(screen.getByTestId("panel-cost"), "1200");
    expect(last.markedPanels[0]).toEqual({ ...original, recon_zar: 1200 });
  });

  it("totals selected detailing services, validates Other and attaches evidence to the service", async () => {
    await render(<Harness>{vm => <PanelMap vm={vm} desk={false} />}</Harness>);
    const press = (id: string) => fireEvent.press(screen.getByTestId(id));
    await press("condition-Detailing");
    for (const [part, price] of [["polish", "650"], ["valet", "850"], ["underbody", "250"]]) {
      await press("panel-detail_" + part);
      await fireEvent.changeText(screen.getByTestId("cost-detail_" + part), price);
    }
    expect(screen.getByTestId("detailing-total").props.children).toBe("R 1 750");
    await press("panel-detail_other");
    await fireEvent.changeText(screen.getByTestId("detail-other"), "   ");
    expect(panelError(last.markedPanels)).toContain("Describe");
    await fireEvent.changeText(screen.getByTestId("detail-other"), "Remove stickers");
    await fireEvent.press(screen.getByLabelText("Notes and photos for Polish"));
    await fireEvent.changeText(screen.getByLabelText("Polish notes"), "Soft pad");
    await press("add-panel-photo");
    expect(last.panelPhotos.detail_polish).toBeTruthy();
    expect(panelError(last.markedPanels)).toBeNull();
    await press("condition-Exterior");
    expect(screen.getByTestId("condition-Detailing").props.accessibilityLabel).toBe("Detailing, 4 marked");
    await press("condition-Detailing");
    await press("panel-detail_valet");
    expect(screen.getByTestId("detailing-total").props.children).toBe("R 900");
    expect(last.markedPanels[0].note).toBe("Soft pad");
  });

  it("counts a Valet typed as a recon line once beside the detailing services", async () => {
    await render(<Harness>{vm => <PanelMap vm={{ ...vm, reconItems: [{ category: "Valet", amount: "850" }] }} desk={false} />}</Harness>);
    await fireEvent.press(screen.getByTestId("condition-Detailing"));
    expect(screen.getByTestId("panel-detail_valet").props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText("1 marked")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("panel-detail_polish"));
    await fireEvent.changeText(screen.getByTestId("cost-detail_polish"), "650");
    expect(screen.getByTestId("detailing-total").props.children).toBe("R 1 500");
    expect(screen.getByText("2 marked")).toBeTruthy();
    expect(last.markedPanels.map((mark: MarkedPanel) => mark.panel)).toEqual(["detail_polish"]);
  });

  it("accepts up to three photos on a part and reuses a removed slot", async () => {
    await render(<Harness>{vm => <PanelMap vm={vm} desk />}</Harness>);
    const press = (id: string) => fireEvent.press(screen.getByTestId(id));
    await press("toggle-parts");
    await press("choose-left_mirror");
    await press("pstate-Cracked");
    for (let i = 0; i < 3; i++) await press("add-panel-photo");
    expect(screen.queryByTestId("add-panel-photo")).toBeNull();
    await fireEvent.press(screen.getAllByText("Remove photo")[0]);
    expect(Object.keys(photosOfMarkedPanels(last.panelPhotos, last.markedPanels))).toEqual(["left_mirror__2", "left_mirror__3"]);
    await press("add-panel-photo");
    expect(Object.keys(last.panelPhotos)).toHaveLength(3);
  });

  it("shows a part's saved photos without replacing or removing them, and adds to the next free place (#1533)", async () => {
    const pick = jest.fn();
    const saved = { front_bumper: "data:image/webp;base64,a", front_bumper__2: "" };
    await render(<PartPhotos panel="front_bumper" name="Front bumper" photos={{}} saved={saved} pick={pick} remove={jest.fn()} />);
    expect(screen.getByLabelText("Saved photo of Front bumper")).toBeTruthy();
    expect(screen.getByText("The photo is unavailable.")).toBeTruthy(); // its place is still taken
    expect(screen.getByText(/2 of 3/)).toBeTruthy();
    expect(screen.queryByText("Remove photo")).toBeNull();
    expect(screen.queryByLabelText("Replace photo of Front bumper")).toBeNull();
    await fireEvent.press(screen.getByTestId("add-panel-photo"));
    expect(pick.mock.calls).toEqual([["front_bumper__3"]]);
  });

  it("offers the photo library from the Add photo tile's corner on a phone only (#1076)", async () => {
    const pick = jest.fn();
    const tiles = () => <PartPhotos panel="front_bumper" name="Front bumper" photos={{}} pick={pick} remove={jest.fn()} />;
    await render(tiles());
    expect(screen.getByText("Add photo")).toBeTruthy();
    expect(screen.queryByTestId("choose-panel-photo")).toBeNull();
    mockTouch = true;
    try {
      await render(tiles());
      expect(screen.getByText("Add photo")).toBeTruthy();
      expect(screen.getByLabelText("Choose a photo of Front bumper from your photos")).toBeTruthy();
      expect(screen.getByTestId("choose-panel-photo").props.style).toMatchObject({ width: 44, height: 44 });
      await fireEvent.press(screen.getByTestId("add-panel-photo"));
      await fireEvent.press(screen.getByTestId("choose-panel-photo"));
      expect(pick.mock.calls).toEqual([["front_bumper"], ["front_bumper", "gallery"]]);
    } finally {
      mockTouch = false;
    }
  });

  it("works the same on a phone (owner, 8 Dec), saying tap", async () => {
    await render(<Harness>{(vm) => <PanelMap vm={vm} desk={false} />}</Harness>);
    expect(screen.getByText("Tap a panel to record damage or a recon cost")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("panel-roof"));
    await fireEvent.press(screen.getByTestId("pstate-Scratches"));
    expect(last.markedPanels).toEqual([{ panel: "roof", state: "Scratches", microns: null }]);
  });

  it("retains conditions, recon cost and the existing photo across navigation and collapse", async () => {
    await render(<Harness>{vm => <PanelMap vm={vm} desk={false} />}</Harness>);
    const press = (id: string) => fireEvent.press(screen.getByTestId(id));
    await press("panel-bonnet");
    await press("pstate-Dents");
    await press("pstate-Scratches");
    await fireEvent.changeText(screen.getByTestId("panel-cost"), "2350");
    await press("add-panel-photo");
    expect(screen.getByText("Parts R 2 350")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Collapse panel controls"));
    expect(screen.queryByTestId("panel-cost")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Next panel"));
    expect(screen.queryByLabelText("Photo of Bonnet")).toBeNull();
    await press("panel-row-bonnet");
    expect(screen.getByLabelText("Photo of Bonnet")).toBeTruthy();
    const both = [{ panel: "bonnet", state: "Scratches", additional_states: ["Dents"], microns: null, recon_zar: 2350 }];
    expect(last.markedPanels).toEqual(both);
    await press("pstate-Scratches");
    await press("pstate-Scratches");
    expect(last.markedPanels).toEqual(both);
    await press("pstate-Dents");
    expect(last.markedPanels).toEqual([{ panel: "bonnet", state: "Scratches", microns: null, recon_zar: 2350 }]);
    await press("pstate-No damage");
    expect(screen.queryByTestId("panel-subtotal")).toBeNull();
    expect(screen.queryByTestId("panel-map-total")).toBeNull();
    expect(last.markedPanels).toEqual([]);
    expect(photosOfMarkedPanels(last.panelPhotos, last.markedPanels)).toEqual({});
  });

  it("offers an optional photo once marked and pins it to that panel", async () => {
    await render(<Harness>{vm => <PanelMap vm={vm} desk />}</Harness>);
    await fireEvent.press(screen.getByTestId("panel-bonnet"));
    expect(screen.queryByTestId("add-panel-photo")).toBeNull();
    await fireEvent.press(screen.getByTestId("pstate-Dents"));
    expect(screen.getByText(/Panel photo/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("add-panel-photo"));
    expect(screen.getByLabelText("Photo of Bonnet")).toBeTruthy();
    expect(screen.getByLabelText("Bonnet: dents, photo attached")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("panel-roof"));
    await fireEvent.press(screen.getByTestId("pstate-Scratches"));
    expect(screen.queryByLabelText("Photo of Bonnet")).toBeNull();
    expect(photosOfMarkedPanels(last.panelPhotos, last.markedPanels)).toEqual({ bonnet: "data:image/jpeg;base64,photo" });
    await fireEvent.press(screen.getByTestId("panel-bonnet"));
    await fireEvent.press(screen.getByText("Remove photo"));
    expect(last.panelPhotos).toEqual({});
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
    await render(<ReconTab items={[]} condition="Good" extras={extrasText(sub)} />);
    expect(screen.getByText("Canopy, Tow bar, Spotlights")).toBeTruthy();
    expect(screen.getByTestId("recon-panels")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBe(1);
  });

  it("opens the stored panel map and keeps the captured marks read-only", async () => {
    await render(<ReconTab items={[]} condition="Good" extras=""
      panels={[{ panel: "bonnet", state: "Scratches", microns: null }, { panel: "roof", state: null, microns: 210 }]} />);

    await fireEvent.press(screen.getByTestId("view-body-panels"));
    expect(screen.getByTestId("body-panel-details")).toBeTruthy();
    expect(screen.getByTestId("condition-Exterior").props.accessibilityLabel).toBe("Exterior, 2 marked");
    expect(screen.getByText("Bonnet")).toBeTruthy();
    expect(screen.getByText("Scratches")).toBeTruthy();
    expect(screen.getByText("210 microns")).toBeTruthy();
    expect(screen.queryByTestId("panel-bonnet")).toBeNull();
  });

  it("includes an existing manual Valet in both standalone detailing diagrams", async () => {
    const props = { marks: [], view: "detailing" as const, valet: 850 };
    const diagram = await render(<PanelDiagram {...props} />);
    expect(screen.getByTestId("detailing-total").props.children).toBe("R 850");
    await diagram.rerender(<InteractivePanelDiagram {...props} selected={null} onSelect={jest.fn()} />);
    expect(screen.getByTestId("detailing-total").props.children).toBe("R 850");
  });

  it("shows saved services read-only without counting the derived cost as another valet", async () => {
    await render(<ReconTab items={[{ category: "Valet", body_panel: "detail_polish", area: "Detailing · Polish", amount_zar: 650 }]}
      condition="Good" extras="" panels={[{ panel: "detail_polish", state: "Required", microns: null, recon_zar: 650 }]} />);
    await fireEvent.press(screen.getByTestId("view-body-panels"));
    expect(screen.getByTestId("condition-Detailing").props.accessibilityLabel).toBe("Detailing, 1 marked");
    expect(screen.getByTestId("panel-detail_polish").props.accessibilityState).toMatchObject({ checked: true, disabled: true });
    expect(screen.getByTestId("detailing-total").props.children).toBe("R 650");
    expect(screen.queryByTestId("cost-detail_polish")).toBeNull();
  });

  it("views the stored photo from the panel without loading it for other panels", async () => {
    const fetchPhoto = jest.mocked(apiFetch);
    fetchPhoto.mockClear();
    fetchPhoto.mockResolvedValue({ panel_photos: { bonnet: "https://example.test/bonnet.webp" } });
    await render(<ReconTab items={[]} condition="Good" extras=""
      photoIds={["bonnet"]} photoSubId="car-1" panels={[{ panel: "bonnet", state: "Dents", microns: null }]} />);
    await fireEvent.press(screen.getByTestId("view-body-panels"));
    await fireEvent.press(screen.getByTestId("panel-roof"));
    expect(fetchPhoto).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("panel-bonnet"));
    await waitFor(() => expect(screen.getByLabelText("Valuation photo of Bonnet")).toBeTruthy());
    expect(fetchPhoto).toHaveBeenCalledWith("/api/submissions/car-1/panel-photos", expect.objectContaining({ signal: expect.anything() }));
    expect(screen.getByTestId("panel-photo-loading")).toBeTruthy(); // a loading mark, not an empty block (#943)
    await fireEvent(screen.getByTestId("captured-panel-photo"), "error"); // says so, and can be tried again
    await fireEvent.press(screen.getByTestId("photo-retry"));
    await fireEvent(screen.getByTestId("captured-panel-photo"), "load");
    expect(screen.queryByTestId("panel-photo-loading")).toBeNull();
    const back = screen.queryByText("Back to panel map");
    if (back) await fireEvent.press(back);
    await fireEvent.press(screen.getByTestId("panel-roof"));
    expect(screen.queryByTestId("captured-panel-photo")).toBeNull();
  });
});
