/** Shared inspection illustration. Touch bounds and SVG tints use the same coordinates as the printed report. */
import React, { useEffect, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Image as Artwork } from "expo-image";
import Svg, { Circle, G, Path, Text as SvgText } from "react-native-svg";

import { type MarkedPanel, panelConditions, panelCostTotal, PANEL_STATES, PANELS } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { C } from "../tokens";
import { useReduceMotion } from "../useReduceMotion";
import { Btn, Field } from "../ui";
import { rand } from "../format";

type PanelShape = { d: string; hit: [number, number, number, number]; label: [number, number] };
const { size, colors, panels: PANEL_GEOMETRY } = require("../../../assets/images/body-panels.json") as {
  size: number; colors: Record<string, string>; panels: Record<string, PanelShape>;
};
export { PANEL_GEOMETRY };
const art = require("../../../assets/images/body-panels.webp");
const pct = (value: number): `${number}%` => `${value * 100 / size}%`;
const colorOf = (mark: MarkedPanel) => colors[mark.state ?? "reading"] ?? colors.reading;
const NONE = "No damage";

/** One-shot, eased selection wash; no continuous animation. The outline is
 * immediate, and only decorative lighting changes when motion is reduced. */
function SelectionGlow({ d, color }: { d: string; color: string }) {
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
      <Path d={d} fill="none" stroke={color} strokeWidth={34} strokeOpacity={0.08 * opacity} />
      <Path d={d} fill="none" stroke={color} strokeWidth={17} strokeOpacity={0.2 * opacity} />
      <Path d={d} fill={color} fillOpacity={0.09 * opacity} stroke={color} strokeWidth={5} />
    </G>
  );
}

export function PanelDiagram({ marks, selected = null, hovered = null, focused = null, centered, children }: {
  marks: MarkedPanel[]; selected?: string | null; hovered?: string | null; focused?: string | null;
  centered?: boolean; children?: React.ReactNode;
}) {
  return (
    <View style={[s.diagram, centered && s.carPhone]} role="group" accessibilityLabel="Body panels, seen from above, front at the top">
      <Text style={s.orientation} aria-hidden>↑ FRONT</Text>
      <View style={s.car} testID="panel-map-vehicle">
        <Text style={[s.sideLabel, { right: "100%" }]} aria-hidden>L</Text>
        <Text style={[s.sideLabel, { left: "100%" }]} aria-hidden>R</Text>
        <View pointerEvents="none" aria-hidden style={StyleSheet.absoluteFill}>
          <Artwork source={art} style={StyleSheet.absoluteFill} contentFit="contain" />
          <Svg style={StyleSheet.absoluteFill} viewBox={`0 0 ${size} ${size}`} width="100%" height="100%">
            {PANELS.map(([id]) => {
              const { d, label: [x, y] } = PANEL_GEOMETRY[id];
              const index = marks.findIndex(p => p.panel === id);
              const color = index < 0 ? C.green : colorOf(marks[index]);
              return <G key={id}>
                <Path d={d} testID={"panel-art-" + id} fill={color} fillOpacity={index >= 0 ? 0.37 : hovered === id ? 0.17 : 0}
                  stroke={color} strokeOpacity={index >= 0 || hovered === id ? 1 : 0} strokeWidth={3} />
                {selected === id ? <SelectionGlow d={d} color={color} /> : null}
                {focused === id ? <Path d={d} testID="panel-focus-outline" stroke={C.white} fill="none"
                  strokeWidth={4} strokeDasharray="4 3" /> : null}
                {index >= 0 ? <>
                  <Circle cx={x} cy={y} r={31} fill={color} stroke={C.void} strokeWidth={3} />
                  <SvgText x={x} y={y + 14} fontSize={40} fontWeight="bold" fill={C.void} textAnchor="middle">{String(index + 1)}</SvgText>
                </> : null}
              </G>;
            })}
          </Svg>
        </View>
        {children}
      </View>
      <Text style={s.orientation} aria-hidden>REAR ↓</Text>
    </View>
  );
}

function Badge({ marks, panel }: { marks: MarkedPanel[]; panel: string }) {
  const i = marks.findIndex(p => p.panel === panel);
  return i < 0 ? null : <View style={[s.badge, { backgroundColor: colorOf(marks[i]) }]}>
    <Text style={s.number}>{i + 1}</Text>
  </View>;
}

export function PanelReadings({ marks, empty = "No panels marked yet", selected, onSelect }: {
  marks: MarkedPanel[]; empty?: string; selected?: string | null; onSelect?: (id: string) => void;
}) {
  const subtotal = panelCostTotal(marks);
  return <View style={s.list}>
    <View style={[s.section, { justifyContent: "space-between" }]}>
      <Text style={s.listTitle} accessibilityRole="header">Marked panels</Text>
      {subtotal > 0 ? <Text style={[s.label, { color: C.green }]} testID="panel-subtotal">Panel recon {rand(subtotal)}</Text> : null}
    </View>
    {!marks.length ? <Text style={s.hint}>{empty}</Text> : null}
    {marks.map(mark => {
      const active = selected === mark.panel;
      const name = PANELS.find(([id]) => id === mark.panel)?.[1] ?? mark.panel;
      const value = [...panelConditions(mark), ...(mark.recon_zar ? [rand(mark.recon_zar)] : []), ...(mark.microns ? [mark.microns + " microns"] : [])].join(" · ");
      const content = <>
        <Badge marks={marks} panel={mark.panel} />
        <Text style={s.panelName}>{name}</Text>
        <Text style={s.reading}>{value}</Text>
      </>;
      return onSelect ? <Pressable key={mark.panel} accessibilityRole="button" accessibilityLabel={name + ", " + value}
        accessibilityState={{ selected: active }} testID={"panel-row-" + mark.panel} onPress={() => onSelect(mark.panel)}
        style={({ hovered, focused }: any) => [s.row, (hovered || focused) && { backgroundColor: C.wash },
          active && { backgroundColor: colorOf(mark) + "18", borderColor: colorOf(mark) + "9C" }]}>{content}</Pressable>
        : <View key={mark.panel} style={s.row}>{content}</View>;
    })}
  </View>;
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
        accessibilityLabel={`${label}${mark?.state ? `: ${panelConditions(mark).join(", ").toLowerCase()}` : ""}${photo ? ", photo attached" : ""}`}
        accessibilityHint={mark?.recon_zar ? `Recon cost ${rand(mark.recon_zar)}` : mark?.microns ? `Paint meter reading: ${mark.microns} microns` : undefined}
        accessibilityState={{ selected: on }} aria-pressed={on}
        onHoverIn={() => setHovered(id)} onHoverOut={() => setHovered(value => value === id ? null : value)}
        onFocus={() => setFocused(id)} onBlur={() => setFocused(value => value === id ? null : value)}
        style={[s.pn, { left: pct(x), top: pct(y), width: pct(w), height: pct(h) }]}>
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

const icons: Record<string, string> = {
  [NONE]: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 7-7",
  Scratches: "M2 16L12 5M5 21L21 3M13 20l9-10",
  Dents: "M1 10Q5 6 9 12T23 12",
  Resprayed: "M3 4h10v8H3zM6 12L3 21h4l3-9M13 7h3v3h-3M19 5l3-2M19 9h4M19 12l3 2",
  "Needs replacing": "M3 3l4 1 8 9 2-1 5 6-4 4-6-5 1-2-9-8zM14 8l3-5 4-1-2 4 3 2-4 2-2 2M9 13l-7 7 2 2 7-7",
};

function Choice({ label, checked, press }: { label: string; checked: boolean; press: () => void }) {
  const color = colors[label] ?? C.green;
  return <Pressable accessibilityRole="checkbox" aria-checked={checked} accessibilityState={{ checked }}
    accessibilityLabel={label} testID={"pstate-" + label} onPress={press}
    style={({ focused, hovered, pressed }: any) => [s.choice, label !== NONE && s.half,
      { borderColor: focused ? C.white : checked ? color : hovered ? C.sand : C.fog,
        backgroundColor: checked ? color + "21" : pressed || hovered ? C.mist : C.ink }]}>
    <Svg width={20} height={20} viewBox="0 0 24 24" aria-hidden>
      <Path d={icons[label]} fill="none" stroke={label === NONE && !checked ? C.paper : color}
        strokeLinecap="round" strokeLinejoin="round" strokeWidth={label === "Dents" ? 2.8 : 1.8} />
    </Svg>
    <Text style={[s.choiceLabel, checked && { color }]}>{label}</Text>
    {checked ? <View style={[s.tick, { backgroundColor: color }]}><NavIcon name="check" size={13} color={C.void} /></View> : null}
  </Pressable>;
}

export function PanelEditor({ marks, setMarks, desk, attachment, photoPanels, inSheet = false }: {
  marks: MarkedPanel[]; setMarks: (next: MarkedPanel[]) => void; desk: boolean; inSheet?: boolean;
  attachment?: (panel: string, name: string) => React.ReactNode; photoPanels?: string[];
}) {
  const [sel, setSel] = useState<string | null>(inSheet ? marks[0]?.panel ?? null : null);
  const [collapsed, setCollapsed] = useState(false);
  const [width, setWidth] = useState<number>();
  const stacked = !desk || (width != null && width < 620);
  const select = (id: string) => { setSel(id); setCollapsed(false); };
  const idx = PANELS.findIndex(([id]) => id === sel);
  const name = PANELS[idx]?.[1];
  const cur = marks.find(p => p.panel === sel);
  const conditions = panelConditions(cur);
  const [costError, setCostError] = useState<string | null>(null);
  const set = (items: string[], cost?: number, microns = cur?.microns ?? null) => {
    if (!sel) return;
    setCostError(null);
    const [state, ...others] = PANEL_STATES.filter(item => items.includes(item));
    const next: MarkedPanel = { panel: sel, state: state ?? null, microns, ...(cost ? { recon_zar: cost } : {}),
      ...(others.length ? { additional_states: others } : {}) };
    const all = marks.filter(p => p.panel !== sel);
    if (state || microns || cost) all.push(next);
    setMarks(PANELS.flatMap(([id]) => all.filter(p => p.panel === id)));
  };
  const toggle = (value: string) => {
    const items = value === NONE ? [] : conditions.includes(value)
      ? conditions.filter(state => state !== value) : [...conditions, value];
    set(items, value === NONE ? undefined : cur?.recon_zar);
  };
  const step = (delta: number) => select(PANELS[((idx < 0 && delta < 0 ? 0 : idx) + delta + PANELS.length) % PANELS.length][0]);
  const prompt = (desk ? "Click" : "Tap") + " a panel to record damage or a recon cost";
  return <View style={s.outer} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    {!inSheet ? <View style={s.section}>
      <Text style={s.title} accessibilityRole="header">Body panels</Text>
      <Text style={s.hint}>{marks.length} marked</Text>
    </View> : null}
    <View style={[s.dmg, stacked && s.dmgPhone]} testID="panel-map">
      <InteractivePanelDiagram marks={marks} selected={sel} onSelect={select} photoPanels={photoPanels} centered={stacked} />
      <View style={[s.ed, !stacked && s.wide]}>
        <View style={s.section}>
          {sel ? <Badge marks={marks} panel={sel} /> : null}
          <Text style={[s.title, { flex: 1 }]} accessibilityRole="header" accessibilityLiveRegion="polite">
            {name || "Select a panel"}
          </Text>
          {([-1, 1] as const).map(delta => <Pressable key={delta} accessibilityRole="button"
            accessibilityLabel={delta < 0 ? "Previous panel" : "Next panel"} onPress={() => step(delta)}
            style={({ pressed, hovered }: any) => [s.arrow, (pressed || hovered) && { backgroundColor: C.mist }]}>
            <NavIcon name={delta < 0 ? "back" : "chevron"} color={C.paper} size={19} />
          </Pressable>)}
          {stacked && sel ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed }}
            accessibilityLabel={collapsed ? "Expand panel controls" : "Collapse panel controls"}
            onPress={() => setCollapsed(!collapsed)} style={s.arrow}>
            <NavIcon name={collapsed ? "down" : "chevUp"} size={17} color={C.white} />
          </Pressable> : null}
        </View>
        {!sel ? <Text style={s.hint}>{prompt}</Text> : !stacked || !collapsed ? <>
          <View style={s.section}>
            <Text style={s.label}>Panel condition</Text>
            <Text style={s.hint}>Select all that apply</Text>
          </View>
          <Choice label={NONE} checked={!conditions.length && !cur?.recon_zar} press={() => toggle(NONE)} />
          {[PANEL_STATES.slice(0, 2), PANEL_STATES.slice(2)].map(pair => <View key={pair[0]} style={s.pair}>
            {pair.map(label => <Choice key={label} label={label} checked={conditions.includes(label)} press={() => toggle(label)} />)}
          </View>)}
          <View style={s.cost}>
            <Text style={s.label}>Recon cost <Text style={s.hint}>(optional)</Text></Text>
            <Field prefix="R" value={cur?.recon_zar ? rand(cur.recon_zar).slice(2) : ""} keyboardType="number-pad"
              placeholder="0" accessibilityLabel="Panel recon cost in rand" testID="panel-cost"
              onChangeText={value => {
                const raw = value.trim().replace(/^R/i, "").replace(/\s/g, "");
                if (!/^\d*$/.test(raw) || Number(raw) > 10_000_000) {
                  setCostError(sel);
                  return;
                }
                set(conditions, Number(raw));
              }} />
            {costError === sel ? <Text accessibilityRole="alert" style={s.hint}>Amount unchanged. Enter whole rand up to R 10 000 000.</Text>
              : <Text style={s.hint}>Included in the recon estimate automatically.</Text>}
            {cur?.microns ? <View style={s.section}>
              <Text style={s.hint}>Previous reading · {cur.microns} µm</Text>
              <Btn small kind="graphite" label="Remove reading" onPress={() => set(conditions, cur.recon_zar, null)} />
            </View> : null}
          </View>
          {name && (cur || photoPanels?.includes(sel)) ? attachment?.(sel, name) : null}
        </> : null}
        <PanelReadings marks={marks} selected={sel} onSelect={select} />
      </View>
    </View>
  </View>;
}

const s = StyleSheet.create({
  outer: { gap: 12 },
  dmg: { flexDirection: "row", alignItems: "flex-start", gap: 18 },
  dmgPhone: { flexDirection: "column", alignItems: "stretch", gap: 14 },
  diagram: { width: "50%", maxWidth: 530, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 },
  carPhone: { width: "100%", maxWidth: 390, alignSelf: "center" },
  car: { width: "100%", aspectRatio: 1 },
  orientation: { ...body(700), color: C.paper, letterSpacing: 2.6, fontSize: 11, lineHeight: 16 },
  sideLabel: { ...body(700), color: C.paper, position: "absolute", top: "49%", width: 14, textAlign: "center", fontSize: 12 },
  pn: { position: "absolute", backgroundColor: "transparent" },
  section: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  title: { ...heading(700), fontSize: 21, lineHeight: 27, color: C.white },
  label: { ...body(700), fontSize: 15, lineHeight: 21, color: C.white },
  hint: { ...body(400), color: "#BEC1C6", fontSize: 13, lineHeight: 18, flexShrink: 1 },
  arrow: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 8,
    borderWidth: 1, borderColor: C.fog, backgroundColor: C.slate },
  pair: { flexDirection: "row", gap: 8 },
  choice: { borderWidth: 1, borderRadius: 8, flexDirection: "row", minHeight: 44, alignItems: "center",
    paddingHorizontal: 10, gap: 7, paddingVertical: 7, ...Platform.select({ web: { boxShadow: "inset 0 1px 0 " + C.wash } }) },
  half: { flex: 1, minWidth: 0 },
  choiceLabel: { ...body(500), color: C.paper, fontSize: 14, lineHeight: 18, flex: 1 },
  tick: { width: 17, height: 17, alignItems: "center", justifyContent: "center", borderRadius: 10 },
  cost: { marginTop: 6, gap: 8 },
  list: { borderTopColor: C.mist, borderTopWidth: 1, paddingTop: 12, marginTop: 6, gap: 4 },
  listTitle: { ...heading(700), fontSize: 18, lineHeight: 24, marginBottom: 4, color: C.white },
  row: { flexDirection: "row", alignItems: "center", minHeight: 39, gap: 9, paddingHorizontal: 8, paddingVertical: 6,
    borderRadius: 7, borderColor: "transparent", borderWidth: 1 },
  panelName: { ...body(600), color: C.white, flex: 1, fontSize: 14, lineHeight: 19 },
  reading: { ...body(400), color: C.paper, flex: 1, fontSize: 13, lineHeight: 19, textAlign: "right" },
  badge: { width: 23, height: 23, alignItems: "center", justifyContent: "center", borderRadius: 13 },
  number: { ...body(700), color: C.void, fontSize: 14 },
  ed: { minWidth: 0, gap: 8 },
  wide: { flex: 1, paddingLeft: 18, borderLeftColor: C.mist, borderLeftWidth: 1 },
  photoPin: { position: "absolute", top: 3, right: 3, width: 18, height: 18, borderRadius: 9,
    borderWidth: 1, borderColor: C.sky, backgroundColor: C.ink, alignItems: "center", justifyContent: "center" },
  attachment: { gap: 7, paddingTop: 10, borderTopWidth: 1, borderColor: C.mist },
  photoLabel: { ...body(700), fontSize: 14, color: C.white },
  optional: { ...body(400), color: C.sand },
  stagedPhoto: { height: 145, width: 216, maxWidth: "100%", borderRadius: 8, backgroundColor: C.void },
  photoActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
