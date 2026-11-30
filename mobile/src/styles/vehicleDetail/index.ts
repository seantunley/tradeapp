// Vehicle-detail styles, shared by the vehicle screen and its sub-components. Split into parts of under 400
// lines; each part is its own StyleSheet.create and they merge in their original order. Theme-aware via colors.
import { type Palette } from "@/src/theme/ThemeContext";
import { makeStylesPart1 } from "./index.part1";
import { makeStylesPart2 } from "./index.part2";
import { makeStylesPart3 } from "./index.part3";
import { makeStylesPart4 } from "./index.part4";
import { makeStylesPart5 } from "./index.part5";
import { makeStylesPart6 } from "./index.part6";
import { makeStylesPart7 } from "./index.part7";

export const makeStyles = (colors: Palette) => ({
  ...makeStylesPart1(colors),
  ...makeStylesPart2(colors),
  ...makeStylesPart3(colors),
  ...makeStylesPart4(colors),
  ...makeStylesPart5(colors),
  ...makeStylesPart6(colors),
  ...makeStylesPart7(colors),
});
