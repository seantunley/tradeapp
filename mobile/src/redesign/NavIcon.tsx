/**
 * The interface icons, drawn from the Car Feed prototype's own symbols (docs/design/prototype-car-feed/index.html):
 * 24-unit line icons at a 1.75 stroke (`svg.i`). Phone tabs and glyphs use 22, desktop nav 16, small inline icons 16.
 * search, filter, bell, zap, up and downArrow have no prototype symbol and keep their earlier shapes; gallery (#619)
 * is drawn in the same line style.
 */
import React from "react";
import Svg, { Circle, Path, Rect } from "react-native-svg";

type Shape = ["p", string] | ["c", number, number, number] | ["r", number, number, number, number, number];

const ICONS = {
  home: [["p", "M3 11l9-7 9 7"], ["p", "M5 10v10h14V10"], ["p", "M10 20v-6h4v6"]],
  getCover: [["p", "M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3"], ["p", "M7 12h10"]],
  giveCover: [["p", "M3 14h4l3 2h5a2 2 0 000-4h-3"], ["p", "M7 14v6M3 20h4"], ["p", "M15 12l4.5-2.2a1.8 1.8 0 012 2.9L15 18H10"], ["c", 15, 5, 2.5]],
  submissions: [["p", "M8 6h12M8 12h12M8 18h12"], ["c", 4, 6, 0.6], ["c", 4, 12, 0.6], ["c", 4, 18, 0.6]],
  history: [["p", "M3 12a9 9 0 103-6.7L3 8"], ["p", "M3 3v5h5"], ["p", "M12 7v5l3 2"]],
  tradingDesk: [["r", 3, 5, 18, 14, 2], ["p", "M12 5v14M6 12h3M15 12h3M7.5 10.5v3M16.5 10.5v3"]],
  vinReports: [["p", "M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8z"], ["p", "M14 3v5h5"], ["c", 11, 14, 2.5], ["p", "M13 16l2.5 2.5"]],
  rewards: [["r", 3, 8, 18, 4, 1], ["p", "M5 12v8h14v-8M12 8v12"], ["p", "M12 8S10.5 4 8 4.5 7 8 12 8zM12 8s1.5-4 4-3.5S17 8 12 8z"]],
  more: [["p", "M4 7h16M4 12h16M4 17h16"]],
  help: [["c", 12, 12, 9], ["p", "M9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1.1-1.5 2.2"], ["p", "M12 17.2v.1"]],
  chevron: [["p", "M9 5l7 7-7 7"]],
  back: [["p", "M15 5l-7 7 7 7"]],
  chevUp: [["p", "M6 15l6-6 6 6"]],
  down: [["p", "M6 9l6 6 6-6"]],
  external: [["p", "M6 18L18 6M7 6h11v11"]],
  refresh: [["p", "M20 5v6h-6M4 19v-6h6M19.5 10a8 8 0 00-14-3M4.5 14a8 8 0 0014 3"]],
  proceed: [["p", "M3 12h18M14 5l7 7-7 7"]],
  clock: [["c", 12, 12, 9], ["p", "M12 7v5l3 2"]],
  x: [["p", "M6 6l12 12M18 6L6 18"]],
  plus: [["p", "M12 5v14M5 12h14"]],
  edit: [["p", "M12 20h9M16 4l4 4M4 20l4-1 12-12a2.8 2.8 0 00-4-4L4 15z"]],
  check: [["p", "M5 12.5l4.5 4.5L19 7.5"]],
  bookmark: [["p", "M7 4h10v16l-5-3.5L7 20z"]],
  info: [["c", 12, 12, 9], ["p", "M12 11v6M12 7.5v.1"]],
  skip: [["p", "M12 4v15M6 13l6 6 6-6"]],
  eye: [["p", "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"], ["c", 12, 12, 3]],
  key: [["c", 8, 15, 4], ["p", "M11 12l8-8M16 7l2 2M14 9l2 2"]],
  upload: [["p", "M12 16V4M7 9l5-5 5 5"], ["p", "M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"]],
  download: [["p", "M12 4v12M7 11l5 5 5-5"], ["p", "M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"]],
  type: [["r", 3, 6, 18, 12, 2], ["p", "M7 10h.01M11 10h.01M15 10h.01M7 14h10"]],
  phone: [["p", "M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a1 1 0 01-1 1A16 16 0 014 5a1 1 0 011-1z"]],
  chat: [["p", "M4 20l1.3-3.9A8 8 0 1112 20a8 8 0 01-3.9-1z"]],
  link: [["p", "M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"], ["p", "M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"]],
  camera: [["p", "M4 8h3l2-3h6l2 3h3a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1z"], ["c", 12, 13.5, 3.5]],
  gallery: [["r", 3, 4, 18, 16, 2], ["c", 9, 10, 1.75], ["p", "M21 16l-4.5-4.5L7 20"]],
  barcode: [["p", "M4 6v12M7 6v12M10 6v12M14 6v12M16.5 6v12M20 6v12"]],
  user: [["c", 12, 8, 4], ["p", "M4 21a8 8 0 0116 0"]],
  search: [["c", 11, 11, 8], ["p", "m21 21-4.3-4.3"]],
  filter: [["p", "M3 6h18"], ["p", "M7 12h10"], ["p", "M10 18h4"]],
  bell: [["p", "M10.268 21a2 2 0 0 0 3.464 0"], ["p", "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"]],
  up: [["p", "M12 19V5M5 12l7-7 7 7"]],
  share: [["c", 18, 5, 3], ["c", 6, 12, 3], ["c", 18, 19, 3], ["p", "M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"]],
  mail: [["r", 3, 5, 18, 14, 2], ["p", "M3 7l9 6 9-6"]],
  lock: [["r", 4, 11, 16, 10, 2], ["p", "M8 11V7a4 4 0 018 0v4"]],
  downArrow: [["p", "M12 5v14M19 12l-7 7-7-7"]],
  zap: [["p", "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"]],
  sort: [["p", "M7 4v16M3.5 16.5L7 20l3.5-3.5M17 20V4M13.5 7.5L17 4l3.5 3.5"]],
  pin: [["p", "M12 21s7-6.2 7-11.5A7 7 0 005 9.5C5 14.8 12 21 12 21z"], ["c", 12, 9.5, 2.5]],
  gauge: [["p", "M12 14l4-4M3.34 19a10 10 0 1117.32 0"]],
  gearbox: [["c", 5, 5, 2], ["c", 12, 5, 2], ["c", 19, 5, 2], ["c", 5, 19, 2], ["c", 12, 19, 2], ["p", "M5 7v10M12 7v10M19 7v5H5"]],
  fuel: [["p", "M4 20V5a1 1 0 011-1h7a1 1 0 011 1v15M3 20h11M6.5 7.5h4v3h-4zM13 12h2a1.5 1.5 0 011.5 1.5V16a1.5 1.5 0 003 0V9l-3-3"]],
  colour: [["p", "M12 3s6 6.5 6 11a6 6 0 01-12 0c0-4.5 6-11 6-11z"]],
  serviceBook: [["p", "M5 4.5A1.5 1.5 0 016.5 3H19v18H6.5A1.5 1.5 0 015 19.5zM5 18h14M9 7.5h6M9 11h6"]],
  wrench: [["p", "M14.7 6.3a4 4 0 005 5L12 19a2.1 2.1 0 01-3-3l7.7-7.7M14.7 6.3a4 4 0 015-1.3l-2.7 2.7"]],
  shield: [["p", "M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM9 12l2 2 4-4"]],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

export function NavIcon({ name, size = 15, color, fill = "none" }: { name: IconName; size?: number; color: string; fill?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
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
