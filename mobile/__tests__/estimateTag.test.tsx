/** #704 (owner): the estimate's explanation sits in a tooltip by its amber tag: hidden until the ⓘ is pressed, hovered
 *  or focused, and always read out as the button's hint. */
import { describe, expect, it } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { ESTIMATE_LINE, ESTIMATE_TAG } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "@/src/redesign/InfoTip";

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
});
