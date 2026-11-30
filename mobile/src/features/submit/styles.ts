import { type Palette } from "@/src/theme/ThemeContext";
import { makeStylesPart1 } from "./styles.part1";
import { makeStylesPart2 } from "./styles.part2";

export const makeStyles = (colors: Palette) => ({
  ...makeStylesPart1(colors),
  ...makeStylesPart2(colors),
});
