/**
 * The navigation icons, drawn from the prototype's own Lucide paths. The installed lucide-react-native draws
 * kanban, gift, file-search and menu differently, so these are kept here to match the design exactly.
 */
import React from "react";
import Svg, { Circle, Path, Rect } from "react-native-svg";

type Shape = ["p", string] | ["c", number, number, number] | ["r", number, number, number, number, number];

const ICONS = {
  home: [["p", "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"], ["p", "M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"]],
  getCover: [["p", "M3 7V5a2 2 0 0 1 2-2h2"], ["p", "M17 3h2a2 2 0 0 1 2 2v2"], ["p", "M21 17v2a2 2 0 0 1-2 2h-2"], ["p", "M7 21H5a2 2 0 0 1-2-2v-2"], ["p", "M7 12h10"]],
  giveCover: [["p", "M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17"], ["p", "m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9"], ["p", "m2 16 6 6"], ["c", 16, 9, 2.9], ["c", 6, 5, 3]],
  submissions: [["p", "M6 5v11"], ["p", "M12 5v6"], ["p", "M18 5v14"]],
  history: [["p", "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"], ["p", "M3 3v5h5"], ["p", "M12 7v5l4 2"]],
  vinReports: [["p", "M4.268 21a2 2 0 0 0 1.727 1H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3"], ["p", "M14 2v4a2 2 0 0 0 2 2h4"], ["p", "m9 18-1.5-1.5"], ["c", 5, 14, 3]],
  rewards: [["r", 3, 8, 18, 4, 1], ["p", "M12 8v13"], ["p", "M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"], ["p", "M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"]],
  more: [["p", "M4 12h16"], ["p", "M4 6h16"], ["p", "M4 18h16"]],
  help: [["c", 12, 12, 10], ["p", "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"], ["p", "M12 17h.01"]],
  chevron: [["p", "m9 18 6-6-6-6"]],
  back: [["p", "m15 18-6-6 6-6"]],
  clock: [["c", 12, 12, 10], ["p", "M12 6v6l4 2"]],
  search: [["c", 11, 11, 8], ["p", "m21 21-4.3-4.3"]],
  down: [["p", "m6 9 6 6 6-6"]],
  filter: [["p", "M3 6h18"], ["p", "M7 12h10"], ["p", "M10 18h4"]],
  bell: [["p", "M10.268 21a2 2 0 0 0 3.464 0"], ["p", "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"]],
  x: [["p", "M18 6 6 18"], ["p", "m6 6 12 12"]],
  bookmark: [["p", "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"]],
  up: [["p", "M12 19V5M5 12l7-7 7 7"]],
  downArrow: [["p", "M12 5v14M19 12l-7 7-7-7"]],
  check: [["p", "M20 6 9 17l-5-5"]],
  key: [["c", 8, 15, 4], ["p", "m10.85 12.15 8.65-8.65M18 5l2 2M15 8l2 2"]],
  plus: [["p", "M5 12h14"], ["p", "M12 5v14"]],
  zap: [["p", "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"]],
  camera: [["p", "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"], ["c", 12, 13, 3]],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

export function NavIcon({ name, size = 15, color, fill = "none" }: { name: IconName; size?: number; color: string; fill?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      {(ICONS[name] as Shape[]).map((s, i) =>
        s[0] === "p" ? (
          <Path key={i} d={s[1]} />
        ) : s[0] === "c" ? (
          <Circle key={i} cx={s[1]} cy={s[2]} r={s[3]} />
        ) : (
          <Rect key={i} x={s[1]} y={s[2]} width={s[3]} height={s[4]} rx={s[5]} />
        ),
      )}
    </Svg>
  );
}
