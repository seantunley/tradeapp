import type { CockpitPalette as Palette } from "@/src/theme/cockpit";
import { makeStylesPart1 } from "./styles.part1";
import { makeStylesPart2 } from "./styles.part2";
import { makeStylesPart3 } from "./styles.part3";
import { makeStylesPart4 } from "./styles.part4";
import { makeStylesPart5 } from "./styles.part5";
import { makeStylesPart6 } from "./styles.part6";

export const makeStyles = (colors: Palette) => ({
  ...makeStylesPart1(colors),
  ...makeStylesPart2(colors),
  ...makeStylesPart3(colors),
  ...makeStylesPart4(colors),
  ...makeStylesPart5(colors),
  ...makeStylesPart6(colors),
});
