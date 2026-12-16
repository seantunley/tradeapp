import React, { useId } from "react";
import Svg, { Circle, Defs, G, LinearGradient, Path, Stop } from "react-native-svg";
import { HOME } from "../tokens";

const car = "M13 57V46Q13 41 19 37L26 20Q28 14 35 14H69Q76 14 78 20L85 37Q91 41 91 46V57Q91 62 87 62V68Q87 71 84 71H78Q75 71 75 68V62H29V68Q29 71 26 71H20Q17 71 17 68V62Q13 62 13 57ZM19 37H85M19 37L12 32M85 37L92 32M24 48L33 50M71 50L80 48M45 53H59";

export function ActionArt({ name, size }: { name: keyof typeof HOME.actions; size: number }) {
  const id = "action" + useId().replace(/[^a-z0-9]/gi, "");
  const { icon } = HOME.actions[name];
  return <Svg width={size} height={size * 106 / 112} viewBox="0 0 112 106" fill="none" aria-hidden>
    <Defs>
      <LinearGradient id={id} x1="0%" x2="30%" y1="0%" y2="100%">
        <Stop offset="0" stopColor={icon[0]} /><Stop offset="35%" stopColor={icon[1]} />
        <Stop offset="70%" stopColor={icon[2]} /><Stop offset="1" stopColor={icon[3]} />
      </LinearGradient>
    </Defs>
    <G stroke={`url(#${id})`} strokeLinecap="round" strokeLinejoin="round" strokeWidth={4.8}>
      {name === "get" ? <>
        <Path d={car} transform="translate(0 7) scale(.97)" />
        <Circle cx={86} cy={74} r={19.5} fill={HOME.panel} /><Path d="M86 65V83M77 74H95" />
      </> : name === "give" ? <>
        <Path d={car} transform="translate(36 4) scale(.68)" strokeWidth={6.5} />
        <Path d="M7 64H22V92H7ZM22 68L30 64Q36 61 43 64L61 72Q69 78 61 83L43 77M65 78L91 65Q101 61 103 68Q104 72 99 75L69 94Q63 98 54 96L31 90H22" />
      </> : <>
        <Path d="M68 84H29Q21 84 21 76V20Q21 12 29 12H73Q81 12 81 20V47M36 31H66M36 45H56M36 59H46" />
        <Circle cx={73} cy={67} r={19} fill={HOME.panel} /><Path d="M87 81L101 95" />
      </>}
    </G>
  </Svg>;
}

const circumference = Math.PI * 160;

type Counted = { length: number };

/** Only the counts are drawn, so rows or bare totals will do. */
export function DealRing({ groups, deals, size }: { groups: { key: string; color: string; rows: Counted }[]; deals: Counted; size: number }) {
  const id = "dial" + useId().replace(/[^a-z0-9]/gi, "");
  const sections = groups.filter(g => g.rows.length);
  return <Svg aria-hidden viewBox="0 0 200 200" width={size} height={size}>
    <Defs>
      <LinearGradient id={id} x1="0%" y1="0%" x2="95%" y2="100%">
        {HOME.rim.map((color, i) =>
          <Stop key={color} offset={i / 6} stopColor={color} />)}
      </LinearGradient>
      <LinearGradient id={id + "face"} x1="0%" y1="0%" x2="75%" y2="100%">
        <Stop offset="0" stopColor={HOME.base} /><Stop offset="1" stopColor={HOME.face} />
      </LinearGradient>
    </Defs>
    <Circle cx={100} cy={100} r={98} stroke={`url(#${id})`} strokeWidth={4} fill={HOME.bezel} />
    <Circle cx={100} cy={100} r={80} stroke={HOME.groove} strokeWidth={18} fill="none" />
    {sections.map(({ key, color, rows }, i) => {
      const unit = circumference / deals.length;
      const start = sections.slice(0, i).reduce((sum, g) => sum + g.rows.length, 0) * unit;
      const gap = sections.length === 1 ? 0 : Math.min(4.5, unit * 0.25);
      const length = rows.length * unit - gap;
      return <Circle key={key} cx={100} cy={100} r={80} stroke={color} strokeWidth={18} fill="none"
        transform="rotate(-90 100 100)" strokeDasharray={[length, circumference]} strokeDashoffset={-start - gap / 2} />;
    })}
    <Circle cx={100} cy={100} r={66} fill={`url(#${id}face)`} stroke={HOME.outline} strokeWidth={1} />
  </Svg>;
}
