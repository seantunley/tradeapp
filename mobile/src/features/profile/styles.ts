import { type Palette } from "@/src/theme/ThemeContext";
import { makeStylesPart1 } from "./styles.makeStyles.part1";
import { makeStylesPart2 } from "./styles.makeStyles.part2";
import { webDesktopStylesPart1 } from "./styles.webDesktopStyles.part1";

export const makeStyles = (colors: Palette, isWide: boolean) => ({
  ...makeStylesPart1(colors, isWide),
  ...makeStylesPart2(colors, isWide),
});

// ---------------------------------------------------------------------------
// webDesktopStyles — Feb 2026 two-column Profile refresh.
// Mounted only when `isDesktopDealer` is true (web + viewport ≥ 1024 px +
// user.role === "dealer"). Keeps the new palette strictly scoped so native /
// narrow web / admin render byte-identically against the shared `styles`
// above.
// ---------------------------------------------------------------------------
export const webDesktopStyles = {
  ...webDesktopStylesPart1,
};
