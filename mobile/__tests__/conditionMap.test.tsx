/** The condition card on both desktop car pages (#1543). */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockFetch = jest.fn();
jest.mock("@/src/api", () => ({ ...jest.requireActual("@/src/api"), apiFetch: (...args: unknown[]) => mockFetch(...args) }));

// eslint-disable-next-line import/first
import { ConditionMap } from "@/src/redesign/vehicle/ConditionMap";

const door = { panel: "left_front_door", state: "Dents", recon_zar: 2400, microns: null };
const dash = { panel: "dashboard", state: "Cracked", microns: null };

describe("the condition card", () => {
  beforeEach(() => mockFetch.mockReset());

  it("shows the drawings and every mark without opening anything", async () => {
    await render(<ConditionMap panels={[door, { panel: "bonnet", state: null, microns: 210 }]} />);
    expect(screen.getByTestId("condition-map-panels")).toBeTruthy();
    expect(screen.getByTestId("condition-map-interior")).toBeTruthy();
    expect(screen.queryByTestId("condition-map-dashboard")).toBeNull();
    expect(screen.getByText("Left front door")).toBeTruthy();
    expect(screen.getByText("Dents · R 2 400")).toBeTruthy();
    expect(screen.getByText("210 microns")).toBeTruthy();
    expect(screen.queryByTestId("body-panel-details")).toBeNull();
  });

  it("adds the dashboard's close-up only when it has marks", async () => {
    await render(<ConditionMap panels={[dash]} />);
    expect(screen.getByTestId("condition-map-dashboard")).toBeTruthy();
  });

  it("says when nothing was marked, and shows nothing when the condition was never captured", async () => {
    const view = await render(<ConditionMap panels={[]} />);
    expect(screen.getByText("None marked")).toBeTruthy();
    await view.rerender(<ConditionMap panels={null} />);
    expect(screen.queryByTestId("condition-map")).toBeNull();
  });

  it("reads the photos only once a part with one is opened", async () => {
    mockFetch.mockResolvedValue({ panel_photos: { left_front_door: "https://example.test/door.webp" } });
    await render(<ConditionMap panels={[door, dash]} photoIds={["left_front_door"]} photoSubId="car-1" />);
    expect(mockFetch).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("panel-row-left_front_door"));
    await waitFor(() => expect(screen.getByLabelText("Valuation photo of Left front door")).toBeTruthy());
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
