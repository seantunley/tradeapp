/** Submit step 3 (owner, 5 December 2026): a taken photo shows a preview on its tile while the car is being loaded,
 * with its name; tapping it replaces it. An empty tile still offers "+". #619: on a phone each tile also has a
 * gallery button in its corner, and each recon line a gallery button beside its camera; a computer has neither. */
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import * as photos from "@/src/features/submit/hooks/usePhotosAndRecon";
import { StepCondition } from "@/src/redesign/submit/StepCondition";
import { StepRecon } from "@/src/redesign/submit/StepRecon";
import { MAX_RECON_PHOTOS } from "@/src/features/submit/options";

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";

function vm(photos: Record<string, string>, pickPhoto = jest.fn()) {
  return { unseen: true, photos, pickPhoto } as any;
}

afterEach(() => { jest.restoreAllMocks(); });
/** A computer: a fine pointer, no touch screen. */
const desktopWeb = () => jest.spyOn(photos, "isTouchScreen").mockReturnValue(false);

describe("Submit photo tiles", () => {
  it("shows the taken photo as a preview, and + on an empty tile", async () => {
    await render(<StepCondition vm={vm({ front: PHOTO })} cols={3} />);
    const preview = screen.getByTestId("photo-preview-front");
    expect(preview.props.source).toEqual({ uri: PHOTO });
    expect(screen.queryByTestId("photo-preview-rear")).toBeNull();
    expect(screen.getByText("Photos · 1 of 6 photos")).toBeTruthy();
    expect(screen.getAllByLabelText(/^Add the /).length).toBe(5);
    expect(screen.getByLabelText("Front photo, tap to replace")).toBeTruthy();
  });

  it("tapping a tile opens the default source (the camera on a phone)", async () => {
    const pick = jest.fn();
    await render(<StepCondition vm={vm({ front: PHOTO }, pick)} cols={3} />);
    await fireEvent.press(screen.getByTestId("photo-front"));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("front");
  });

  it("on a phone, the gallery button opens the gallery for that tile only", async () => {
    const pick = jest.fn();
    await render(<StepCondition vm={vm({}, pick)} cols={3} />);
    expect(screen.getAllByLabelText(/from your gallery$/).length).toBe(6);
    expect(screen.getByTestId("photo-gallery-rear").props.style.minHeight).toBeGreaterThanOrEqual(44);
    await fireEvent.press(screen.getByLabelText("Choose the Rear photo from your gallery"));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("rear", "gallery");
  });

  it("on a computer there is no gallery button", async () => {
    desktopWeb();
    await render(<StepCondition vm={vm({})} cols={6} />);
    expect(screen.queryByTestId("photo-gallery-front")).toBeNull();
  });
});

describe("Recon line photo buttons", () => {
  it("shows a panel cost once without asking for a second price", async () => {
    const vm = { ...line([]), markedPanels: [{ panel: "bonnet", state: "Dents", recon_zar: 2350 }],
      reconItems: [], reconTotal: 2350 };
    await render(<StepRecon vm={vm} narrow />);
    expect(screen.getByTestId("recon-panel-bonnet")).toBeTruthy();
    expect(screen.getByText("Bonnet")).toBeTruthy();
    expect(screen.queryByTestId("recon-amount-0")).toBeNull();
    expect(screen.getByText("+ Add other repair")).toBeTruthy();
  });

  const line = (photos: string[], addReconPhoto = jest.fn()) =>
    ({ unseen: false, reconItems: [{ category: null, amount: "", area: "", photos }], reconTotal: 0, addReconPhoto,
      updateReconItem: jest.fn(), removeReconItem: jest.fn(), removeReconPhoto: jest.fn(), addReconItem: jest.fn() }) as any;

  it("on a phone, the camera takes a photo and the gallery button beside it chooses one", async () => {
    const add = jest.fn();
    await render(<StepRecon vm={line([], add)} narrow />);
    await fireEvent.press(screen.getByLabelText("Take a photo"));
    expect(add).toHaveBeenLastCalledWith(0);
    await fireEvent.press(screen.getByTestId("recon-gallery-0"));
    expect(add).toHaveBeenLastCalledWith(0, "gallery");
    expect(add).toHaveBeenCalledTimes(2);
  });

  it("a full line disables both", async () => {
    const add = jest.fn();
    await render(<StepRecon vm={line(Array(MAX_RECON_PHOTOS).fill(PHOTO), add)} narrow />);
    await fireEvent.press(screen.getByTestId("recon-photo-0"));
    await fireEvent.press(screen.getByTestId("recon-gallery-0"));
    expect(add).not.toHaveBeenCalled();
  });

  it("on a computer, only the photo button shows", async () => {
    desktopWeb();
    await render(<StepRecon vm={line([])} narrow={false} />);
    expect(screen.getByLabelText("Add a photo")).toBeTruthy();
    expect(screen.queryByTestId("recon-gallery-0")).toBeNull();
  });
});
