/**
 * #756 / PR #757 review: the 1600 px column's gutter is the OUTER frame's offset only. A card inside the frame (Why TradeAPP's
 * story sections, the "Submitted for cover" card) keeps its own fixed 40 px inner offset: it is already inside the column, so
 * its text must not drift to 200 px, 520 px or 1160 px inside the card as the window widens. Real components at 1440, 1920,
 * 2560 and 3840; and the hook the screens call, against the same numbers as the pure function.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, renderHook, screen } from "@testing-library/react-native";
import React from "react";
import { Platform, StyleSheet } from "react-native";

import { COLUMN_MAX, deskGutter, gutterFor, LAYOUT, useDeskGutter } from "@/src/redesign/tokens";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => "/" }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
jest.mock("@/src/redesign/support/PublicBar", () => ({ PublicBar: () => null }));

const WIDTHS = [1440, 1920, 2560, 3840] as const;
const flat = (style: unknown) => StyleSheet.flatten(style as never) as Record<string, number>;

let dims: ReturnType<typeof jest.spyOn>;
const os = Platform.OS;
const at = (width: number) => (dims as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });

beforeEach(() => {
  dims = jest.spyOn(require("react-native"), "useWindowDimensions"); // eslint-disable-line @typescript-eslint/no-require-imports
  Platform.OS = "web";
});
afterEach(() => {
  Platform.OS = os;
  dims.mockRestore();
});

describe("the hook the screens call", () => {
  it.each([[960, 40], [1440, 40], [1920, 200], [2560, 520], [3840, 1160]])("useDeskGutter at %i wide is %i, the same as deskGutter and (on the web desktop) gutterFor", async (width, want) => {
    at(width);
    const { result } = await renderHook(() => useDeskGutter());
    expect(result.current).toBe(deskGutter(width));
    {
      expect(result.current).toBe(want);
      expect(result.current).toBe(gutterFor(width, "web"));
    }
  });
});

describe("a card inside the column keeps its own fixed inner offset", () => {
  it.each(WIDTHS)("submitted for cover at %i: the card sits in the column, its text stays 40 inside it", async (width) => {
    at(width);
    const { Done } = require("@/src/redesign/submit/Frame"); // eslint-disable-line @typescript-eslint/no-require-imports
    await render(<Done sent={{ model: "BMW X1", plate: "CA 123-456", photo: null }} onBack={() => {}} onAnother={() => {}} />);
    const card = flat(screen.getByTestId("submitted").props.style);
    const text = flat(screen.getByTestId("submitted-in").props.style);
    expect(card.marginHorizontal).toBe(deskGutter(width));        // the outer frame: the column
    expect(text.left).toBe(LAYOUT.gutterDesk);                    // the text inside the card: 40, not 200, 520 or 1160
    const room = width - 2 * card.marginHorizontal - text.left;  // what is left for the text inside the 1520 card
    expect(room).toBe(Math.min(width, COLUMN_MAX) - 3 * LAYOUT.gutterDesk); // the same room at every width past the column: nothing is clipped
  });

  it.each(WIDTHS)("Why TradeAPP at %i: every section's text stays 40 inside its card, the frame holds the column", async (width) => {
    at(width);
    const { WhyRedesign: Why } = require("@/src/redesign/auth/WhyRedesign"); // eslint-disable-line @typescript-eslint/no-require-imports
    await render(<Why />);
    const frame = flat(screen.getByTestId("why-scroll").props.contentContainerStyle);
    expect(frame.paddingHorizontal).toBe(deskGutter(width));
    for (let i = 0; i < 5; i++) expect(flat(screen.getByTestId(`why-in-${i}`).props.style).left).toBe(LAYOUT.gutterDesk);
  });

  it("a phone keeps its own gutters and offsets", async () => {
    at(390);
    Platform.OS = "ios";
    const { Done } = require("@/src/redesign/submit/Frame"); // eslint-disable-line @typescript-eslint/no-require-imports
    await render(<Done sent={{ model: null, plate: "", photo: null }} onBack={() => {}} onAnother={() => {}} />);
    expect(flat(screen.getByTestId("submitted-in").props.style).left).toBe(LAYOUT.gutter);
  });
});
