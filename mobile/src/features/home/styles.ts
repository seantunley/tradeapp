import { type Palette } from "@/src/theme/ThemeContext";
import { makeStylesPart1 } from "./styles.part1";
import { makeStylesPart2 } from "./styles.part2";
import { makeStylesPart3 } from "./styles.part3";

export const makeStyles = (colors: Palette, isWide: boolean, windowWidth: number = 0) => ({
  ...makeStylesPart1(colors, isWide, windowWidth),
  ...makeStylesPart2(colors, isWide, windowWidth),
  ...makeStylesPart3(colors, isWide, windowWidth),
});
