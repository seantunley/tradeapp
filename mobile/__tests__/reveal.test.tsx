/**
 * Sections open with a short, subtle animation (#1214): the body shows at once when opened and grows into place; closing
 * keeps it until the animation ends; with reduced motion it simply appears and goes.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { Animated, StyleSheet, Text } from "react-native";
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

  const opacity = () => Number(StyleSheet.flatten(screen.getByTestId("reveal").props.style).opacity);
  const half = () => act(() => { jest.advanceTimersByTime(MOTION.reveal / 2); });

  it("closing halfway through opening turns back from where it is, then goes", async () => {
    const r = await render(view(false));
    await r.rerender(view(true));
    await half();
    const mid = opacity();
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    await r.rerender(view(false));
    expect(screen.getByText("Body")).toBeTruthy(); // no snap shut
    expect(screen.getByTestId("reveal")).toHaveStyle({ overflow: "hidden" });
    await act(() => { jest.advanceTimersByTime(20); });
    expect(opacity()).toBeLessThanOrEqual(mid);
    await settle();
    expect(screen.queryByText("Body")).toBeNull();
  });

  it("reopening halfway through closing stays clipped and grows back from where it is", async () => {
    const r = await render(view(true));
    await r.rerender(view(false));
    await half();
    const mid = opacity();
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    await r.rerender(view(true));
    expect(screen.getByTestId("reveal")).toHaveStyle({ overflow: "hidden" }); // no snap open
    await act(() => { jest.advanceTimersByTime(20); });
    expect(opacity()).toBeGreaterThanOrEqual(mid);
    await settle();
    expect(screen.getByTestId("reveal")).not.toHaveStyle({ overflow: "hidden" });
    expect(screen.getByText("Body")).toBeTruthy();
  });

  it("runs nothing for a section that starts closed or open", async () => {
    const timing = jest.spyOn(Animated, "timing");
    try {
      await render(view(false));
      await render(view(true));
      expect(timing).not.toHaveBeenCalled();
    } finally {
      timing.mockRestore();
    }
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
