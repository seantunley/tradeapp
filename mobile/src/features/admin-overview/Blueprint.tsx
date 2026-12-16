import React from "react";
import Svg, { Circle, G, Path } from "react-native-svg";

// Decorative side elevation. No remote artwork, animation or vehicle data.
export function Blueprint({ ink }: { ink: string }) {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 520 180" fill="none">
      <G stroke={ink} strokeWidth={0.7} opacity={0.12}>
        {Array.from({ length: 22 }, (_, i) => <Path key={i} d={`M${i * 24} 0v180`} />)}
        {Array.from({ length: 8 }, (_, i) => <Path key={i} d={`M0 ${i * 24}h520`} />)}
      </G>
      <G stroke={ink} strokeWidth={0.8} opacity={0.5}>
        <Path d="M34 151H490M121 71V171M395 71V171M121 164H395M126 161l-5 3 5 3M390 161l5 3-5 3M175 33H478M465 33V151" />
        <Path strokeDasharray="4 6" d="M10 117H504M270 15V160" />
      </G>
      <G stroke={ink} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round">
        <Path d="M81 136l-44-6-5-9 5-21 12-9q21-13 111-22l57-25q23-10 58-10 49 0 80 13l43 20 54 5 5 7-3 13 12 19-6 16-26 7a40 40 0 1 0-78 2l-196 2a40 40 0 1 0-79-2Z" />
        <Path d="M175 70q51-28 84-30 53-4 88 10l31 16-87-1-116 5ZM276 40l-12 26m19-26-11 26m55-22 15 21M165 83l140-6 85-7m-206 7-12 15 8 36 111-1 19-27-4-34M39 100l25-3 27-16-30 8-15 5m-11 21 23-6-7 11H34m397-39 26-2-4 11-16-2-6-7Z" />
        <Path strokeWidth={0.9} d="M160 132l162-2 35-11m-174 6 143-27 44-15m-218 5 22-14 78-5m39 14h10m135 38 28-7M59 127q-2-23 16-36m282-42 49 14 37 4 10 5M182 70l14-9 12 1-2 8-18 3Z" />
        {[121, 395].map(x => (
          <G key={x} transform={`translate(${x} 117)`}>
            <Circle r={34} /><Circle r={27} /><Circle r={23} strokeWidth={0.8} /><Circle r={6} />
            {Array.from({ length: 10 }, (_, i) => (
              <Path key={i} d="M-2-6-7-22 0-23 2-6" transform={`rotate(${i * 36})`} strokeWidth={0.9} />
            ))}
          </G>
        ))}
      </G>
    </Svg>
  );
}
