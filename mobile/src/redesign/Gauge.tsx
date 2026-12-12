/** Dealer cover instrument. Amounts, comparison text and reference ranges belong to the caller. */
import React, { useEffect, useId, useRef, useState } from "react";
import { Text, View } from "react-native";
import Svg, { Circle, Defs, G, LinearGradient, Path, RadialGradient, Stop, Text as SvgText } from "react-native-svg";

import { body, heading, TYPE } from "./fonts";
import { rand } from "./format";
import { C } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

export const gaugeCaption = (v: number, lo: number, hi: number) =>
  v < lo ? "Below the trade value" : v > hi ? "Above the trade value" : "Close to the trade value";

type Props = {
  min: number;
  max: number;
  /** The near-trade band on the cover distribution and entry form. */
  lo: number;
  hi: number;
  /** Trade reference, including a labelled estimate when applicable. */
  val?: number;
  /** The retail value: an amber tick. */
  retail?: number;
  /** Covers: a sand dot each. */
  dots?: number[];
  /** Where the needle points. */
  amount: number;
  title: string;
  caption: string;
  /** In the entry form, keep the hint and omit the duplicate title and amount. */
  compact?: boolean;
  /** Entry forms can have a reference before any cover has been typed. */
  hasAmount?: boolean;
  /** Compares the entered cover or open-cover average with trade. */
  coverComparison?: { estimated: boolean; hasAmount?: boolean; hasReference?: boolean };
  width?: number;
};

const cx = 200;
const cy = 202;
const mint = "#6EF5BE";
const ivory = "#F6F7F9";

// All marks, including the needle, use the same fraction of the semicircle.
function point(fraction: number, radius: number) {
  const angle = Math.PI * fraction;
  return { x: cx - radius * Math.cos(angle), y: cy - radius * Math.sin(angle) };
}

function tick(fraction: number, inner: number, outer: number) {
  const start = point(fraction, inner);
  const end = point(fraction, outer);
  return `M${start.x} ${start.y} L${end.x} ${end.y}`;
}

function arc(start: number, end: number, radius: number) {
  const a = point(start, radius);
  const b = point(end, radius);
  return `M${a.x} ${a.y} A${radius} ${radius} 0 0 1 ${b.x} ${b.y}`;
}

const rim = [
  "#393A3F", "#95979B", "#F6F5F2", "#919299", "#4C4D53",
  "#C1C2C7", "#FFFFFF", "#9C9EA2", "#4D4E52", "#BABBBF", "#47494C",
];
const machining = Array.from({ length: 11 }, (_, i) => arc(0, 1, 181 + i)).join(" ");

function Finish({ id }: { id: string }) {
  return (
    <Defs>
      <LinearGradient id={`${id}-rim`} x1="0%" y1="60%" x2="100%" y2="40%">
        {rim.map((color, i) => <Stop key={i} offset={i / (rim.length - 1)} stopColor={color} />)}
      </LinearGradient>
      <RadialGradient id={`${id}-face`} cx="46%" cy="38%" r="65%">
        <Stop offset="0%" stopColor="#303135" />
        <Stop offset="65%" stopColor="#17181B" />
        <Stop offset="100%" stopColor="#07080A" />
      </RadialGradient>
      <RadialGradient id={`${id}-light`} cx={cx} cy={cy} r={174} gradientUnits="userSpaceOnUse">
        <Stop offset="84%" stopColor="#12C384" stopOpacity={0} />
        <Stop offset="91%" stopColor="#29E99F" stopOpacity={0.25} />
        <Stop offset="96%" stopColor={mint} />
        <Stop offset="100%" stopColor="#087455" />
      </RadialGradient>
      <LinearGradient id={`${id}-hub`} x1="15%" y1="0%" x2="85%" y2="100%">
        <Stop offset="0%" stopColor="#52555C" />
        <Stop offset="30%" stopColor="#FEFEFD" />
        <Stop offset="55%" stopColor="#727479" />
        <Stop offset="78%" stopColor="#292B2F" />
        <Stop offset="100%" stopColor="#C4C7CA" />
      </LinearGradient>
    </Defs>
  );
}

function Housing({ id }: { id: string }) {
  return (
    <>
      <Path d="M6 218 V202 A194 194 0 0 1 394 202 V218 Z" fill="#050608" />
      <Path d="M7 215 V202 A193 193 0 0 1 393 202 V215 H379 V202 A179 179 0 0 0 21 202 V215 Z"
        fill={`url(#${id}-rim)`} stroke="#A9AAAF" strokeWidth={0.8} />
      <Path d={machining} fill="none" stroke="#15161A" strokeWidth={0.45} strokeOpacity={0.22} />
      <Path d={arc(0, 1, 192)} fill="none" stroke={ivory} strokeOpacity={0.6} />
      <Path d="M24 214 V202 A176 176 0 0 1 376 202 V214 Z" fill={`url(#${id}-face)`} />
      <Path d={arc(0, 1, 176)} fill="none" stroke="#343539" strokeWidth={1.5} />
    </>
  );
}

// Fewer labels at narrow widths. Round the divisions outwards, never the data.
export function dialScale(min: number, max: number, width: number, trade?: number) {
  const divisions = width >= 310 ? 10 : width >= 200 ? 6 : 4;
  // Centre on trade to the nearest R1 000 unless that would introduce negative prices.
  const centre = Math.round((trade ?? 0) / 1000) * 1000;
  const span = max > 2 * centre ? max : 2 * Math.max(centre - min, max - centre);
  const stride = Math.max(1000, Math.ceil(span / divisions / 1000) * 1000);
  const start = Math.max(0, centre - divisions * stride / 2);
  const fraction = (value: number) => Math.max(0, Math.min(1, (value - start) / (divisions * stride)));
  const labels = Array.from({ length: divisions + 1 }, (_, i) => `${(start + i * stride) / 1000}k`);
  return { fraction, labels };
}

function Graduations({ labels }: { labels: string[] }) {
  const divisions = labels.length - 1;
  const ticks = divisions * (divisions === 4 ? 10 : 5);
  const major = labels.map((_, i) => tick(i / divisions, 153, 173));
  const minor = Array.from({ length: ticks }, (_, i) => tick(i / ticks, 163, 172));
  const fontSize = divisions === 10 ? 14 : divisions === 6 ? 18 : 22;
  return (
    <>
      <Path d={minor.join(" ")} stroke="#DBDDE0" strokeWidth={1.4} />
      <Path d={major.join(" ")} stroke={ivory} strokeWidth={2.6} />
      {labels.map((label, i) => {
        const { x, y } = point(i / divisions, 131);
        const maxWidth = divisions === 10 ? 54 : divisions === 6 ? 64 : 70;
        const size = Math.min(fontSize, maxWidth / label.length);
        return (
          <SvgText key={label} x={x} y={y + size * 0.34} textAnchor="middle" fill={ivory}
            fontFamily={body(500).fontFamily as string} fontSize={size}>{label}</SvgText>
        );
      })}
    </>
  );
}

// Only this group re-renders on animation frames. Retarget from the current angle while typing.
function Needle({ target }: { target: number }) {
  const reduce = useReduceMotion();
  const [angle, setAngle] = useState(-90);
  const current = useRef(-90);
  useEffect(() => {
    if (reduce || typeof requestAnimationFrame === "undefined") {
      current.current = target;
      setAngle(target);
      return;
    }
    const start = current.current;
    if (start === target) return;
    const started = Date.now();
    let frame: number;
    const move = () => {
      const progress = Math.min(1, (Date.now() - started) / 850);
      current.current = target + (start - target) * (1 - progress) ** 4;
      setAngle(current.current);
      if (progress < 1) frame = requestAnimationFrame(move);
    };
    frame = requestAnimationFrame(move);
    return () => cancelAnimationFrame(frame);
  }, [reduce, target]);
  return (
    <G transform={`rotate(${reduce ? target : angle} 200 202)`}>
      <Path d="M197 207 L202 105 L206 105 L211 207 Z" fill="#000000" opacity={0.65} />
      <Path d="M194 202 L199 102 Q200 98 201 102 L206 202 Z" fill="#FFFFFF" stroke="#CACBD0" />
      <Path d="M200 102 L206 202 H200 Z" fill="#999CA2" />
    </G>
  );
}

function Pivot({ id }: { id: string }) {
  return (
    <>
      <Circle cx={cx} cy={cy + 1} r={20} fill="#060607" stroke="#34363B" />
      <Circle cx={cx} cy={cy} r={16.5} fill={`url(#${id}-hub)`} stroke="#FFFFFF" strokeWidth={1.3} />
      <Path d="M200 202 L189 191 Q192 188 196 187 Z M200 202 L211 213 Q207 217 202 217 Z" fill="#111318" opacity={0.38} />
      <Path d="M200 202 L212 192 Q215 196 215 201 Z M200 202 L185 205 Q187 209 190 213 Z" fill={ivory} opacity={0.55} />
    </>
  );
}

function Comparison({ caption, estimated, position }: { caption: string; estimated: boolean; position?: number }) {
  const x = position == null ? cx : position < 0.5 ? 245 : 155;
  const color = caption.startsWith("-") ? C.amber : caption === "—" ? ivory : mint;
  return (
    <>
      <SvgText x={x} y={148} fill={color} textAnchor="middle" fontFamily={body(700).fontFamily as string}
        fontSize={Math.min(27, 133 / caption.length)}>{caption}</SvgText>
      <SvgText x={x} y={174} fill="#E0E1E4" textAnchor="middle" fontFamily={body(500).fontFamily as string}
        fontSize={estimated ? 14 : 18}>{estimated ? "vs est. trade" : "vs trade"}</SvgText>
    </>
  );
}

export function Gauge({
  min, max, lo, hi, val, retail, dots = [], amount, title, caption, compact,
  width = 320, coverComparison, hasAmount = coverComparison?.hasAmount !== false,
}: Props) {
  const id = useId().replace(/[^\w-]/g, "");
  const known = coverComparison?.hasReference !== false && val != null && val > 0;
  const showNeedle = known && hasAmount;
  const { fraction, labels } = dialScale(Math.min(min, amount), Math.max(max, amount), width, val);
  const position = fraction(amount);
  const start = fraction(coverComparison && val != null ? val : lo);
  const end = coverComparison ? 1 : fraction(hi);
  const reference = coverComparison?.estimated ? "estimated trade value" : "trade value";
  const description = coverComparison
    ? `${title}. ${hasAmount ? rand(amount) + ", " + caption : "No amount"} vs ${reference}.`
    : `${title} ${hasAmount ? rand(amount) : ""}. ${caption}. Close to trade between ${rand(lo)} and ${rand(hi)}.`;

  return (
    <View style={{ width: "100%", maxWidth: width, alignItems: "center" }} accessibilityRole="image"
      accessibilityLabel={known ? description : "Trade value unavailable"}
      testID={coverComparison ? "cover-comparison-gauge" : undefined}>
      <Svg viewBox="0 0 400 226" width="100%" style={{ aspectRatio: 400 / 226 }} aria-hidden>
        <Finish id={id} />
        <Housing id={id} />
        {known && (
          <>
            {end > start && <Path d={arc(start, end, 161)} stroke={`url(#${id}-light)`} strokeWidth={26} fill="none" />}
            <Graduations labels={labels} />
            <Path d={tick(fraction(val), 148, 175)} stroke={ivory} strokeWidth={4} />
            {retail != null && retail > 0 && <Path d={tick(fraction(retail), 150, 175)} stroke="#FFBD6D" strokeWidth={4} />}
            {dots.map((value, i) => {
              const { x, y } = point(fraction(value), 157);
              return <Circle key={i} cx={x} cy={y} r={5} fill="#FFE2A7" stroke="#16171A" strokeWidth={1.5} />;
            })}
          </>
        )}
        {showNeedle && <Needle target={180 * position - 90} />}
        <Pivot id={id} />
        {coverComparison && <Comparison caption={showNeedle ? caption : "—"} estimated={coverComparison.estimated}
          position={showNeedle ? position : undefined} />}
      </Svg>
      {!coverComparison && (
        <>
          {!compact && <Text style={[TYPE.textSm, { color: C.sand }]}>{title}</Text>}
          {!compact && <Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white }]}>{rand(amount)}</Text>}
          <Text style={[TYPE.textSm, { color: compact ? C.sand : C.white }]}>{caption}</Text>
        </>
      )}
    </View>
  );
}
