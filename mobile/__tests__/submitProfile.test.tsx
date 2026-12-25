/** Submit on a computer builds the car as the dealer works (#1545): the photo spaces with their outlines, the progress bar and
 * the car's card. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { fireEvent, render, renderHook, screen } from "@testing-library/react-native";

import * as photos from "@/src/features/submit/hooks/usePhotosAndRecon";
import { CarCard } from "@/src/redesign/submit/CarCard";
import { ProgressSteps, stepProgress } from "@/src/redesign/submit/Progress";
import { StepPhotos } from "@/src/redesign/submit/StepPhotos";

jest.mock("@/src/redesign/tokens", () => ({ ...(jest.requireActual("@/src/redesign/tokens") as object), useDesk: () => true }));

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
const ALL = { front_quarter: PHOTO, front: PHOTO, driver_side: PHOTO, passenger_side: PHOTO, rear: PHOTO, interior: PHOTO };
const vm = (over: object = {}) => ({ unseen: false, photos: {}, markedPanels: [], reconTotal: 0, vin: "TBC", mileage: "", manualLicenseNumber: "",
  pickPhoto: jest.fn(), validateStep: () => null, ...over }) as any;
const FULL = { yearRegistered: 2021, yearOfProduction: 2021, make: "Toyota", model: "Hilux", derivative: "2.8 GD-6", fuelType: "Diesel",
  transmission: "Automatic", mileage: "61200", bodyType: "Bakkie", colour: "White" };

beforeEach(() => {
  jest.spyOn(photos, "isTouchScreen").mockReturnValue(false);
});
afterEach(() => { jest.restoreAllMocks(); });

describe("the photo spaces", () => {
  it("draws the outline to match in an empty space, and the photo in a filled one", async () => {
    const pickPhoto = jest.fn();
    await render(<StepPhotos vm={vm({ photos: { front: PHOTO }, pickPhoto })} cols={3} />);
    expect(screen.getAllByText("Match the outline")).toHaveLength(5);
    expect(screen.getByTestId("photo-outline-rear", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId("photo-outline-front", { includeHiddenElements: true })).toBeNull();
    expect(screen.getByTestId("photo-preview-front").props.source).toEqual({ uri: PHOTO });
    expect(screen.getByText("Added")).toBeTruthy(); // a computer's upload is not checked, so it never says the photo is clear
    await fireEvent.press(screen.getByLabelText("Add the Rear photo"));
    expect(pickPhoto).toHaveBeenLastCalledWith("rear");
    await fireEvent.press(screen.getByLabelText("Front photo, tap to replace"));
    expect(pickPhoto).toHaveBeenLastCalledWith("front");
  });
});

describe("the progress bar", () => {
  it("fills each step with what it still needs", () => {
    expect(stepProgress(vm({ validateStep: () => "Enter the make." }), 1, false)).toEqual({ part: 0, done: false });
    expect(stepProgress(vm(FULL), 1, false)).toEqual({ part: 1, done: true });
    expect(stepProgress(vm({ photos: { front: PHOTO, rear: PHOTO, interior: PHOTO }, validateStep: () => "Photos missing" }), 2, false))
      .toEqual({ part: 0.5, done: false, note: "3 of 6" });
    expect(stepProgress(vm({ photos: ALL }), 2, false)).toEqual({ part: 1, done: true, note: "6 of 6" });
    expect(stepProgress(vm({ overallCondition: "Good", validateStep: () => "Please rate" }), 5, false)).toEqual({ part: 0.2, done: false });
    expect(stepProgress(vm(), 6, true).done).toBe(false);
  });

  it("completes recon once the dealer has been there, and a photo check still running isn't complete", () => {
    expect(stepProgress(vm(), 3, false).done).toBe(false);
    expect(stepProgress(vm(), 3, true).done).toBe(true);
    expect(stepProgress(vm({ photos: ALL, validateStep: () => "Please wait" }), 2, true)).toEqual({ part: 0.9, done: false, note: "6 of 6" });
  });

  it("never looks full while an answer that depends on another is missing", async () => {
    const rated = { overallCondition: "Good", cosmeticRating: 9, interiorRating: 9, mechanicalRating: 9, historyRating: 9, accidentTypes: [] };
    // The form's own checks, as Continue runs them.
    const checked = async (over: object) => {
      const form = vm({ ...over, reconItems: [], formEpoch: { current: 0 }, setMarkedPanels: jest.fn(), setPhotos: jest.fn() });
      const { result } = await renderHook(() => photos.usePhotosAndRecon(form));
      return { ...form, validateStep: result.current.validateStep };
    };
    const short = { part: 0.9, done: false }, full = { part: 1, done: true };
    for (const [step, over, expected] of [
      [1, { ...FULL, vin: "TBC", colour: "" }, short], [1, FULL, full],
      [5, { ...rated, paintEvidence: true, paintQuality: null }, short], [5, { ...rated, paintEvidence: true, paintQuality: "Fair" }, full],
      [5, { ...rated, accidentDamage: true }, short], [5, { ...rated, accidentDamage: true, accidentTypes: ["Front"] }, full],
    ] as const) expect(stepProgress(await checked(over), step, false)).toEqual(expected);
  });

  it("marks an unseen car's skipped steps, and opens the step pressed", async () => {
    const go = jest.fn();
    await render(<ProgressSteps vm={vm({ unseen: true })} step={2} reconVisited={false} go={go} />);
    expect(screen.getByLabelText("Condition, Not needed, complete")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("step-5"));
    expect(go).toHaveBeenCalledWith(5);
  });
});

describe("the car's card", () => {
  const marked = { ...FULL, vin: "AHTKB3CD802500000", manualLicenseNumber: "ca 123-456", photos: { front: PHOTO }, overallCondition: "Good",
    serviceHistory: "Partial Service History", markedPanels: [{ panel: "bonnet", state: "Dents", recon_zar: 2350 }], reconTotal: 2350 };

  it("shows what has been entered, and asks nothing of TransUnion before the last step", async () => {
    await render(<CarCard vm={vm(marked)} quote={null} />);
    for (const text of ["2021 Toyota Hilux 2.8 GD-6", "1 of 6", "Typed in", "Partial"]) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(/^CA 123-456 · VIN AHTKB3CD802500000$/)).toBeTruthy();
    expect(screen.getByText(/Bonnet \(dents/i)).toBeTruthy();
    expect(screen.getByTestId("car-card-values-wait")).toBeTruthy();
    expect(screen.queryByTestId("car-card-values")).toBeNull();
  });

  it("shows trade and retail once they arrive, and says when there is none", async () => {
    const view = await render(<CarCard vm={vm(marked)} quote={{ state: "ok", trade: 412000, retail: 468000, id: "q1" }} />);
    expect(screen.getByText(/412 000/)).toBeTruthy();
    expect(screen.getByText(/468 000/)).toBeTruthy();
    await view.rerender(<CarCard vm={vm(marked)} quote={{ state: "none", trade: null, id: null }} />);
    expect(screen.getByText("TransUnion has no trade figure for this car.")).toBeTruthy();
  });

  it("records no condition for an unseen car", async () => {
    await render(<CarCard vm={vm({ unseen: true })} quote={null} />);
    expect(screen.queryByTestId("car-card-map")).toBeNull();
    expect(screen.getAllByText("Unseen")).toHaveLength(2);
  });
});
