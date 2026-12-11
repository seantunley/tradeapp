/**
 * Body panels (#631, app.js panelMap, desktop.css `.dmg`): the car seen from above, front at the top; click a panel to
 * mark scratches, dents, a respray or a panel that needs replacing, and/or a paint-meter reading. The vector artwork
 * is separate from the real, focusable panel buttons. All existing panel IDs and their stored values are unchanged.
 */
import React, { useEffect, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, RadialGradient, Stop, Path, Rect, G, Text as SvgText } from "react-native-svg";

import { type MarkedPanel, PANEL_STATES, PANELS } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { body, heading, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { C } from "../tokens";
import { useReduceMotion } from "../useReduceMotion";
import { Btn, Field, Row, Rows, Sec } from "../ui";
import { Box, Pill, PillRow } from "./controls";
import { digits } from "./model";

/**
 * Original top-view vehicle artwork. Each path sits within its own non-overlapping
 * rectangular touch target. All path endpoints AND Bézier control points are inset
 * from its hit bounds, so even curved edges cannot enter another panel's button.
 * Keep reflection/trim details inside their associated panel where possible.
 * Left/right are from the vehicle's perspective.
 */
type PanelShape = { d: string; hit: [number, number, number, number]; glass?: boolean; label: [number, number] };
export const PANEL_GEOMETRY: Record<string, PanelShape> = {
  front_bumper: { d: "M43 47 Q43 24 61 20 Q120 13 179 20 Q197 24 197 47 Q180 42 170 47 Q120 37 70 47 Q60 42 43 47Z", hit: [36, 12, 168, 37], label: [120, 29] },
  bonnet: { d: "M72 52 Q120 50 168 52 L162 118 Q120 110 78 118Z", hit: [70, 49, 100, 71], label: [120, 83] },
  windscreen: { d: "M78 123 Q120 121 162 123 L168 157 Q120 147 72 157Z", hit: [70, 120, 100, 39], glass: true, label: [120, 139] },
  roof: { d: "M72 162 Q120 160 168 162 L163 247 Q120 251 77 247Z", hit: [70, 159, 100, 94], label: [120, 205] },
  rear_window: { d: "M77 255 Q120 261 163 255 L168 282 Q120 285 72 282Z", hit: [70, 253, 100, 34], glass: true, label: [120, 273] },
  boot: { d: "M70 289 Q120 299 170 289 L176 334 Q120 335 64 334Z", hit: [62, 287, 116, 50], label: [120, 313] },
  rear_bumper: { d: "M44 339 Q120 354 196 339 Q195 358 181 364 Q120 370 59 364 Q45 358 44 339Z", hit: [36, 337, 168, 35], label: [120, 355] },
  left_front_fender: { d: "M43 52 Q55 50 66 52 L68 118 L40 118 Q36 97 39 71Z", hit: [18, 49, 52, 71], label: [54, 94] },
  left_front_door: { d: "M40 122 L66 122 L68 158 L68 202 L39 202 Q38 162 40 122Z", hit: [18, 120, 52, 84], label: [49, 177] },
  left_rear_door: { d: "M39 206 L68 206 L68 247 L66 283 L40 283Z", hit: [18, 204, 52, 83], label: [49, 238] },
  left_rear_quarter: { d: "M40 289 L60 289 L60 334 L43 335 Q36 310 40 289Z", hit: [18, 287, 44, 50], label: [49, 311] },
  right_front_fender: { d: "M197 52 Q185 50 174 52 L172 118 L200 118 Q204 97 201 71Z", hit: [170, 49, 52, 71], label: [186, 94] },
  right_front_door: { d: "M200 122 L174 122 L172 158 L172 202 L201 202 Q202 162 200 122Z", hit: [170, 120, 52, 84], label: [191, 177] },
  right_rear_door: { d: "M201 206 L172 206 L172 247 L174 283 L200 283Z", hit: [170, 204, 52, 83], label: [191, 238] },
  right_rear_quarter: { d: "M200 289 L180 289 L180 334 L197 335 Q204 310 200 289Z", hit: [178, 287, 44, 50], label: [191, 311] },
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
          const shape = PANEL_GEOMETRY[id];
          const mark = marks.find((p) => p.panel === id);
          const colour = mark?.state ? FILL[mark.state] : undefined;
          const surface = shape.glass ? "panelGlass" : id.startsWith("left_") ? "panelLeftFlank" : id.startsWith("right_") ? "panelRightFlank" : id.endsWith("bumper") ? "panelBumper" : "panelMetal";
          return (
            <G key={id}>
              <Path testID={`panel-art-${id}`} d={shape.d} fill={`url(#${surface})`} stroke="#34404B" strokeWidth={1.05} strokeLinejoin="round" />
              {colour ? <Path d={shape.d} fill={colour} fillOpacity={0.63} stroke={colour} strokeWidth={1.6} strokeLinejoin="round" /> : null}
            </G>
          );
        })}
        {/* Distinct window glass, panel lines, handles, mirrors and lamp units. */}
        <G strokeLinejoin="round">
          {/* Sculpted bonnet, roof and reflected studio softboxes. */}
          <Path d="M76 55 Q103 52 119 52 L107 111 Q92 111 80 115Z M76 165 Q95 162 113 162 L110 248 Q91 248 80 245Z" fill="url(#panelReflection)" opacity={0.46} />
          <Path d="M164 54 L156 114 Q151 112 144 111 L154 52Z M164 165 L158 246 Q153 247 148 248 L154 162Z" fill="#354450" opacity={0.13} />
          <Path d="M81 125 Q104 122 124 123 L99 151 Q84 152 74 155Z M80 256 L101 260 L119 282 Q94 283 76 281Z" fill="url(#panelReflection)" opacity={0.35} />
          <Path d="M43 64 Q38 83 43 109 M197 64 Q202 83 197 109 M43 291 Q38 310 46 328 M197 291 Q202 310 194 328" fill="none" stroke="#EEF4F8" strokeOpacity={0.62} strokeWidth={1.6} strokeLinecap="round" />
          <Path d="M46 66 Q43 88 47 112 M194 66 Q197 88 193 112 M47 293 Q44 314 51 329 M193 293 Q196 314 189 329" fill="none" stroke="#26323D" strokeOpacity={0.42} strokeWidth={1.1} />
          <Path d="M59 127 L65 128 L67 158 L67 169 L60 168Z M181 127 L175 128 L173 158 L173 169 L180 168Z M60 209 L66 209 L67 246 L63 272 L60 267Z M180 209 L174 209 L173 246 L177 272 L180 267Z" fill="url(#panelGlass)" stroke="#72818D" strokeWidth={0.9} />
          <Path d="M40 122 Q24 121 19 124 Q19 129 22 132 L40 137Z M200 122 Q216 121 221 124 Q221 129 218 132 L200 137Z" fill="url(#panelMetal)" stroke="#54616D" strokeWidth={1.2} />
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
          <Path d="M87 57 L91 107 M153 57 L149 107 M86 165 Q120 159 154 165 M85 240 Q120 248 155 240 M79 328 Q120 333 161 328" fill="none" stroke="#E6ECF1" strokeOpacity={0.48} strokeWidth={1.2} strokeLinecap="round" />
          <Path d="M44 187v10 M44 248v10 M196 187v10 M196 248v10" stroke="#424E59" strokeWidth={4} strokeLinecap="round" />
          <Path d="M44 187v8 M44 248v8 M196 187v8 M196 248v8" stroke="#DDE4E9" strokeWidth={2} strokeLinecap="round" />
          <Path d="M44 145 L43 178 M43 213 L43 240 M196 145 L197 178 M197 213 L197 240" stroke="#E3E8ED" strokeOpacity={0.7} strokeWidth={1.1} strokeLinecap="round" />
          <Path d="M80 150 Q120 141 160 150 M82 258 Q120 267 158 258" fill="none" stroke="#8599A8" strokeOpacity={0.65} />
          <Path d="M83 148 L114 142 M123 143 L155 148" stroke="#17232D" strokeWidth={1.5} strokeLinecap="round" />
          {[261, 266, 271, 276].map((y, i) => <Path key={y} d={`M${84 - i * 2} ${y} Q120 ${y + 5} ${156 + i * 2} ${y}`} fill="none" stroke="#C6D3DF" strokeOpacity={0.17} strokeWidth={0.65} />)}
          <Path d="M51 361 Q120 374 189 361" fill="none" stroke="#D7E0E7" strokeOpacity={0.65} strokeWidth={1.2} />
        </G>
        {/* Draw selection last so the outline stays visible over trim. */}
        {PANELS.map(([id]) => {
          const shape = PANEL_GEOMETRY[id];
          if (id === selected) return <SelectionGlow key={`${id}-${marks.find((p) => p.panel === id)?.state ?? ""}`} d={shape.d} />;
          if (id === focused) return null;
          return id === hovered ? <Path key={id} d={shape.d} fill="#FFFFFF" fillOpacity={0.09} stroke={C.sand} strokeWidth={1.6} strokeLinejoin="round" /> : null;
        })}
        {/* Keyboard focus is a dark dashed ring with a light underlay, not the solid selection glow. */}
        {focused && PANEL_GEOMETRY[focused] ? (
          <G>
            <Path d={PANEL_GEOMETRY[focused].d} fill="none" stroke="#FFFFFF" strokeWidth={4} strokeLinejoin="round" />
            <Path testID="panel-focus-outline" d={PANEL_GEOMETRY[focused].d} fill="none" stroke="#202832" strokeWidth={2.5} strokeDasharray="4 3" strokeLinejoin="round" />
          </G>
        ) : null}
        {/* Small non-colour cues also distinguish a reading-only panel from an unmarked panel. */}
        {marks.map((mark) => {
          const shape = PANEL_GEOMETRY[mark.panel];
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

export function PanelDiagram({ marks, selected = null, hovered = null, focused = null, centered, children }: {
  marks: MarkedPanel[]; selected?: string | null; hovered?: string | null; focused?: string | null;
  centered?: boolean; children?: React.ReactNode;
}) {
  return (
    <View style={[s.diagram, centered && s.carPhone]} role="group" accessibilityLabel="Body panels, seen from above, front at the top">
      <Text style={s.orientation} aria-hidden>↑ FRONT</Text>
      <View style={s.car} testID="panel-map-vehicle">
        <Text style={[s.sideLabel, { left: 0 }]} aria-hidden>L</Text>
        <Text style={[s.sideLabel, { right: 0 }]} aria-hidden>R</Text>
        <CarArtwork marks={marks} selected={selected} hovered={hovered} focused={focused} />
        {children}
      </View>
      <Text style={s.orientation} aria-hidden>REAR ↓</Text>
    </View>
  );
}

export function PanelReadings({ marks, empty = "No panels marked yet" }: { marks: MarkedPanel[]; empty?: string }) {
  return (
    <Rows>
      {marks.length ? marks.map(p => (
        <Row key={p.panel} label={PANELS.find(([id]) => id === p.panel)?.[1] ?? p.panel}
          value={<Text style={s.reading}>{detail(p)}</Text>} />
      )) : <Row label={empty} />}
    </Rows>
  );
}

export function InteractivePanelDiagram({ marks, selected, onSelect, photoPanels = [], centered }: {
  marks: MarkedPanel[]; selected: string | null; onSelect: (panel: string) => void; photoPanels?: string[]; centered?: boolean;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  return <PanelDiagram marks={marks} selected={selected} hovered={hovered} focused={focused} centered={centered}>
    {PANELS.map(([id, label]) => {
      const [x, y, w, h] = PANEL_GEOMETRY[id].hit;
      const mark = marks.find(panel => panel.panel === id);
      const photo = photoPanels.includes(id);
      const on = selected === id;
      return <Pressable key={id} onPress={() => onSelect(id)} testID={`panel-${id}`} accessibilityRole="button"
        accessibilityLabel={`${label}${mark?.state ? `: ${mark.state.toLowerCase()}` : ""}${photo ? ", photo attached" : ""}`}
        accessibilityHint={mark?.microns ? `Paint meter reading: ${mark.microns} microns` : undefined}
        accessibilityState={{ selected: on }} aria-pressed={on}
        onHoverIn={() => setHovered(id)} onHoverOut={() => setHovered(value => value === id ? null : value)}
        onFocus={() => setFocused(id)} onBlur={() => setFocused(value => value === id ? null : value)}
        style={[s.pn, { left: x, top: y, width: w, height: h }]}>
        {photo ? <View pointerEvents="none" style={s.photoPin}><NavIcon name="camera" size={11} color={C.white} /></View> : null}
      </Pressable>;
    })}
  </PanelDiagram>;
}

export function PanelMap({ vm, desk }: { vm: SubmitVehicleVM; desk: boolean }) {
  const touch = isTouchScreen();
  const photos = vm.panelPhotos ?? {};
  return <PanelEditor marks={vm.markedPanels} setMarks={vm.setMarkedPanels} desk={desk}
    photoPanels={vm.markedPanels.filter(({ panel }) => !!photos[panel]).map(({ panel }) => panel)}
    attachment={(panel, name) => {
      const uri = photos[panel];
      return <View style={s.attachment}>
        <Text style={s.photoLabel}>Panel photo <Text style={s.optional}>(optional)</Text></Text>
        {uri ? <Image source={{ uri }} resizeMode="contain" style={s.stagedPhoto} accessibilityLabel={`Photo of ${name}`} /> : null}
        <View style={s.photoActions}>
          <Btn small kind="graphite" icon={touch ? "camera" : "gallery"}
            label={uri ? "Replace photo" : "Add photo"} onPress={() => vm.pickPanelPhoto(panel)} testID="add-panel-photo" />
          {touch ? <Btn small kind="graphite" icon="gallery" label="Choose from gallery"
            onPress={() => vm.pickPanelPhoto(panel, "gallery")} /> : null}
          {uri ? <Btn small kind="graphite" label="Remove photo" onPress={() => vm.removePanelPhoto(panel)} /> : null}
        </View>
      </View>;
    }} />;
}

export function PanelEditor({ marks, setMarks, desk, attachment, photoPanels }: {
  marks: MarkedPanel[]; setMarks: (next: MarkedPanel[]) => void; desk: boolean;
  attachment?: (panel: string, name: string) => React.ReactNode; photoPanels?: string[];
}) {
  const [sel, setSel] = useState<string | null>(null);
  const tap = desk ? "Click" : "Tap";
  const of = (id: string) => marks.find((p) => p.panel === id);
  /** Change one panel; a panel left with no damage and no reading isn't marked. Kept in PANELS's order. */
  const set = (id: string, patch: Partial<MarkedPanel>) => {
    const next = { panel: id, state: null, microns: null, ...of(id), ...patch };
    const rest = marks.filter((p) => p.panel !== id);
    const all = next.state || next.microns ? [...rest, next] : rest;
    setMarks(PANELS.map(([k]) => all.find((p) => p.panel === k)).filter((p): p is MarkedPanel => !!p));
  };
  const cur = sel ? of(sel) : undefined;
  const name = PANELS.find(([k]) => k === sel)?.[1];
  return (
    <View style={{ marginTop: 6 }}>{/* the step's 16 gap plus this: the design's 22 */}
      <Sec title="Body panels" style={{ marginTop: 0 }}
        right={<Text style={[TYPE.textSm, { color: C.sand }]}>{tap} a panel to mark damage or a paint-meter reading</Text>} />
      <View style={[s.dmg, !desk && s.dmgPhone]} testID="panel-map">
        <InteractivePanelDiagram marks={marks} selected={sel} onSelect={setSel} photoPanels={photoPanels} centered={!desk} />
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
              {cur && name ? attachment?.(sel, name) : null}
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
          <PanelReadings marks={marks} />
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
  photoPin: { position: "absolute", top: 3, right: 3, width: 18, height: 18, borderRadius: 9,
    borderWidth: 1, borderColor: C.sky, backgroundColor: C.ink, alignItems: "center", justifyContent: "center" },
  attachment: { gap: 7, paddingTop: 10, borderTopWidth: 1, borderColor: C.mist },
  photoLabel: { ...body(700), fontSize: 14, color: C.white },
  optional: { ...body(400), color: C.sand },
  stagedPhoto: { height: 145, width: 216, maxWidth: "100%", borderRadius: 8, backgroundColor: C.void },
  photoActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  ed: { flex: 1, minWidth: 0, gap: 12 },
  reading: { ...body(700), fontSize: 16, lineHeight: 24, color: C.white, flexShrink: 1, textAlign: "right" },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  key: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 12, height: 12, borderRadius: 3 },
});
