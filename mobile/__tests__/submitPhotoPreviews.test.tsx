/** Submit step 3 (owner, 5 December 2026): a taken photo shows a preview on its tile while the car is being loaded,
 * with its name; tapping it replaces it. An empty tile still offers "+". */
import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { StepCondition } from "@/src/redesign/submit/StepCondition";

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";

function vm(photos: Record<string, string>, pickPhoto = jest.fn()) {
  return { unseen: true, photos, pickPhoto } as any;
}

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

  it("tapping a preview replaces that photo", async () => {
    const pick = jest.fn();
    await render(<StepCondition vm={vm({ front: PHOTO }, pick)} cols={3} />);
    await fireEvent.press(screen.getByTestId("photo-front"));
    expect(pick).toHaveBeenCalledWith("front");
  });
});
