/** #1546: a cover that comes in or goes up rolls and lights its row; opening a page, a drop and "reduce motion" don't. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import React from "react";
import { Text } from "react-native";

let mockReduce = false;
jest.mock("@/src/redesign/useReduceMotion", () => ({ useReduceMotion: () => mockReduce }));

import { RiseGlow, RollingRand, useArrivals, type Amount } from "@/src/redesign/Moving";

let now = 0;
let frames: ((at: number) => void)[] = [];
const frame = (ms: number) => act(async () => { now += ms; const due = frames; frames = []; due.forEach(f => f(now)); });
const Row = ({ amount, arrived }: { amount: Amount; arrived?: boolean }) => <>
  <RollingRand amount={amount} arrived={arrived} testID="amount" /><RiseGlow amount={amount} arrived={arrived} /></>;
const shown = () => String(screen.getByTestId("amount").props.children).replace(/\s/g, " ");
const glowing = () => !!screen.queryByTestId("rise-glow", { includeHiddenElements: true });

describe("moving numbers", () => {
  beforeEach(() => {
    mockReduce = false; now = 0; frames = [];
    jest.useFakeTimers();
    jest.spyOn(global, "requestAnimationFrame").mockImplementation(((f: any) => { frames.push(f); return frames.length; }) as any);
    jest.spyOn(global, "cancelAnimationFrame").mockImplementation((() => { frames = []; }) as any);
  });
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it("rolls to a higher amount, says only the real one aloud, and lights the row", async () => {
    await render(<Row amount={200000} />);
    expect(shown()).toBe("R 200 000");
    expect(glowing()).toBe(false);
    await screen.rerender(<Row amount={210000} />);
    expect(shown()).toBe("R 200 000");
    expect(String(screen.getByTestId("amount").props.accessibilityLabel).replace(/\s/g, " ")).toBe("R 210 000");
    expect(glowing()).toBe(true);
    await frame(0); await frame(300);
    const part = Number(shown().replace(/\D/g, ""));
    expect(part).toBeGreaterThan(200000);
    expect(part).toBeLessThan(210000);
    await frame(900);
    expect(shown()).toBe("R 210 000");
  });

  it("doesn't move when the page fills in, or when an amount drops or goes", async () => {
    await render(<Row amount={undefined} />);
    for (const [amount, text] of [[200000, "R 200 000"], [190000, "R 190 000"], [null, "—"]] as const) {
      await screen.rerender(<Row amount={amount} />);
      expect(shown()).toBe(text);
      expect(glowing()).toBe(false);
    }
    await screen.rerender(<Row amount={150000} />); // the first cover on a car that had none
    expect(glowing()).toBe(true);
  });

  it("shows what is known while the page still reads, and rolls only once it has read everything", async () => {
    await render(<RollingRand amount={310000} filling testID="amount" />);
    expect(shown()).toBe("R 310 000"); // never held back for a slower read
    await screen.rerender(<RollingRand amount={320000} testID="amount" />);
    expect(shown()).toBe("R 320 000"); // the slower read's own cover isn't news
    await screen.rerender(<RollingRand amount={330000} testID="amount" />);
    expect(shown()).toBe("R 320 000");
    await frame(0); await frame(900);
    expect(shown()).toBe("R 330 000");
  });

  it("stops at once when the amount drops during a roll", async () => {
    await render(<Row amount={100} />);
    await screen.rerender(<Row amount={900} />);
    await frame(0); await frame(100);
    await screen.rerender(<Row amount={500} />);
    expect(shown()).toBe("R 500");
  });

  it("moves nothing with reduced motion", async () => {
    mockReduce = true;
    await render(<Row amount={200000} />);
    await screen.rerender(<Row amount={210000} />);
    expect(shown()).toBe("R 210 000");
    expect(glowing()).toBe(false);
  });

  it("counts a row as new only after the list was first shown", async () => {
    const List = ({ ids, loaded }: { ids: string[]; loaded: boolean }) => <Text testID="new">{[...useArrivals(ids, loaded)].join()}</Text>;
    await render(<List ids={[]} loaded={false} />);
    await screen.rerender(<List ids={["a", "b"]} loaded />);
    expect(screen.getByTestId("new").props.children).toBe("");
    await screen.rerender(<List ids={["b", "c", "a"]} loaded />);
    expect(screen.getByTestId("new").props.children).toBe("c");
    await screen.rerender(<List ids={["a", "b", "c"]} loaded />);
    expect(screen.getByTestId("new").props.children).toBe("c");
  });
});
