/**
 * Sections open with a short, subtle animation (#1214): the body shows at once when opened and grows into place; closing
 * keeps it until the animation ends; with reduced motion it simply appears and goes.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { Text } from "react-native";
import { act, render, screen } from "@testing-library/react-native";

import { Reveal } from "@/src/redesign/Reveal";
import { MOTION } from "@/src/redesign/tokens";

let mockReduce = false;
jest.mock("@/src/redesign/useReduceMotion", () => ({ useReduceMotion: () => mockReduce }));

const view = (open: boolean) => <Reveal open={open} testID="reveal"><Text>Body</Text></Reveal>;
const settle = () => act(() => { jest.advanceTimersByTime(MOTION.reveal + 50); });

describe("Reveal", () => {
  beforeEach(() => { jest.useFakeTimers(); mockReduce = false; });
  afterEach(() => { jest.useRealTimers(); });

  it("opens at once, clipped while it grows, then takes its own height", async () => {
    const r = await render(view(false));
    expect(screen.queryByText("Body")).toBeNull();
    await r.rerender(view(true));
    expect(screen.getByText("Body")).toBeTruthy();
    expect(screen.getByTestId("reveal")).toHaveStyle({ overflow: "hidden" });
    await settle();
    expect(screen.getByTestId("reveal")).not.toHaveStyle({ overflow: "hidden" });
  });

  it("opens a section that has sat closed for a while", async () => {
    const r = await render(view(false));
    await settle();
    await r.rerender(view(true));
    expect(screen.getByText("Body")).toBeTruthy();
    await settle();
    expect(screen.getByText("Body")).toBeTruthy();
    expect(screen.getByTestId("reveal")).not.toHaveStyle({ overflow: "hidden" });
  });

  it("closing keeps the body until the animation ends", async () => {
    const r = await render(view(true));
    await r.rerender(view(false));
    expect(screen.getByText("Body")).toBeTruthy();
    await settle();
    expect(screen.queryByText("Body")).toBeNull();
  });

  it("with reduced motion it appears and goes at once", async () => {
    mockReduce = true;
    const r = await render(view(false));
    await r.rerender(view(true));
    expect(screen.getByText("Body")).toBeTruthy();
    expect(screen.getByTestId("reveal")).not.toHaveStyle({ overflow: "hidden" });
    await r.rerender(view(false));
    expect(screen.queryByText("Body")).toBeNull();
  });
});
