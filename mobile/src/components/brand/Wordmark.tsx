/**
 * The TradeApp logo, drawn from the brand kit's vector masters (Option 1, 7 December 2026, #444):
 * 01-Vector/TradeApp-Primary-Transparent.svg and TradeApp-Light-Background.svg, so it is sharp at any size.
 * `onDark`: the white-and-lime emblem, a white TRADE, and a black APP in a white slanted badge.
 * `onLight`: the same emblem on a charcoal tile, a charcoal TRADE, and a white APP in a charcoal badge (the kit:
 * never the dark-background logo on white). The app icon and notification icon are unchanged.
 * `height` is the height of the letters and emblem; on light the tile adds a little around the emblem.
 */
import React from "react";
import Svg, { G, Path, Rect } from "react-native-svg";

const EMBLEM_TOP = "M446,238L495,281L495,284L440,329L436,331L438,309L329,309L276,397L276,379L274,379L196,421L260,313L260,311L155,311L202,264L443,263L446,238Z";
const EMBLEM_LIME = "M481,316L540,467L375,467L409,420L461,420L434,356L430,358L346,467L256,467L249,497L197,446L198,442L265,400L264,420L318,420L385,332L427,332L430,348L434,352L481,316Z";
const TRADE = "M588,278L756,278L756,280L735,316L676,316L632,421L585,421L629,317L572,316L588,278ZM772,278L889,278L911,283L923,292L928,303L928,317L912,354L893,371L876,378L862,380L889,421L838,421L799,364L806,344L862,344L868,342L875,336L879,327L879,321L873,315L802,315L758,421L711,421L765,289L772,278ZM1026,278L1065,278L1072,285L1097,420L964,420L995,384L1042,384L1030,323L941,421L891,421L1003,294L1014,283L1026,278ZM1158,278L1280,278L1296,281L1310,288L1320,304L1320,320L1301,370L1284,396L1257,414L1234,420L1100,421L1158,278ZM1352,278L1507,278L1476,314L1383,314L1376,333L1458,333L1428,367L1361,367L1354,382L1353,386L1458,386L1428,421L1293,421L1352,278ZM1191,314L1161,384L1232,384L1249,376L1256,367L1270,334L1271,324L1268,318L1259,314L1191,314Z";
const BADGE = "M1540 250H2120L2045 450H1465Z";
const APP = "M1588,278L1626,278L1635,287L1658,421L1609,421L1606,401L1531,401L1532,397L1560,367L1600,367L1593,324L1502,421L1452,421L1564,295L1575,284L1588,278ZM1720,278L1850,280L1867,289L1872,298L1873,310L1857,350L1835,370L1815,378L1801,380L1725,380L1708,421L1662,421L1720,278ZM1900,278L2017,278L2033,281L2043,286L2051,296L2051,318L2036,351L2026,362L2011,372L1981,380L1904,380L1887,421L1841,421L1900,278ZM1758,315L1751,316L1741,343L1807,343L1819,335L1823,326L1822,318L1816,315L1758,315ZM1933,315L1930,317L1921,343L1987,343L1997,337L2003,324L2002,318L1995,315L1933,315Z";

const LIME = "#B6FF00", CHARCOAL = "#101214", WHITE = "#FFFFFF", BLACK = "#000000";

/** The mark's bounds in the masters' coordinates: on dark the emblem and letters; on light the tile too. */
const BOX = { onDark: { x: 155, y: 238, w: 1965, h: 259 }, onLight: { x: 125, y: 213, w: 1995, h: 310 } } as const;
export const WORDMARK_ASPECT = BOX.onDark.w / BOX.onDark.h;

export function Wordmark({ height, tone = "onDark" }: { height: number; tone?: "onDark" | "onLight" }) {
  const box = BOX[tone];
  const scale = height / BOX.onDark.h; // the letters are the same height on both
  const light = tone === "onLight";
  return (
    <Svg width={box.w * scale} height={box.h * scale} viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} accessibilityLabel="TradeApp">
      {light ? <Rect x={125} y={213} width={435} height={310} rx={12} fill={CHARCOAL} /> : null}
      <G fillRule="evenodd">
        <Path fill={WHITE} d={EMBLEM_TOP} />
        <Path fill={LIME} d={EMBLEM_LIME} />
        <Path fill={light ? CHARCOAL : WHITE} d={TRADE} />
        <Path fill={light ? CHARCOAL : WHITE} d={BADGE} />
        <Path fill={light ? WHITE : BLACK} d={APP} />
      </G>
    </Svg>
  );
}
