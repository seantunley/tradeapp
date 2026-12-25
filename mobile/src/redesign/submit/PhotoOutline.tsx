/** The view each Submit photo asks for, drawn as an outline in its empty space on a computer (#1545). The side and front
 * views follow the body type chosen on step 1. Decoration only: the space's own label says which photo it is. */
import React from "react";
import Svg, { Circle, Ellipse, G, Path } from "react-native-svg";

import type { PhotoKey } from "@/src/features/submit/options";

type Side = { d: string; wheels: [number, number]; sill: string };
/** Side views, facing right, as the driver's side is seen from outside the car. */
const SIDES: Record<string, Side> = {
  Bakkie: { wheels: [47, 199], sill: "M66 84h114M218 84h34v-24q0-8-10-10l-46-7-30-26q-4-3-10-3H98q-6 0-8 5l-9 27H14v38h14",
    d: "M97 21h30v24H89zM134 21h18q4 0 7 3l24 21h-49zM81 46h115M130 46v38" },
  SUV: { wheels: [49, 201], sill: "M68 84h114M220 84h32V66q0-10-12-13l-46-8-31-27q-5-4-13-4H54q-9 0-13 7L26 45q-10 3-10 10v29h14",
    d: "M46 44l10-19q2-4 7-4h30v23zM100 21h34v23h-34zM141 21h9q5 0 9 3l22 20h-40zM38 51h154M97 51v33M138 51v33" },
  Sedan: { wheels: [49, 203], sill: "M68 84h116M222 84h30V70q0-10-13-12l-45-8-32-21q-6-4-15-4H92q-8 0-14 5L52 50l-26 5q-10 2-10 10v19h14",
    d: "M68 50l17-14q4-3 10-3h20v17zM122 33h23q6 0 11 3l21 14h-55zM54 56h142M118 56v28" },
  Hatchback: { wheels: [55, 199], sill: "M74 84h106M218 84h28V70q0-10-13-12l-40-8-31-24q-6-4-15-4H66q-10 0-16 8L36 50q-8 4-8 12v22h8",
    d: "M50 49l11-14q3-4 9-4h40v18zM118 31h27q6 0 11 3l20 15h-58zM42 56h152M114 56v28" },
};
const TALL_FRONT = "M94 58l13-36q2-6 9-6h38q7 0 9 6l13 36M72 68q0-9 22-9h82q22 0 22 9v40H72zM80 108v12h20v-12M170 108v12h20v-12";
const LOW_FRONT = "M94 66l15-30q3-6 10-6h32q7 0 10 6l15 30M70 78q0-11 24-12h82q24 1 24 12v30H70zM78 108v11h20v-11M172 108v11h20v-11";
const tall = (body?: string | null) => body !== "Sedan" && body !== "Hatchback";

function lines(slot: PhotoKey, body?: string | null): React.ReactNode {
  const high = tall(body);
  if (slot === "driver_side" || slot === "passenger_side") {
    const side = SIDES[body ?? ""] ?? SIDES.SUV;
    return (
      <G transform={slot === "passenger_side" ? "translate(270 14) scale(-1 1)" : "translate(0 14)"}>
        <Path d={side.sill} /><Path d={side.d} />
        {side.wheels.map((x) => <G key={x}><Circle cx={x} cy={84} r={18} /><Circle cx={x} cy={84} r={8} /></G>)}
      </G>
    );
  }
  if (slot === "front") {
    return <><Path d={high ? TALL_FRONT : LOW_FRONT} />
      <Path d={high ? "M106 73h58v16h-58zM80 72h17v10H80zM173 72h17v10h-17zM88 98h94M94 50l-13-2v8M176 50l13-2v8" : "M106 82h58v12h-58zM78 80l18 3v7l-18-2zM192 80l-18 3v7l18-2zM88 100h94M94 60l-13-2v7M176 60l13-2v7"} /></>;
  }
  if (slot === "rear") {
    return <><Path d={high ? TALL_FRONT : LOW_FRONT} />
      <Path d={high ? "M109 51l8-25h36l8 25zM80 68h10v20H80zM180 68h10v20h-10zM113 78h44v13h-44zM86 99h98" : "M110 60l9-20h32l9 20zM78 78h18v9H78zM174 78h18v9h-18zM114 84h42v12h-42zM88 102h94"} /></>;
  }
  if (slot === "interior") {
    return <><Path d="M22 58q56-22 113-22t113 22M22 58v18q58-16 113-16t113 16V58M150 44h44v26l-44-6zM204 52l30 6v10l-30-6z" />
      <Circle cx={92} cy={82} r={36} /><Circle cx={92} cy={82} r={11} />
      <Path d="M57 77l24 2M103 79l24-2M92 93v25M158 74v44M190 78v40" /></>;
  }
  return <><Path d="M44 70l54-14 68 5-38 14zM98 56l31-27q4-3 10-3h41l-14 35M180 26h26q6 0 10 4l19 27M44 70l-4 6 2 26 80 14 6-41M128 75l38-14 69-4 7 6 1 28-10 2M154 111l52-10M122 116l5-1" />
    <Path d="M176 55l11-23h16l17 21zM50 78l14 3v8l-14-3zM106 88l16 3v9l-16-3zM69 84l31 6v10l-31-6z" />
    <Ellipse cx={140} cy={107} rx={12} ry={17} /><Ellipse cx={219} cy={94} rx={10} ry={15} /></>;
}

export function PhotoOutline({ slot, body, width = "70%" }: { slot: PhotoKey; body?: string | null; width?: number | `${number}%` }) {
  return (
    <Svg viewBox="0 0 270 130" width={width} style={{ aspectRatio: 270 / 130 }} aria-hidden testID={`photo-outline-${slot}`}
      fill="none" stroke="#8FA0B3" strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round">
      {lines(slot, body)}
    </Svg>
  );
}
