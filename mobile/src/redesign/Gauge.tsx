/**
 * A half dial with colour bands below, near and above trade, dots for covers, a reference tick and a needle.
 * The needle sweeps
 * in once when the gauge first shows and moves to a new amount after that; with reduced motion it simply sits there.
 * Every figure comes from the caller (the backend): the gauge draws, it never values a car.
 */
import React, { useEffect, useId, useRef, useState } from "react";
import { Text, View } from "react-native";
import Svg, { Circle, Defs, Ellipse, G, LinearGradient, Path, RadialGradient, Stop, Text as SvgText } from "react-native-svg";

import { body, heading, TYPE } from "./fonts";
import { C } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

const rand = (n: number) => `R ${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")}`;
const kRand = (v: number) => `${Math.round(v / 1000)}k`;
export const gaugeCaption = (v: number, lo: number, hi: number) =>
  v < lo ? "Below the trade value" : v > hi ? "Above the trade value" : "Close to the trade value";

type Props = {
  min: number;
  max: number;
  /** The trade range: the green band. */
  lo: number;
  hi: number;
  /** The TransUnion trade value: a white tick. */
  val?: number;
  /** The retail value: an amber tick. */
  retail?: number;
  /** Covers: a sand dot each. */
  dots?: number[];
  /** Where the needle points. */
  amount: number;
  title: string;
  caption: string;
  /** In a form beside the cover field: bigger scale labels, no title or amount under it. */
  compact?: boolean;
  /** Compares a cover with the trade value under a small dial. */
  coverComparison?: { estimated: boolean; hasAmount?: boolean; hasReference?: boolean; dialOnly?: boolean };
  width?: number;
};

const cx = 130, cy = 132, r = 100;
const BAND_INNER = 80, BAND_OUTER = 111;
const finishes = {
  red: { edge: "#54151A", body: "#DD343D", light: "#FF9B97" },
  green: { edge: "#184F31", body: "#55CF74", light: "#C4FFA6" },
  amber: { edge: "#75400C", body: "#EE9D30", light: "#FFE3A0" },
  neutral: { edge: "#212A33", body: "#46525D", light: "#87929D" },
} as const;
const SWEEP_MS = 1100;
const easeOut = (x: number) => 1 - Math.pow(1 - x, 4); // close to the prototype's cubic-bezier(.16,1,.3,1)

export function Gauge({ min, max, lo, hi, val, retail, dots = [], amount, title, caption, compact, width = 320, coverComparison }: Props) {
  const t = (v: number) => Math.max(0, Math.min(1, (v - min) / (max - min || 1)));
  const pt = (v: number, rad: number) => { const a = Math.PI * t(v); return [cx - rad * Math.cos(a), cy - rad * Math.sin(a)] as const; };
  const arc = (v1: number, v2: number, rad: number) => { const [x1, y1] = pt(v1, rad), [x2, y2] = pt(v2, rad); return `M${x1} ${y1} A${rad} ${rad} 0 0 1 ${x2} ${y2}`; };
  const bandPath = (v1: number, v2: number) => {
    const [x1, y1] = pt(v1, BAND_INNER), [x2, y2] = pt(v2, BAND_INNER);
    return `${arc(v1, v2, BAND_OUTER)} L${x2} ${y2} A${BAND_INNER} ${BAND_INNER} 0 0 0 ${x1} ${y1} Z`;
  };
  const seg = (v: number, r1: number, r2: number) => { const [x1, y1] = pt(v, r1), [x2, y2] = pt(v, r2); return `M${x1} ${y1} L${x2} ${y2}`; };
  const target = -90 + 180 * t(amount);
  const atReference = coverComparison?.hasAmount === false;

  // The needle's angle: from -90 (pointing left) to the amount, once, then to each new amount.
  // With reduced motion it simply points at the amount.
  const reduce = useReduceMotion();
  const [swept, setDeg] = useState(atReference ? target : -90);
  const from = useRef(swept);
  const gradient = useId().replace(/[^\w-]/g, "");
  useEffect(() => {
    if (reduce || atReference || typeof requestAnimationFrame === "undefined") {
      from.current = target;
      return;
    }
    let raf = 0;
    const start = from.current, t0 = Date.now();
    const step = () => {
      const p = Math.min(1, (Date.now() - t0) / SWEEP_MS);
      const d = start + (target - start) * easeOut(p);
      from.current = d;
      setDeg(d);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, reduce, atReference]);
  const deg = reduce || atReference || typeof requestAnimationFrame === "undefined" ? target : swept;
  const zones = [
    { from: min, to: lo, finish: "red" },
    { from: lo, to: hi, finish: "green" },
    { from: hi, to: max, finish: "amber" },
  ] as const;
  const finish = (
    <Defs>
      {Object.entries(finishes).map(([name, paint]) => (
        <RadialGradient key={name} id={`${gradient}-${name}`} cx={cx} cy={cy} rx={BAND_OUTER} ry={BAND_OUTER} gradientUnits="userSpaceOnUse">
          <Stop offset={BAND_INNER / BAND_OUTER} stopColor={paint.edge} />
          <Stop offset="81%" stopColor={paint.body} />
          <Stop offset="94%" stopColor={paint.light} />
          <Stop offset="100%" stopColor={paint.body} />
        </RadialGradient>
      ))}
      <LinearGradient id={`${gradient}-case`} x1="0%" y1="0%" x2="30%" y2="100%">
        <Stop offset="0%" stopColor="#DAE2E8" />
        <Stop offset="22%" stopColor="#657480" />
        <Stop offset="57%" stopColor="#242D37" />
        <Stop offset="96%" stopColor="#465663" />
        <Stop offset="100%" stopColor="#16202A" />
      </LinearGradient>
      <RadialGradient id={`${gradient}-face`} cx="47%" cy="73%" rx="56%" ry="85%">
        <Stop offset="0%" stopColor="#425567" />
        <Stop offset="55%" stopColor="#243340" />
        <Stop offset="100%" stopColor="#0A0F15" />
      </RadialGradient>
      <LinearGradient id={`${gradient}-hub`} x1="0%" y1="0%" x2="0%" y2="100%">
        <Stop offset="0%" stopColor="#FFFFFF" />
        <Stop offset="32%" stopColor="#A9B8C3" />
        <Stop offset="68%" stopColor="#333D47" />
        <Stop offset="100%" stopColor="#8494A0" />
      </LinearGradient>
    </Defs>
  );
  const housing = `${arc(min, max, 119)} L249 139 Q249 150 236 150 H24 Q11 150 11 139 Z`;
  const needle = `M${cx - 6} ${cy + 6} L${cx - 2} ${cy - r + 16} L${cx} ${cy - r + 9} L${cx + 6} ${cy + 6} Z`;
  const dial = (known: boolean) => (
    <>
      <Ellipse cx={cx} cy={151} rx={116} ry={6} fill="#06080A" opacity={0.65} />
      <Path d={housing} fill="#070A10" transform="translate(0 5)" />
      <Path d={housing} fill={`url(#${gradient}-case)`} stroke="#111A22" strokeWidth={2} />
      <Path d={arc(min, max, 116)} fill="none" stroke="#CBD8E1" strokeOpacity={0.65} strokeWidth={1.4} />
      <Path d={`${arc(min, max, 85)} L215 132 Q215 142 205 142 H55 Q45 142 45 132 Z`}
        fill={`url(#${gradient}-face)`} stroke="#101922" strokeWidth={3} />
      <Path d={bandPath(min, max)} fill="#111820" transform="translate(0 6)" />
      {(known ? zones : [{ from: min, to: max, finish: "neutral" } as const]).filter(zone => t(zone.to) > t(zone.from)).map(zone => (
        <Path key={zone.finish} d={bandPath(zone.from, zone.to)} fill={`url(#${gradient}-${zone.finish})`}
          stroke={finishes[zone.finish].edge} strokeWidth={1.5} />
      ))}
      <Path d={arc(min, max, BAND_OUTER - 2)} fill="none" stroke={C.white} strokeOpacity={0.5} strokeWidth={1.6} />
      <Path d={arc(min, max, BAND_INNER - 3)} fill="none" stroke="#080D13" strokeWidth={3.5} />
      {Array.from({ length: 13 }, (_, i) => {
        const value = min + (max - min) * i / 12;
        const major = i % 3 === 0;
        return <Path key={i} d={seg(value, major ? 67 : 72, 76)} stroke={major ? "#CFDCE5" : "#8B9BA9"} strokeWidth={major ? 2 : 1.4} />;
      })}
      {known && val != null ? <Path d={seg(val, 76, 114)} stroke={C.void} strokeWidth={5} /> : null}
      {known && val != null ? <Path d={seg(val, 76, 114)} stroke={C.white} strokeWidth={2.6} /> : null}
      {known && retail != null ? <Path d={seg(retail, 76, 114)} stroke={C.void} strokeWidth={5} /> : null}
      {known && retail != null ? <Path d={seg(retail, 76, 114)} stroke={C.amber} strokeWidth={2.6} /> : null}
    </>
  );
  const pointer = (
    <>
      <G transform={`rotate(${deg} ${cx} ${cy})`}>
        <Path d={needle} fill="#03060B" opacity={0.75} transform="translate(3 4)" />
        <Path d={needle} fill={C.white} stroke="#8FA3AF" strokeWidth={1.2} />
        <Path d={`M${cx} ${cy - r + 9} L${cx + 6} ${cy + 6} H${cx} Z`} fill="#7B97AC" />
      </G>
      <Circle cx={cx} cy={cy + 3} r={13} fill="#0A0F16" />
      <Circle cx={cx} cy={cy} r={11} fill={`url(#${gradient}-hub)`} stroke={C.white} strokeWidth={1.6} />
      <Circle cx={cx} cy={cy} r={5} fill="#273543" stroke="#71828F" strokeWidth={1} />
    </>
  );

  // The submission panel has its own amount and comparison text. Draw a slim
  // instrument with a neutral scale and no needle until both figures are known.
  if (coverComparison?.dialOnly) {
    const ready = coverComparison.hasAmount && coverComparison.hasReference;
    return <View style={{ width: "100%", maxWidth: width }} testID="cover-comparison-gauge">
      <Svg viewBox="4 7 252 138" width="100%" style={{ aspectRatio: 252 / 138 }} aria-hidden>
        {finish}
        <Path d={arc(min, max, 117)} stroke={`url(#${gradient}-case)`} strokeWidth={7} fill="none" />
        <Path d={arc(min, max, 106)} stroke="#424851" strokeWidth={12} fill="none" />
        {ready && zones.map(zone => <Path key={zone.finish} d={arc(zone.from, zone.to, 106)}
          stroke={finishes[zone.finish].body} strokeWidth={11} fill="none" />)}
        {Array.from({ length: 41 }, (_, i) => <Path key={i} d={seg(min + (max - min) * i / 40, i % 5 ? 92 : 84, 99)}
          stroke="#E9ECEF" strokeWidth={i % 5 ? 1 : 2} />)}
        {ready ? <G transform={`rotate(${deg} ${cx} ${cy})`}>
          <Path d="M125 132 L130 23 L135 132 Z" fill="#F6F8FA" />
          <Circle cx={cx} cy={cy} r={11} fill={`url(#${gradient}-hub)`} stroke="#E4E4E4" strokeWidth={1.2} />
        </G> : null}
      </Svg>
    </View>;
  }
  if (coverComparison) {
    const hasAmount = coverComparison.hasAmount !== false;
    const known = coverComparison.hasReference !== false;
    const color = !hasAmount ? C.sand : amount < lo ? C.red : amount > hi ? C.amber : C.green;
    return (
      <View style={{ width: "100%", maxWidth: width, alignItems: "center" }} testID="cover-comparison-gauge">
        <Svg viewBox="4 8 252 151" width="100%" style={{ aspectRatio: 252 / 151 }} aria-hidden>
          {finish}
          {dial(known)}
          {pointer}
        </Svg>
        <Text style={[body(700), { color, fontSize: 19, lineHeight: 23, fontVariant: ["tabular-nums"] }]}>{caption}</Text>
        <Text style={[body(400), { color: C.paper, fontSize: 11, lineHeight: 15 }]}>
          {coverComparison.estimated ? "vs estimated trade value" : "vs trade value"}
        </Text>
      </View>
    );
  }

  const lbl = (v: number, rad: number) => {
    const [x, y] = pt(v, rad), a = t(v);
    return <SvgText key={`l${v}`} x={x} y={y} fill={C.green} fontSize={compact ? 16 : 11} fontFamily={body(600).fontFamily as string} fontWeight={body(600).fontWeight}
      textAnchor={a < 0.35 ? "end" : a > 0.65 ? "start" : "middle"}>{kRand(v)}</SvgText>;
  };
  const end = (x: number, v: number) => (
    <SvgText x={x} y={cy + 38} fill={C.sand} fontSize={compact ? 14 : 10} fontFamily={body(500).fontFamily as string} fontWeight={body(500).fontWeight} textAnchor="middle">{kRand(v)}</SvgText>
  );
  const label = `${title} ${rand(amount)}. Close to the trade value between ${rand(lo)} and ${rand(hi)}${val ? `, TransUnion trade ${rand(val)}` : ""}.`;

  return (
    <View style={{ width: "100%", maxWidth: width }} accessibilityRole="image" accessibilityLabel={label}>
      <Svg viewBox="0 -28 260 205" width="100%" style={{ aspectRatio: 260 / 205 }}>
        {finish}
        {dial(true)}
        {lbl(lo, r + 30)}{lbl(hi, r + 30)}
        {dots.map((v, i) => { const [x, y] = pt(v, 62); return <Circle key={`d${i}`} cx={x} cy={y} r={3.5} fill={C.sand} />; })}
        {end(cx - r, min)}{end(cx + r, max)}
        {pointer}
      </Svg>
      <View style={{ alignItems: "center", marginTop: compact ? 4 : -6 }}>
        {compact ? null : <Text style={[TYPE.textSm, { color: C.sand }]}>{title}</Text>}
        {compact ? null : <Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white }]}>{rand(amount)}</Text>}
        <Text style={[TYPE.textSm, { color: compact ? C.sand : C.white }]}>{caption}</Text>
      </View>
    </View>
  );
}
