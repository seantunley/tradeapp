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
  pickImage: async () => "data:image/jpeg;base64,evidence",
}));
// The phone's wheel renders its rows lazily: each option as a plain button here.
jest.mock("@/src/components/WheelPicker", () => {
  const { Text } = require("react-native");
  const WheelPicker = ({ visible, title, options, onSelect, onClose }: any) => visible ? options.map((o: string) =>
    <Text key={o} testID={`${title}: ${o}`} onPress={() => { onSelect(o); onClose(); }}>{o}</Text>) : null;
  return { __esModule: true, default: WheelPicker, WheelPicker };
});
jest.mock("@/src/utils/photoUploads", () => ({
  uploadInBackground: jest.fn(),
  useHeldUploads: () => {},
  sendWithUploads: (photos: Record<string, string>, _generation: number, send: (refs: Record<string, string>) => unknown) =>
    send(Object.fromEntries(Object.keys(photos).map(k => [k, "upload:example"]))),
}));
// eslint-disable-next-line import/first
import { apiFetch } from "@/src/api";
// eslint-disable-next-line import/first
import { extrasText, DETAILING, isDetail, type MarkedPanel, MECHANICAL, WHEELS, PANELS, OTHER_PARTS, panelCosts, panelError, statesFor, panelsText, photosOfMarkedPanels } from "@/src/features/submit/options";
// eslint-disable-next-line import/first
import { InteractivePanelDiagram, PanelDiagram, PanelMap, PartPhotos, PANEL_GEOMETRY, viewFor } from "@/src/redesign/submit/PanelMap";
// eslint-disable-next-line import/first
import { ReconTab } from "@/src/redesign/vehicle/Tabs";
// eslint-disable-next-line import/first
import { EditConditionSheet, EditPanelsSheet } from "@/src/redesign/vehicle/ConditionEditor";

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
      condition="Good" service="Partial" extras="" panels={[{ panel: "detail_polish", state: "Required", microns: null, recon_zar: 650 }]} />);
    await fireEvent.press(screen.getByTestId("view-body-panels"));
    expect(screen.getByTestId("condition-Detailing").props.accessibilityLabel).toBe("Detailing, 1 marked");
    expect(screen.getByTestId("panel-detail_polish").props.accessibilityState).toMatchObject({ checked: true, disabled: true });
    expect(screen.getByTestId("detailing-total").props.children).toBe("R 650");
    expect(screen.queryByTestId("cost-detail_polish")).toBeNull();
  });

  it("preserves existing Valet and unsaved detailing when cancelling cover expiry", async () => {
    const request = jest.mocked(apiFetch);
    const close = jest.fn();
    request.mockClear();
    request.mockResolvedValueOnce({ revision: 2, marked_panels: [],
      reconditioning_items: [{ category: "Valet", amount_zar: 850 }] })
      .mockRejectedValueOnce({ status: 409, data: { detail: { code: "confirm_cover_cancellation", count: 1, token: "a" } } });
    await render(<EditPanelsSheet owner={{ id: "car-1", setSub: jest.fn() }} onClose={close} />);
    await fireEvent.press(await screen.findByTestId("condition-Detailing"));
    expect(screen.getByTestId("panel-detail_valet").props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText(/1 marked/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("panel-detail_polish"));
    await fireEvent.changeText(screen.getByTestId("cost-detail_polish"), "650");
    expect(screen.getByTestId("detailing-total").props.children).toBe("R 1 500");
    expect(screen.getByText(/2 marked/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Save changes"));
    await fireEvent.press(await screen.findByTestId("keep-covers"));
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByTestId("cost-detail_polish").props.value).toBe("650");
    const sent = JSON.parse(String(request.mock.calls[1][1]?.body));
    expect(sent.marked_panels.map((mark: MarkedPanel) => mark.panel)).toEqual(["detail_polish"]);
    expect(sent.reconditioning_items).toBeUndefined();
  });

  const rated = { revision: 3, overall_condition: "Very good", mechanical_condition: 9, cosmetic_condition: 8,
    interior_condition: 6, history_condition: 9, marked_panels: [], reconditioning_items: [] };
  const openRatings = async (car: object) => {
    const request = jest.mocked(apiFetch);
    request.mockReset();
    request.mockResolvedValueOnce(car);
    await render(<EditConditionSheet owner={{ id: "car-1", setSub: jest.fn() }} onClose={jest.fn()} />);
    await screen.findByText("Overall condition");
    return async () => {
      request.mockResolvedValueOnce({ ...car, revision: 4, recon_sources: [] });
      await fireEvent.press(screen.getByText("Save changes"));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      const { revision, ...sent } = JSON.parse(String(request.mock.calls[1][1]?.body));
      return sent;
    };
  };
  const pickWord = async (word: string) => {
    await fireEvent.press(screen.getByTestId("edit-overall"));
    await fireEvent.press(screen.getByTestId(`Overall condition: ${word}`));
  };

  it("does not expose extras controls or overwrite previously recorded extras on a condition edit", async () => {
    const save = await openRatings({ ...rated, extras_fitted: ["Canopy"], extras_other: "Spotlights" });
    expect(screen.queryByText("Extras fitted")).toBeNull();
    expect(screen.queryByText("Other extras")).toBeNull();
    await fireEvent.press(screen.getByTestId("edit-rate-history-Poor"));
    expect(await save()).toEqual({ history_condition: 3 });
  });

  it("fills the four areas in from a new overall word and lets the dealer change one (#1037)", async () => {
    const save = await openRatings(rated);
    await pickWord("Fair");
    await fireEvent.press(screen.getByTestId("edit-rate-mechanical-Fair"));
    // Fair fills in cosmetic, interior and general as Fair and mechanical as Poor; interior was Fair already.
    expect(await save()).toEqual({ overall_condition: "Fair", mechanical_condition: 6, cosmetic_condition: 6, history_condition: 6 });
  });

  it("brings the saved ratings back with the saved word, and picking what is there changes nothing", async () => {
    const save = await openRatings(rated);
    await pickWord("Fair");
    await pickWord("Very good");
    await fireEvent.press(screen.getByTestId("edit-rate-cosmetic-Good")); // stored 8 is Good already
    await fireEvent.press(screen.getByTestId("edit-rate-history-Poor"));
    expect(await save()).toEqual({ history_condition: 3 });
  });

  it("keeps the saved number when an area is changed and put back", async () => {
    const save = await openRatings(rated);
    const request = jest.mocked(apiFetch);
    await fireEvent.press(screen.getByTestId("edit-rate-cosmetic-Fair"));
    await fireEvent.press(screen.getByTestId("edit-rate-cosmetic-Good"));
    await fireEvent.press(screen.getByText("Save changes")); // nothing differs, so it stays disabled
    expect(request).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId("edit-rate-history-Poor"));
    expect(await save()).toEqual({ history_condition: 3 }); // not cosmetic 9
  });

  it("keeps the saved numbers when two words are tried one after the other", async () => {
    const save = await openRatings(rated);
    await pickWord("Fair");
    await pickWord("Excellent"); // all four areas are now Excellent
    expect(await save()).toEqual({ overall_condition: "Excellent", cosmetic_condition: 10, interior_condition: 10, mechanical_condition: 10, history_condition: 10 });
  });

  it("doesn't show the placeholder ratings of a car submitted unseen", async () => {
    await openRatings({ ...rated, unseen: true });
    expect(screen.queryByTestId("edit-rate-mechanical-Good")).toBeNull();
    expect(screen.queryByText("Mechanical health")).toBeNull();
  });

  it("keeps the R850 recon draft on cancel and confirms the current set of covers before closing", async () => {
    const request = jest.mocked(apiFetch);
    const close = jest.fn();
    const setSub = jest.fn();
    const onCancelled = jest.fn();
    const prompt = (count: number, token: string) => ({ status: 409, data: {
      detail: { code: "confirm_cover_cancellation", count, token },
    } });
    request.mockClear();
    request.mockResolvedValueOnce({ revision: 3, marked_panels: [],
      reconditioning_items: [{ category: "Valet", amount_zar: 650 }] })
      .mockRejectedValueOnce(prompt(1, "a")).mockRejectedValueOnce(prompt(1, "a"))
      .mockRejectedValueOnce(prompt(2, "b"))
      .mockResolvedValueOnce({ revision: 4, recon_sources: [0], reconditioning_items: [{ amount_zar: 850 }],
        cancelled_covers: ["one", "two"] });
    await render(<EditConditionSheet owner={{ id: "car-1", setSub, onCancelled }} onClose={close} />);
    await fireEvent.changeText(await screen.findByLabelText("Estimated cost for item 1"), "850");
    await fireEvent.press(screen.getByText("Save changes"));
    expect(await screen.findByText(/cancel 1 active cover/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("keep-covers"));
    expect(close).not.toHaveBeenCalled();
    expect(setSub).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Estimated cost for item 1").props.value).toBe("850");
    await fireEvent.press(screen.getByText("Save changes"));
    await fireEvent.press(await screen.findByTestId("cancel-covers"));
    expect(await screen.findByText(/cancel all 2 active covers/)).toBeTruthy();
    expect(onCancelled).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("cancel-covers"));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(onCancelled).toHaveBeenCalledWith(["one", "two"]);
    const bodies = request.mock.calls.slice(1).map(call => JSON.parse(String(call[1]?.body)));
    expect(bodies.map(b => b.confirm_covers)).toEqual([undefined, undefined, "a", "b"]);
    expect(bodies[3].reconditioning_items).toEqual([{ index: 0, amount_zar: 850 }]);
  });

  it("saves a description-only change on existing exterior damage and blocks a blank description", async () => {
    const request = jest.mocked(apiFetch);
    const panels = [{ panel: "bonnet", state: "Other", other: "Loose hinge", microns: null }];
    request.mockClear();
    request.mockResolvedValueOnce({ revision: 2, marked_panels: panels, reconditioning_items: [] })
      .mockResolvedValueOnce({ revision: 3, reconditioning_items: [], recon_sources: [] });
    await render(<ReconTab items={[]} condition="Good" service="Partial" extras="" panels={panels}
      owner={{ id: "car-1", setSub: () => {} }} />);
    await fireEvent.press(screen.getByTestId("view-body-panels"));
    await fireEvent.press(screen.getByText("Edit condition"));
    await fireEvent.changeText(await screen.findByTestId("panel-other"), " ");
    await fireEvent.press(screen.getByText("Save changes"));
    expect(request).toHaveBeenCalledTimes(1);
    await fireEvent.changeText(screen.getByTestId("panel-other"), "Broken latch");
    await fireEvent.press(screen.getByText("Save changes"));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).marked_panels[0].other).toBe("Broken latch");
  });

  it("saves new evidence without changing damage or re-uploading the original", async () => {
    const request = jest.mocked(apiFetch);
    const panels = [{ panel: "right_front_seat", state: "Torn", microns: null, recon_zar: 1850 }];
    request.mockClear();
    request.mockResolvedValueOnce({ revision: 3, marked_panels: panels, panel_photo_ids: ["right_front_seat"] })
      .mockResolvedValueOnce({ revision: 4, marked_panels: panels, panel_photo_ids: ["right_front_seat", "right_front_seat__2"],
        reconditioning_items: [], recon_sources: [] });
    await render(<ReconTab items={[]} condition="Good" service="Partial" extras="" panels={panels}
      owner={{ id: "car-1", setSub: () => {} }} photoIds={["right_front_seat"]} photoSubId="car-1" />);
    await fireEvent.press(screen.getByTestId("view-body-panels"));
    await fireEvent.press(screen.getByText("Edit condition"));
    await fireEvent.press(await screen.findByTestId("add-panel-photo"));
    await fireEvent.press(await screen.findByText("Save changes"));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
      revision: 3, marked_panels: panels, panel_photos: { right_front_seat__2: "upload:example" },
    });
  });

  it("loads existing photos on demand in the owner editor and reuses the signed links", async () => {
    const request = jest.mocked(apiFetch);
    const panels = [{ panel: "bonnet", state: "Dents", microns: null }];
    request.mockClear();
    request.mockResolvedValueOnce({ revision: 0, marked_panels: panels })
      .mockResolvedValueOnce({ panel_photos: { bonnet: "https://example.test/bonnet.webp" } });
    await render(<ReconTab items={[]} condition="Good" service="Partial" extras="" panels={panels}
      owner={{ id: "car-1", setSub: () => {} }} photoIds={["bonnet"]} photoSubId="car-1" />);
    await fireEvent.press(screen.getByTestId("view-body-panels"));
    await fireEvent.press(screen.getByText("Edit condition"));
    const view = await waitFor(() => screen.getByText("View captured photo"));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/api/submissions/car-1/condition", expect.anything());
    await fireEvent.press(view);
    await waitFor(() => expect(screen.getByLabelText("Valuation photo of Bonnet")).toBeTruthy());
    expect(request).toHaveBeenCalledWith("/api/submissions/car-1/panel-photos", expect.anything());
    await fireEvent.press(screen.getByTestId("panel-roof"));
    expect(screen.queryByTestId("captured-panel-photo")).toBeNull();
    await fireEvent.press(screen.getByTestId("panel-row-bonnet"));
    expect(screen.getByLabelText("Valuation photo of Bonnet")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("views the stored photo from the panel without loading it for other panels", async () => {
    const fetchPhoto = jest.mocked(apiFetch);
    fetchPhoto.mockClear();
    fetchPhoto.mockResolvedValue({ panel_photos: { bonnet: "https://example.test/bonnet.webp" } });
    await render(<ReconTab items={[]} condition="Good" service="Partial" extras=""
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
