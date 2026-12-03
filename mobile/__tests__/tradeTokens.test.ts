/**
 * Trade-flow redesign, build step 1 (docs/design/README.md): the lime, expiry and tint tokens exist in both palettes
 * with the README's values, text on lime is readable, and the redesign stays off unless its flag is set.
 */
import { describe, expect, jest, test } from "@jest/globals";
import { darkPalette, lightPalette, type Palette } from "@/src/theme/ThemeContext";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe.each([["dark", darkPalette], ["light", lightPalette]] as [string, Palette][])("%s palette", (_, p) => {
  test("has the redesign's tokens", () => {
    expect(p.lime).toBe("#B6F22A");
    expect(p.limePressed).toBe("#A3DC1E");
    expect(p.expiry).toBe("#E2B33C");
    expect(p.tradeDanger).toBe("#E04A5F");
    expect(p.limeTint).toMatch(/^rgba\(182,242,42,0\.1[12]\)$/);
    expect(p.expiryTint).toBe("rgba(226,179,60,0.12)");
  });

  test("text on lime is readable (WCAG AA for normal text)", () => {
    expect(contrast(p.onLime, p.lime)).toBeGreaterThanOrEqual(4.5);
  });
});

test("lime is never text on the light ground: it fails contrast there, as the README warns", () => {
  expect(contrast(lightPalette.lime, lightPalette.bg)).toBeLessThan(3);
});

test("the redesign is off unless EXPO_PUBLIC_TRADE_FLOW_REDESIGN is true", () => {
  jest.isolateModules(() => {
    delete process.env.EXPO_PUBLIC_TRADE_FLOW_REDESIGN;
    expect(require("@/src/features/flags").TRADE_FLOW_REDESIGN).toBe(false);
  });
  jest.isolateModules(() => {
    process.env.EXPO_PUBLIC_TRADE_FLOW_REDESIGN = "true";
    expect(require("@/src/features/flags").TRADE_FLOW_REDESIGN).toBe(true);
    delete process.env.EXPO_PUBLIC_TRADE_FLOW_REDESIGN;
  });
});
