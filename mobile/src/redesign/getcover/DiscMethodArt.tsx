import React, { memo, useId } from "react";
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from "react-native-svg";

export type DiscMethod = "phone" | "cam" | "wedge" | "upload";

/** Small, local illustrations for the desktop method picker. Keep the controls' accessible names on the buttons. */
export const DiscMethodArt = memo(function DiscMethodArt({ method }: { method: DiscMethod }) {
  const id = "disc" + useId().replace(/[^a-z0-9]/gi, "");
  const metal = `url(#${id}metal)`;
  const glass = `url(#${id}glass)`;
  const [light, mid, dark] = {
    phone: ["#b8ffdf", "#41cd99", "#0c443c"],
    cam: ["#c9edff", "#5aaaff", "#17254c"],
    wedge: ["#ffedc2", "#ffb351", "#b25414"],
    upload: ["#efddff", "#b190ff", "#483978"],
  }[method];
  return (
    <Svg width={68} height={52} viewBox="0 0 84 64" fill="none" aria-hidden>
      <Defs>
        <LinearGradient id={id + "metal"} x2="28%" y2="100%">
          <Stop offset="0" stopColor="#fff" /><Stop offset="0.35" stopColor="#b7c0cc" />
          <Stop offset="0.68" stopColor="#596370" /><Stop offset="1" stopColor="#bac6d3" />
        </LinearGradient>
        <LinearGradient id={id + "glass"} x2="50%" y2="100%">
          <Stop offset="0" stopColor={light} /><Stop offset="0.48" stopColor={mid} /><Stop offset="1" stopColor={dark} />
        </LinearGradient>
      </Defs>
      {method === "phone" && (
        <G transform="rotate(10 42 32)">
          <Rect x={26} y={3} width={33} height={57} rx={7} fill="#141d20" stroke={metal} strokeWidth={2} />
          <Rect x={29} y={6} width={27} height={51} rx={5} fill={glass} />
          <Path d="M29 32Q40 43 56 20V52Q56 57 51 57H34Q29 57 29 52Z" fill="#043831" opacity={0.68} />
          <Rect x={37} y={8} width={11} height={3} rx={1.5} fill="#0b1518" />
          <Circle cx={42.5} cy={32} r={7.5} fill="#0c483f" stroke={light} />
          <Path d="M38 30h9m-9 3h9m-7 3h5" stroke={light} strokeWidth={1.5} />
          <Path d="M37 22h-5v5m16-5h5v5M32 37v5h5m16-5v5h-5M37 54h11" stroke="white" strokeWidth={1.8} strokeLinecap="round" />
        </G>
      )}
      {method === "cam" && (
        <G strokeLinejoin="round">
          <Rect x={16} y={14} width={13} height={6} rx={2} fill={metal} />
          <Path d="M16 18H31L36 10H54L59 18H68Q74 18 74 24V47Q74 53 68 53H16Q10 53 10 47V24Q10 18 16 18Z" fill={metal} />
          <Rect x={11} y={26} width={62} height={25} rx={4} fill="#21252e" />
          <Rect x={13} y={23} width={12} height={27} rx={3} fill="#373d46" />
          <Path d="M38 15H52" stroke="#393e49" strokeWidth={3} />
          <Circle cx={45} cy={35} r={21} fill="#10161c" stroke={metal} strokeWidth={2} />
          <Circle cx={45} cy={35} r={16} fill="#121c31" stroke={glass} strokeWidth={2} />
          <Circle cx={45} cy={35} r={12} fill={glass} />
          <Circle cx={45} cy={35} r={7.5} fill="#0e172c" />
          <Circle cx={41} cy={30} r={3} fill="white" /><Circle cx={50} cy={40} r={2} fill={mid} />
          <Circle cx={69} cy={30} r={2} fill={light} />
        </G>
      )}
      {method === "wedge" && (
        <G>
          <Rect x={13} y={14} width={58} height={36} rx={4} fill="#121518" stroke="#616775" />
          <Path d="M20 20v24m8-24v24m4-24v24m13-24v24m4-24v24m11-24v24m5-24v24" stroke="#f2f5f8" strokeWidth={2} />
          <Path d="M24 20v24m14-24v24m16-24v24" stroke={metal} strokeWidth={5} />
          <Path d="M20 9H11Q7 9 7 13V22M64 9H73Q77 9 77 13V22M7 42V51Q7 55 11 55H20M77 42V51Q77 55 73 55H64"
            stroke={glass} strokeWidth={3.5} strokeLinecap="round" />
          <Path d="M6 32H78" stroke={mid} opacity={0.42} strokeWidth={8} />
          <Path d="M4 32H80" stroke={mid} strokeWidth={3} strokeLinecap="round" />
          <Path d="M8 32H76" stroke={light} />
        </G>
      )}
      {method === "upload" && (
        <G>
          <Rect x={12} y={11} width={54} height={39} rx={5} transform="rotate(-12 39 30)" fill="#4b4661" stroke={metal} strokeWidth={2} />
          <G transform="rotate(6 45 35)">
            <Rect x={17} y={13} width={56} height={42} rx={5} fill={metal} />
            <Rect x={20} y={16} width={50} height={34} rx={3} fill={glass} />
            <Circle cx={33} cy={26} r={5} fill="#fff6d6" />
            <Path d="M20 43L33 32L41 39L54 24L70 40V50H20Z" fill="#62529b" />
            <Path d="M20 49L34 40L42 45L58 33L70 43V50H20Z" fill="#312c5b" />
          </G>
          <Circle cx={67} cy={47} r={13} fill={mid} stroke="#271d42" strokeWidth={2} />
          <Path d="M67 54V40M61 46L67 40L73 46" stroke="#1c1238" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
        </G>
      )}
    </Svg>
  );
});
