/**
 * A half dial with colour bands below, near and above trade, dots for covers, a reference tick and a needle.
 * The needle sweeps
 * in once when the gauge first shows and moves to a new amount after that; with reduced motion it simply sits there.
 * Every figure comes from the caller (the backend): the gauge draws, it never values a car.
 */
import React, { useEffect, useId, useRef, useState } from "react";
import { Text, View } from "react-native";
import Svg, { Circle, Defs, G, LinearGradient, Path, Stop, Text as SvgText } from "react-native-svg";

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
  coverComparison?: { estimated: boolean; hasAmount?: boolean; hasReference?: boolean };
  width?: number;
};

const cx = 130, cy = 132, r = 100;
const SWEEP_MS = 1100;
const easeOut = (x: number) => 1 - Math.pow(1 - x, 4); // close to the prototype's cubic-bezier(.16,1,.3,1)

export function Gauge({ min, max, lo, hi, val, retail, dots = [], amount, title, caption, compact, width = 320, coverComparison }: Props) {
  const t = (v: number) => Math.max(0, Math.min(1, (v - min) / (max - min || 1)));
  const pt = (v: number, rad: number) => { const a = Math.PI * t(v); return [cx - rad * Math.cos(a), cy - rad * Math.sin(a)] as const; };
  const arc = (v1: number, v2: number, rad: number) => { const [x1, y1] = pt(v1, rad), [x2, y2] = pt(v2, rad); return `M${x1} ${y1} A${rad} ${rad} 0 0 1 ${x2} ${y2}`; };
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
      setDeg(target);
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
    { from: min, to: lo, color: C.red },
    { from: lo, to: hi, color: `url(#${gradient})` },
    { from: hi, to: max, color: C.amber },
  ];
  const band = (weight: number) => zones.filter(zone => t(zone.to) > t(zone.from)).map(zone => (
    <Path key={zone.color} d={arc(zone.from, zone.to, r)} fill="none" stroke={zone.color} strokeWidth={weight} />
  ));
  const mint = (
    <Defs>
      <LinearGradient id={gradient} x1="0%" y1="0%" x2="100%" y2="0%">
        <Stop offset="0%" stopColor={C.green} />
        <Stop offset="100%" stopColor="#B5F386" />
      </LinearGradient>
    </Defs>
  );

  if (coverComparison) {
    const hasAmount = coverComparison.hasAmount !== false;
    const known = coverComparison.hasReference !== false;
    const color = !hasAmount ? C.sand : amount < lo ? C.red : amount > hi ? C.amber : C.green;
    return (
      <View style={{ width: "100%", maxWidth: width, alignItems: "center" }} testID="cover-comparison-gauge">
        <Svg viewBox="11 14 238 130" width="100%" style={{ aspectRatio: 238 / 130 }} aria-hidden>
          {mint}
          <Path d={arc(min, max, r - 14)} fill={C.ink} stroke={C.mist} strokeWidth={2} />
          <Path d={arc(min, max, r)} fill="none" stroke={C.fog} strokeWidth={23} />
          {known ? band(23) : null}
          {known ? <Path d={arc(min, max, r + 8)} fill="none" stroke={C.white} strokeOpacity={0.28} strokeWidth={2} /> : null}
          {known && val != null ? <Path d={seg(val, r - 11, r + 12)} stroke={C.white} strokeWidth={3} /> : null}
          {known && retail != null ? <Path d={seg(retail, r - 12, r + 12)} stroke={C.void} strokeWidth={6} /> : null}
          {known && retail != null ? <Path d={seg(retail, r - 12, r + 12)} stroke={C.amber} strokeWidth={3} /> : null}
          <G transform={`rotate(${deg} ${cx} ${cy})`}>
            <Path d={`M${cx - 6} ${cy + 2} L${cx} ${cy - r + 14} L${cx + 6} ${cy + 2} Z`} fill={C.white} stroke={C.void} strokeWidth={2} />
          </G>
          <Circle cx={cx} cy={cy} r={8} fill={C.ink} stroke={C.white} strokeWidth={3} />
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
    return <SvgText key={`l${v}`} x={x} y={y} fill={C.green} fontSize={compact ? 16 : 11} fontFamily={body(600).fontFamily as string}
      textAnchor={a < 0.35 ? "end" : a > 0.65 ? "start" : "middle"}>{kRand(v)}</SvgText>;
  };
  const end = (x: number, v: number) => (
    <SvgText x={x} y={cy + 16} fill={C.fog} fontSize={compact ? 14 : 10} fontFamily={body(500).fontFamily as string} textAnchor="middle">{kRand(v)}</SvgText>
  );
  const label = `${title} ${rand(amount)}. Close to the trade value between ${rand(lo)} and ${rand(hi)}${val ? `, TransUnion trade ${rand(val)}` : ""}.`;

  return (
    <View style={{ width: "100%", maxWidth: width }} accessibilityRole="image" accessibilityLabel={label}>
      <Svg viewBox="0 -28 260 178" width="100%" style={{ aspectRatio: 260 / 178 }}>
        {mint}
        <Path d={`M${cx - r + 8} ${cy} A${r - 8} ${r - 8} 0 0 1 ${cx + r - 8} ${cy} Z`} fill="#16181D" stroke={C.mist} strokeWidth={1} />
        {Array.from({ length: 41 }, (_, i) => {
          const v = min + ((max - min) * i) / 40, major = i % 10 === 0;
          return <Path key={i} d={seg(v, r + 11, r + (major ? 21 : 16))} stroke={major ? C.sand : C.fog} strokeWidth={major ? 1.5 : 1} />;
        })}
        <Path d={arc(min, max, r)} fill="none" stroke={C.slate} strokeWidth={14} />
        {band(14)}
        <Path d={seg(lo, r - 9, r + 9)} stroke={C.void} strokeWidth={2} />
        <Path d={seg(hi, r - 9, r + 9)} stroke={C.void} strokeWidth={2} />
        {lbl(lo, r + 30)}{lbl(hi, r + 30)}
        {dots.map((v, i) => { const [x, y] = pt(v, r - 20); return <Circle key={`d${i}`} cx={x} cy={y} r={3.5} fill={C.sand} />; })}
        {val ? <Path d={`M${pt(val, r - 12).join(" ")} L${pt(val, r + 9).join(" ")}`} stroke={C.white} strokeWidth={2.5} strokeLinecap="round" /> : null}
        {retail != null ? <Path d={seg(retail, r - 12, r + 9)} stroke={C.amber} strokeWidth={2.5} /> : null}
        {end(cx - r, min)}{end(cx + r, max)}
        <G transform={`rotate(${deg} ${cx} ${cy})`}>
          <Path d={`M${cx - 4.5} ${cy} L${cx - 1} ${cy - r + 16} L${cx + 1} ${cy - r + 16} L${cx + 4.5} ${cy} L${cx + 2.5} ${cy + 7} L${cx - 2.5} ${cy + 7} Z`} fill={C.white} />
        </G>
        <Circle cx={cx} cy={cy} r={9} fill={C.void} stroke={C.white} strokeWidth={2} />
        <Circle cx={cx} cy={cy} r={3} fill={C.white} />
      </Svg>
      <View style={{ alignItems: "center", marginTop: compact ? 4 : -6 }}>
        {compact ? null : <Text style={[TYPE.textSm, { color: C.sand }]}>{title}</Text>}
        {compact ? null : <Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white }]}>{rand(amount)}</Text>}
        <Text style={[TYPE.textSm, { color: compact ? C.sand : C.white }]}>{caption}</Text>
      </View>
    </View>
  );
}
