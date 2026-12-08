/**
 * Body panels (#631, app.js panelMap, desktop.css `.dmg`): the car seen from above, front at the top; click a panel to
 * mark scratches, dents, a respray or a panel that needs replacing, and/or a paint-meter reading. The vector artwork
 * is separate from the real, focusable panel buttons. All existing panel IDs and their stored values are unchanged.
 */
import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, RadialGradient, Stop, Path, Rect, G, Text as SvgText } from "react-native-svg";

import { type MarkedPanel, PANEL_STATES, PANELS } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, heading, TYPE } from "../fonts";
import { C } from "../tokens";
import { useReduceMotion } from "../useReduceMotion";
import { Field, Row, Rows, Sec } from "../ui";
import { Box, Pill, PillRow } from "./controls";
import { digits } from "./model";

/**
 * Original top-view vehicle artwork. Each path sits within its own non-overlapping
 * rectangular touch target; the targets include the adjacent trim and wheel arches
 * so thin side panels are easy to tap. Left/right are from the vehicle's perspective.
 */
type PanelShape = { d: string; hit: [number, number, number, number]; glass?: boolean; label: [number, number] };
const GEO: Record<string, PanelShape> = {
  front_bumper: { d: "M43 48 Q43 24 61 20 Q120 9 179 20 Q197 24 197 48 Q180 42 170 48 Q120 37 70 48 Q60 42 43 48Z", hit: [36, 12, 168, 37], label: [120, 29] },
  bonnet: { d: "M70 50 Q120 39 170 50 L162 118 Q120 110 78 118Z", hit: [70, 49, 100, 71], label: [120, 83] },
  windscreen: { d: "M78 121 Q120 111 162 121 L170 157 Q120 147 70 157Z", hit: [70, 120, 100, 39], glass: true, label: [120, 139] },
  roof: { d: "M72 160 Q120 150 168 160 L163 247 Q120 256 77 247Z", hit: [70, 159, 100, 94], label: [120, 205] },
  rear_window: { d: "M77 250 Q120 259 163 250 L170 283 Q120 295 70 283Z", hit: [70, 253, 100, 34], glass: true, label: [120, 273] },
  boot: { d: "M70 287 Q120 299 170 287 L178 335 Q120 347 62 335Z", hit: [62, 287, 116, 50], label: [120, 313] },
  rear_bumper: { d: "M44 338 Q120 354 196 338 Q195 358 181 364 Q120 379 59 364 Q45 358 44 338Z", hit: [36, 337, 168, 35], label: [120, 355] },
  left_front_fender: { d: "M43 50 Q55 44 68 50 L76 118 L68 120 L40 120 Q36 97 39 71Z", hit: [18, 49, 52, 71], label: [54, 94] },
  left_front_door: { d: "M40 122 L67 122 L69 158 L74 202 L39 202 Q38 162 40 122Z", hit: [18, 120, 52, 84], label: [49, 177] },
  left_rear_door: { d: "M39 205 L74 205 L76 247 L68 283 L40 283Z", hit: [18, 204, 52, 83], label: [49, 238] },
  left_rear_quarter: { d: "M40 286 L68 286 L60 334 L43 336 Q36 310 40 286Z", hit: [18, 287, 44, 50], label: [49, 311] },
  right_front_fender: { d: "M197 50 Q185 44 172 50 L164 118 L172 120 L200 120 Q204 97 201 71Z", hit: [170, 49, 52, 71], label: [186, 94] },
  right_front_door: { d: "M200 122 L173 122 L171 158 L166 202 L201 202 Q202 162 200 122Z", hit: [170, 120, 52, 84], label: [191, 177] },
  right_rear_door: { d: "M201 205 L166 205 L164 247 L172 283 L200 283Z", hit: [170, 204, 52, 83], label: [191, 238] },
  right_rear_quarter: { d: "M200 286 L172 286 L180 334 L197 336 Q204 310 200 286Z", hit: [178, 287, 44, 50], label: [191, 311] },
};
const NONE = "No damage";
/** desktop.css `.pn.s-*` and `.legend i`. */
const FILL: Record<string, string> = { Scratches: C.dusk, Dents: C.amber, Resprayed: C.fog, "Needs replacing": C.red };
const MICRONS_MAX = 5000;
const SYMBOL: Record<string, string> = { Scratches: "S", Dents: "D", Resprayed: "P", "Needs replacing": "R" };

/** One-shot, eased selection wash; no continuous animation. The outline is
 * immediate, and only decorative lighting changes when motion is reduced. */
function SelectionGlow({ d }: { d: string }) {
  const reduce = useReduceMotion();
  const [amount, setAmount] = useState(0);
  useEffect(() => {
    if (reduce || typeof requestAnimationFrame === "undefined") return;
    const start = Date.now();
    let frame = 0;
    const step = () => {
      const t = Math.min(1, (Date.now() - start) / 180);
      setAmount(1 - Math.pow(1 - t, 3));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [reduce]);
  const opacity = reduce || typeof requestAnimationFrame === "undefined" ? 1 : 0.35 + 0.65 * amount;
  return (
    <G strokeLinejoin="round">
      <Path d={d} fill="none" stroke="#F3F7FC" strokeWidth={10} strokeOpacity={0.08 * opacity} />
      <Path d={d} fill="none" stroke="#E5F0FF" strokeWidth={6} strokeOpacity={0.22 * opacity} />
      <Path d={d} fill="#DCE9F5" fillOpacity={0.12 * opacity} stroke="#222A34" strokeWidth={3.2} strokeOpacity={0.85} />
      <Path d={d} fill="none" stroke="#FFFFFF" strokeWidth={1.75} />
    </G>
  );
}

function CarArtwork({ marks, selected, hovered, focused }: {
  marks: MarkedPanel[]; selected: string | null; hovered: string | null; focused: string | null;
}) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width="240" height="384" viewBox="0 0 240 384">
        <Defs>
          <RadialGradient id="panelShadow" cx="50%" cy="50%" rx="50%" ry="50%">
            <Stop offset="0%" stopColor="#000000" stopOpacity={0.46} />
            <Stop offset="76%" stopColor="#000000" stopOpacity={0.24} />
            <Stop offset="100%" stopColor="#000000" stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id="panelMetal" x1="0%" y1="0%" x2="100%" y2="0%">
            <Stop offset="0%" stopColor="#45505A" />
            <Stop offset="9%" stopColor="#8996A1" />
            <Stop offset="24%" stopColor="#D4DCE3" />
            <Stop offset="37%" stopColor="#F5F8FA" />
            <Stop offset="51%" stopColor="#CCD5DC" />
            <Stop offset="71%" stopColor="#B1BCC6" />
            <Stop offset="85%" stopColor="#E7EEF3" />
            <Stop offset="94%" stopColor="#A0ADB8" />
            <Stop offset="100%" stopColor="#55626D" />
          </LinearGradient>
          <LinearGradient id="panelLeftFlank" x1="0%" y1="0%" x2="100%" y2="0%">
            <Stop offset="0%" stopColor="#58646E" />
            <Stop offset="20%" stopColor="#8897A3" />
            <Stop offset="43%" stopColor="#E0E7ED" />
            <Stop offset="58%" stopColor="#F1F5F8" />
            <Stop offset="84%" stopColor="#B4C0CA" />
            <Stop offset="100%" stopColor="#65727D" />
          </LinearGradient>
          <LinearGradient id="panelRightFlank" x1="100%" y1="0%" x2="0%" y2="0%">
            <Stop offset="0%" stopColor="#424E59" />
            <Stop offset="25%" stopColor="#71808D" />
            <Stop offset="48%" stopColor="#CED7DF" />
            <Stop offset="65%" stopColor="#E7EDF2" />
            <Stop offset="100%" stopColor="#64727E" />
          </LinearGradient>
          <LinearGradient id="panelBumper" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#64717D" />
            <Stop offset="25%" stopColor="#EDF2F6" />
            <Stop offset="58%" stopColor="#BAC6CF" />
            <Stop offset="100%" stopColor="#56626E" />
          </LinearGradient>
          <LinearGradient id="panelGlass" x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop offset="0%" stopColor="#17242F" />
            <Stop offset="25%" stopColor="#557286" />
            <Stop offset="34%" stopColor="#91AABC" />
            <Stop offset="38%" stopColor="#6A8497" />
            <Stop offset="55%" stopColor="#344A5A" />
            <Stop offset="100%" stopColor="#101A23" />
          </LinearGradient>
          <LinearGradient id="panelReflection" x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop offset="0%" stopColor="#FFFFFF" stopOpacity={0.72} />
            <Stop offset="50%" stopColor="#EDF6FF" stopOpacity={0.23} />
            <Stop offset="100%" stopColor="#EDF6FF" stopOpacity={0} />
          </LinearGradient>
          <LinearGradient id="panelHeadlamp" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#F7FCFF" />
            <Stop offset="35%" stopColor="#AFD7EA" />
            <Stop offset="65%" stopColor="#426078" />
            <Stop offset="100%" stopColor="#D9F2FF" />
          </LinearGradient>
          <LinearGradient id="panelTailLamp" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#FF9A91" />
            <Stop offset="38%" stopColor="#CC4146" />
            <Stop offset="100%" stopColor="#581E29" />
          </LinearGradient>
          <LinearGradient id="panelTrim" x1="0%" y1="0%" x2="100%" y2="0%">
            <Stop offset="0%" stopColor="#343B44" />
            <Stop offset="50%" stopColor="#171D24" />
            <Stop offset="100%" stopColor="#343B44" />
          </LinearGradient>
        </Defs>
        {/* Soft contact shadow without a blur filter or remote image. */}
        <Rect x={18} y={8} width={204} height={368} rx={70} fill="url(#panelShadow)" />
        {/* Tyres and tread sit behind the body, not inside the panel hit regions. */}
        {[[28, 61], [190, 61], [28, 278], [190, 278]].map(([x, y]) => (
          <G key={`${x}-${y}`}>
            <Rect x={x} y={y} width={22} height={48} rx={7} fill="#101318" stroke="#66717D" strokeWidth={1.2} />
            <Path d={`M${x + 5} ${y + 5}v38 M${x + 10} ${y + 5}v38 M${x + 15} ${y + 5}v38`} stroke="#343C45" strokeWidth={1.1} />
            {Array.from({ length: 7 }, (_, i) => <Path key={i} d={`M${x + 2} ${y + 6 + i * 6}l5 2 M${x + 15} ${y + 8 + i * 6}l5 -2`} stroke="#49515A" strokeWidth={0.75} />)}
          </G>
        ))}
        <Path d="M43 48 Q43 24 61 20 Q120 9 179 20 Q197 24 197 48 Q208 71 202 119 L201 204 L200 285 Q205 318 196 338 Q195 358 181 364 Q120 379 59 364 Q45 358 44 338 Q35 318 40 285 L39 204 L38 119 Q32 71 43 48Z" fill="url(#panelTrim)" stroke="#76818B" strokeWidth={1.5} />
        {PANELS.map(([id]) => {
          const shape = GEO[id];
          const mark = marks.find((p) => p.panel === id);
          const colour = mark?.state ? FILL[mark.state] : undefined;
          const surface = shape.glass ? "panelGlass" : id.startsWith("left_") ? "panelLeftFlank" : id.startsWith("right_") ? "panelRightFlank" : id.endsWith("bumper") ? "panelBumper" : "panelMetal";
          return (
            <G key={id}>
              <Path d={shape.d} fill={`url(#${surface})`} stroke="#34404B" strokeWidth={1.05} strokeLinejoin="round" />
              {colour ? <Path d={shape.d} fill={colour} fillOpacity={0.63} stroke={colour} strokeWidth={1.6} strokeLinejoin="round" /> : null}
            </G>
          );
        })}
        {/* Distinct window glass, panel lines, handles, mirrors and lamp units. */}
        <G strokeLinejoin="round">
          {/* Sculpted bonnet, roof and reflected studio softboxes. */}
          <Path d="M76 53 Q103 45 119 46 L107 111 Q92 111 80 115Z M76 164 Q95 157 113 157 L110 249 Q91 249 80 245Z" fill="url(#panelReflection)" opacity={0.46} />
          <Path d="M164 54 L156 114 Q151 112 144 111 L154 52Z M164 165 L158 246 Q153 247 148 248 L154 162Z" fill="#354450" opacity={0.13} />
          <Path d="M81 124 Q104 116 124 118 L99 151 Q84 152 74 155Z M80 253 L101 257 L119 286 Q94 287 76 281Z" fill="url(#panelReflection)" opacity={0.35} />
          <Path d="M43 64 Q38 83 43 109 M197 64 Q202 83 197 109 M43 291 Q38 310 46 328 M197 291 Q202 310 194 328" fill="none" stroke="#EEF4F8" strokeOpacity={0.62} strokeWidth={1.6} strokeLinecap="round" />
          <Path d="M46 66 Q43 88 47 112 M194 66 Q197 88 193 112 M47 293 Q44 314 51 329 M193 293 Q196 314 189 329" fill="none" stroke="#26323D" strokeOpacity={0.42} strokeWidth={1.1} />
          <Path d="M61 127 L67 128 L69 158 L71 169 L60 168Z M179 127 L173 128 L171 158 L169 169 L180 168Z M60 209 L72 209 L74 246 L63 272 L60 267Z M180 209 L168 209 L166 246 L177 272 L180 267Z" fill="url(#panelGlass)" stroke="#72818D" strokeWidth={0.9} />
          <Path d="M40 121 Q24 112 18 120 Q15 126 22 132 L40 137Z M200 121 Q216 112 222 120 Q225 126 218 132 L200 137Z" fill="url(#panelMetal)" stroke="#54616D" strokeWidth={1.2} />
          <Path d="M20 128 L35 133 M220 128 L205 133" stroke="#26343F" strokeWidth={2.5} />
          <Path d="M45 40 Q52 29 67 27 L65 39 L45 47Z M195 40 Q188 29 173 27 L175 39 L195 47Z" fill="url(#panelHeadlamp)" stroke="#7E9EAD" strokeWidth={1} />
          <Path d="M48 39 L64 31 M192 39 L176 31" stroke="#FFFFFF" strokeWidth={1.4} strokeLinecap="round" />
          <Path d="M82 25 Q120 19 158 25 L153 34 Q120 29 87 34Z" fill="#303A45" stroke="#687681" />
          <Path d="M92 27 Q120 23 148 27" fill="none" stroke="#85929D" strokeWidth={1.1} />
          <Path d="M94 30 Q120 26 146 30 M98 32 Q120 29 142 32" fill="none" stroke="#121820" strokeWidth={0.8} />
          <Path d="M50 41L55 37 M58 37L62 34 M190 41L185 37 M182 37L178 34" stroke="#F7FCFF" strokeWidth={2} strokeLinecap="round" />
          <Path d="M45 339 L63 343 L65 354 L48 350Z M195 339 L177 343 L175 354 L192 350Z" fill="url(#panelTailLamp)" stroke="#F08A8B" strokeWidth={1.1} />
          <Path d="M49 345 L61 348 M191 345 L179 348" stroke="#FFB5B5" strokeWidth={1.3} strokeLinecap="round" />
          <Rect x="105" y="347" width="30" height="9" rx="2" fill="#3F4B57" stroke="#CED5DC" strokeWidth={0.7} />
          <Path d="M87 57 L91 107 M153 57 L149 107 M86 165 Q120 159 154 165 M85 240 Q120 248 155 240 M79 328 Q120 338 161 328" fill="none" stroke="#E6ECF1" strokeOpacity={0.48} strokeWidth={1.2} strokeLinecap="round" />
          <Path d="M44 187v10 M44 248v10 M196 187v10 M196 248v10" stroke="#424E59" strokeWidth={4} strokeLinecap="round" />
          <Path d="M44 187v8 M44 248v8 M196 187v8 M196 248v8" stroke="#DDE4E9" strokeWidth={2} strokeLinecap="round" />
          <Path d="M44 145 L43 178 M43 213 L43 240 M196 145 L197 178 M197 213 L197 240" stroke="#E3E8ED" strokeOpacity={0.7} strokeWidth={1.1} strokeLinecap="round" />
          <Path d="M80 150 Q120 141 160 150 M82 258 Q120 267 158 258" fill="none" stroke="#8599A8" strokeOpacity={0.65} />
          <Path d="M83 148 L114 142 M123 143 L155 148" stroke="#17232D" strokeWidth={1.5} strokeLinecap="round" />
          {[266, 271, 276, 281].map((y, i) => <Path key={y} d={`M${84 - i * 2} ${y} Q120 ${y + 8} ${156 + i * 2} ${y}`} fill="none" stroke="#C6D3DF" strokeOpacity={0.17} strokeWidth={0.65} />)}
          <Path d="M51 361 Q120 374 189 361" fill="none" stroke="#D7E0E7" strokeOpacity={0.65} strokeWidth={1.2} />
        </G>
        {/* Draw selection last so the outline stays visible over trim. */}
        {PANELS.map(([id]) => {
          const shape = GEO[id];
          if (id === selected) return <SelectionGlow key={`${id}-${marks.find((p) => p.panel === id)?.state ?? ""}`} d={shape.d} />;
          if (id === focused) return <G key={id}><Path d={shape.d} fill="none" stroke="#202832" strokeWidth={3.2} strokeLinejoin="round" /><Path d={shape.d} fill="none" stroke="#FFFFFF" strokeWidth={1.8} strokeLinejoin="round" /></G>;
          return id === hovered ? <Path key={id} d={shape.d} fill="#FFFFFF" fillOpacity={0.09} stroke={C.sand} strokeWidth={1.6} strokeLinejoin="round" /> : null;
        })}
        {/* Small non-colour cues also distinguish a reading-only panel from an unmarked panel. */}
        {marks.map((mark) => {
          const shape = GEO[mark.panel];
          if (!shape) return null;
          const [x, y] = shape.label;
          const symbol = mark.state ? SYMBOL[mark.state] : mark.microns ? "µm" : undefined;
          if (!symbol) return null;
          const wide = !mark.state;
          return (
            <G key={mark.panel}>
              <Rect x={x - (wide ? 12 : 9)} y={y - 8} width={wide ? 24 : 18} height={16} rx={5} fill="#151B21" stroke={mark.state ? FILL[mark.state] : "#CBD3DA"} strokeWidth={1} />
              <SvgText x={x} y={y + 3.5} textAnchor="middle" fontSize={wide ? 9 : 10} fontWeight="700" fill="#FFFFFF">{symbol}</SvgText>
            </G>
          );
        })}
      </Svg>
    </View>
  );
}

const detail = (p: MarkedPanel) => [p.state ?? "", p.microns ? `${p.microns} microns` : ""].filter(Boolean).join(" · ");

export function PanelMap({ vm, desk }: { vm: SubmitVehicleVM; desk: boolean }) {
  const [sel, setSel] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const tap = desk ? "Click" : "Tap";
  const marks = vm.markedPanels;
  const of = (id: string) => marks.find((p) => p.panel === id);
  /** Change one panel; a panel left with no damage and no reading isn't marked. Kept in PANELS's order. */
  const set = (id: string, patch: Partial<MarkedPanel>) => {
    const next = { panel: id, state: null, microns: null, ...of(id), ...patch };
    const rest = marks.filter((p) => p.panel !== id);
    const all = next.state || next.microns ? [...rest, next] : rest;
    vm.setMarkedPanels(PANELS.map(([k]) => all.find((p) => p.panel === k)).filter((p): p is MarkedPanel => !!p));
  };
  const cur = sel ? of(sel) : undefined;
  const name = PANELS.find(([k]) => k === sel)?.[1];
  return (
    <View style={{ marginTop: 6 }}>{/* the step's 16 gap plus this: the design's 22 */}
      <Sec title="Body panels" style={{ marginTop: 0 }}
        right={<Text style={[TYPE.textSm, { color: C.sand }]}>{tap} a panel to mark damage or a paint-meter reading</Text>} />
      <View style={[s.dmg, !desk && s.dmgPhone]} testID="panel-map">
        <View style={[s.diagram, !desk && s.carPhone]} role="group" accessibilityLabel="Body panels, seen from above, front at the top">
          <Text style={s.orientation} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">↑ FRONT</Text>
          <View style={s.car}>
            <Text style={[s.sideLabel, { left: 0 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">L</Text>
            <Text style={[s.sideLabel, { right: 0 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">R</Text>
            <CarArtwork marks={marks} selected={sel} hovered={hovered} focused={focused} />
            {PANELS.map(([id, label]) => {
              const [x, y, w, h] = GEO[id].hit;
              const mark = of(id);
              const on = sel === id;
              return (
                <Pressable key={id} onPress={() => setSel(id)} testID={`panel-${id}`} accessibilityRole="button"
                  accessibilityLabel={`${label}${mark?.state ? `: ${mark.state.toLowerCase()}` : ""}`}
                  accessibilityHint={mark?.microns ? `Paint meter reading: ${mark.microns} microns` : undefined}
                  accessibilityState={{ selected: on }} aria-pressed={on}
                  onHoverIn={() => setHovered(id)} onHoverOut={() => setHovered((v) => v === id ? null : v)}
                  onFocus={() => setFocused(id)} onBlur={() => setFocused((v) => v === id ? null : v)}
                  style={[s.pn, { left: x, top: y, width: w, height: h }]} />
              );
            })}
          </View>
          <Text style={s.orientation} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">REAR ↓</Text>
        </View>
        <View style={s.ed}>
          {sel ? (
            <>
              <Text style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>{name}</Text>
              <PillRow label={`${name} condition`}>
                {[NONE, ...PANEL_STATES].map((x) => (
                  <Pill key={x} label={x} on={(cur?.state ?? NONE) === x} testID={`pstate-${x}`}
                    onPress={() => set(sel, { state: x === NONE ? null : x })} />
                ))}
              </PillRow>
              <Box label="Paint meter reading in microns (optional)" style={{ maxWidth: 300 }}>
                <Field value={cur?.microns ? String(cur.microns) : ""} keyboardType="number-pad" placeholder="e.g. 180" maxLength={4}
                  testID="panel-microns"
                  onChangeText={(v) => set(sel, { microns: digits(v) ? Math.min(MICRONS_MAX, Number(digits(v))) || null : null })} />
              </Box>
            </>
          ) : (
            <>
              <Text style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>No panel selected</Text>
              <Text style={[TYPE.textSm, { color: C.sand }]}>{tap} a panel on the car to mark scratches, dents, a respray or a panel that needs replacing.</Text>
            </>
          )}
          <View style={s.legend}>
            {PANEL_STATES.map((x) => (
              <View key={x} style={s.key}><View style={[s.swatch, { backgroundColor: FILL[x] }]} /><Text style={[TYPE.textSm, { color: C.sand }]}>{x}</Text></View>
            ))}
          </View>
          <Rows>
            {marks.length ? marks.map((p) => <Row key={p.panel} label={PANELS.find(([k]) => k === p.panel)?.[1]}
              value={<Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{detail(p)}</Text>} />)
              : <Row label="No panels marked yet" />}
          </Rows>
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  dmg: { flexDirection: "row", alignItems: "flex-start", gap: 32, marginTop: 4 },
  dmgPhone: { flexDirection: "column", alignItems: "stretch", gap: 18 }, // styles.css: the car centred above its editor
  diagram: { width: 240, alignItems: "center", flexShrink: 0, gap: 3 },
  car: { width: 240, height: 384, position: "relative" },
  orientation: { ...TYPE.textSm, color: C.sand, letterSpacing: 2, fontSize: 10, lineHeight: 14 },
  sideLabel: { ...TYPE.textSm, color: C.sand, position: "absolute", top: 182, width: 16, textAlign: "center", fontSize: 11, fontWeight: "600" },
  carPhone: { alignSelf: "center" },
  pn: { position: "absolute", backgroundColor: "transparent" },
  ed: { flex: 1, minWidth: 0, gap: 12 },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  key: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 12, height: 12, borderRadius: 3 },
});
