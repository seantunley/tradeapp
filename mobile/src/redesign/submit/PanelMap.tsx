/** Shared inspection illustration. Touch bounds and SVG tints use the same coordinates as the printed report. */
import React, { useEffect, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Image as Artwork } from "expo-image";
import Svg, { Circle, G, Path, Text as SvgText } from "react-native-svg";

import { Detailing } from "./Detailing";
import { PanelSuggestion } from "./ReconSuggestions";
import { ConditionParts } from "./ConditionParts";
import { type MarkedPanel, isDetail, isOtherPart, otherParts, manualValet, MECHANICAL, WHEELS, OTHER_MAX, panelDetails, panelError, panelConditions, panelCostTotal, PANELS, photoSlots, photographedParts, statesFor } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { phoneMotion, liftPanel } from "../phoneMotion";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { photoUri } from "@/src/utils/vehicle-detail";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Reveal } from "../Reveal";
import { C } from "../tokens";
import { useReduceMotion } from "../useReduceMotion";
import { Btn, Field } from "../ui";
import { rand } from "../format";

type PanelShape = { d: string; hit: [number, number, number, number]; label: [number, number] };
type DiagramView = "panels" | "interior" | "dashboard";
export type ConditionView = DiagramView | "wheels" | "mechanical" | "detailing";
const layout = require("../../../assets/images/body-panels.json") as {
  size: number; colors: Record<string, string>;
} & Record<DiagramView, Record<string, PanelShape>>;
const { size, colors } = layout;
export const PANEL_GEOMETRY = { ...layout.panels, ...layout.interior, ...layout.dashboard };
const art = {
  panels: require("../../../assets/images/body-panels.webp"),
  interior: require("../../../assets/images/condition-interior.webp"),
  dashboard: require("../../../assets/images/condition-dashboard.webp"),
};
export function viewFor(id?: string | null): ConditionView {
  if (isDetail(id)) return "detailing";
  if (id && isOtherPart(id)) {
    if (id.startsWith("interior_")) return "interior";
    if (id.startsWith("wheels_")) return "wheels";
    if (id.startsWith("mechanical_")) return "mechanical";
    return "panels";
  }
  if (id && WHEELS.includes(id)) return "wheels";
  if (id && Object.prototype.hasOwnProperty.call(MECHANICAL, id)) return "mechanical";
  return id && layout.dashboard[id] ? "dashboard" : id && layout.interior[id] ? "interior" : "panels";
}

const sections = [
  { key: "panels", label: "Exterior", icon: "M3 10l2.5-5h13l2.5 5M2 9l2 1h16l2-1M4 10l-1 2v6h18v-6l-1-2M5 18v2m14-2v2M6 13l2 1m10-1-2 1m-6 1h4" },
  { key: "interior", label: "Interior", icon: "M5 7L4 3q0-1 1-1h3l1 4-4 1ZM5 9l4-1 2 7h8q2 0 2 2v2H9q-2 0-2-2L5 9Zm5 10v3m8-3v3M8 22h12" },
  { key: "wheels", label: "Tyres & Rims", icon: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM12 5v7l6.6-2.2M12 12l4.1 5.7M12 12l-4.1 5.7M12 12 5.4 9.8" },
  { key: "mechanical", label: "Mechanical", icon: "M14 3a6 6 0 0 0-3.6 7.4l-7.2 7.2a2.3 2.3 0 0 0 3.2 3.2l7.2-7.2A6 6 0 0 0 21 6l-4 4-3-3 4-4a6 6 0 0 0-4 0Z" },
  { key: "detailing", label: "Detailing", icon: "M10 3l2.5 7L20 13l-7.5 2.5L10 23l-2.5-7.5L1 13l6.5-3zM19 1v7m-3.5-3.5h7" },
] as const;

export function ViewSwitcher({ view, change, marks, valet }: {
  valet?: number;
  view: ConditionView; change: (next: ConditionView) => void; marks: MarkedPanel[];
}) {
  const [width, setWidth] = useState(0);
  const compact = width < 560; // one row at every desktop width (#1536); two columns on the phone
  const tight = width / (compact ? 2 : 5) < 164;
  const iconSize = tight ? 17 : 20;
  const current = view === "dashboard" ? "interior" : view;
  const counts = { panels: 0, interior: 0, wheels: 0, mechanical: 0, detailing: valet == null ? 0 : 1 };
  for (const mark of marks) {
    const section = viewFor(mark.panel);
    counts[section === "dashboard" ? "interior" : section]++;
  }
  const subTab = (label: string, next: "interior" | "dashboard") => (
    <Pressable accessibilityRole="tab" accessibilityState={{ selected: view === next }} testID={"condition-" + label}
      onPress={() => change(next)} style={({ pressed }) => [s.subTab, view === next && s.activeSubTab, pressed && s.pressed]}>
      <Text style={[s.tabText, view === next && { color: C.green }]}>{label}</Text>
    </Pressable>
  );
  return <View style={s.switchers} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <View style={s.tabs} accessibilityRole="tablist" accessibilityLabel="Vehicle condition">
      {sections.map(({ key, label, icon }) => {
        const active = current === key;
        const count = counts[key];
        return <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: active }}
          accessibilityLabel={count ? label + ", " + count + " marked" : label} testID={"condition-" + label}
          onPress={() => change(key)} style={({ hovered, pressed }: any) => [s.tab, compact && s.compactTab, tight && s.tightTab,
            hovered && s.hoverTab, active && s.activeTab, pressed && s.pressed]}>
          <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24" aria-hidden>
            <Path d={icon} fill="none" stroke={active ? C.green : C.paper} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
          <Text style={[s.tabText, tight && { fontSize: 12 }, active && { color: C.green }]}>{label}</Text>
          {count > 0 ? <Text style={[s.count, tight && { minWidth: 18, paddingHorizontal: 3 }, active && s.activeCount]}>{count}</Text> : null}
          {active ? <View style={s.indicator} /> : null}
        </Pressable>;
      })}
    </View>
    {current === "interior" ? <View style={s.subTabs} accessibilityRole="tablist" accessibilityLabel="Interior views">
      {subTab("Overview", "interior")}
      {subTab("Dashboard", "dashboard")}
    </View> : null}
  </View>;
}

const pct = (value: number): `${number}%` => `${value * 100 / size}%`;
const colorOf = (mark: MarkedPanel) => colors[mark.state ?? "reading"] ?? "#FFBC43";
const NONE = "No damage";
const CLEAR = "No issues found";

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

export function PanelDiagram({ marks, valet, selected = null, hovered = null, focused = null, centered, children, view = viewFor(selected), openDash, fill }: {
  marks: MarkedPanel[]; valet?: number; selected?: string | null; hovered?: string | null; focused?: string | null;
  centered?: boolean; children?: React.ReactNode; view?: ConditionView; openDash?: () => void; fill?: boolean;
}) {
  if (view === "detailing") return <Detailing marks={marks} valet={valet} />;
  if (view === "wheels" || view === "mechanical") {
    return <ConditionParts mechanical={view === "mechanical"} marks={marks} selected={selected} fill={fill || centered} />;
  }
  return (
    <View style={[s.diagram, fill && { width: "100%" }, centered && s.carPhone]} role="group" accessibilityLabel={view === "panels" ? "Exterior, front at the top" : view === "dashboard" ? "Front cabin" : "Interior, front at the top"}>
      <Text style={s.orientation} aria-hidden>{view === "dashboard" ? "FRONT CABIN" : "↑ FRONT"}</Text>
      <View style={s.car} testID="panel-map-vehicle">
        <Text style={[s.sideLabel, { right: "100%" }]} aria-hidden>L</Text>
        <Text style={[s.sideLabel, { left: "100%" }]} aria-hidden>R</Text>
        <View pointerEvents="none" aria-hidden style={StyleSheet.absoluteFill}>
          <Artwork source={art[view]} style={StyleSheet.absoluteFill} contentFit="contain" />
          <Svg style={StyleSheet.absoluteFill} viewBox={`0 0 ${size} ${size}`} width="100%" height="100%">
            {Object.keys(layout[view]).map(id => {
              const { d, label: [x, y] } = PANEL_GEOMETRY[id];
              const index = marks.findIndex(p => p.panel === id);
              const color = index < 0 || selected === id ? C.green : colorOf(marks[index]);
              return <G key={id}>
                <Path d={d} testID={"panel-art-" + id} fill={color} fillOpacity={selected === id ? 0.04 : index >= 0 ? 0.28 : hovered === id ? 0.17 : 0}
                  stroke={color} strokeOpacity={index >= 0 || hovered === id ? 1 : 0} strokeWidth={3} />
                {selected === id ? (phoneMotion()
                  ? <path ref={liftPanel} d={d} fill={C.green} fillOpacity={0.09} stroke={C.green} strokeWidth={5} strokeLinejoin="round" />
                  : <SelectionGlow d={d} color={C.green} />) : null}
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
        {view === "interior" && openDash ? <Pressable style={s.openDash} onPress={openDash}
          accessibilityRole="button" accessibilityLabel="Open dashboard close-up" testID="open-dashboard">
          <View style={s.dashLabel}><Text style={s.tabText}>Dashboard  ↗</Text></View>
        </Pressable> : null}
        {children}
      </View>
      <Text style={s.orientation} aria-hidden>{view === "dashboard" ? "" : "REAR ↓"}</Text>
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
      <Text style={s.listTitle} accessibilityRole="header">Marked items</Text>
      {subtotal > 0 ? <Text style={[s.label, { color: C.green }]} testID="panel-subtotal">Condition recon {rand(subtotal)}</Text> : null}
    </View>
    {!marks.length ? <Text style={s.hint}>{empty}</Text> : null}
    {marks.map(mark => {
      const active = selected === mark.panel;
      const name = PANELS.find(([id]) => id === mark.panel)?.[1] ?? mark.panel;
      const value = [...panelDetails(mark), ...(mark.recon_zar ? [rand(mark.recon_zar)] : []), ...(mark.microns ? [mark.microns + " microns"] : [])].join(" · ");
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

export function InteractivePanelDiagram({ marks, valet, selected, onSelect, photoPanels = [], centered, view = viewFor(selected), openDash, fill }: {
  marks: MarkedPanel[]; valet?: number; selected: string | null; onSelect: (panel: string) => void; photoPanels?: string[]; centered?: boolean; view?: ConditionView; openDash?: () => void; fill?: boolean;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  if (view === "detailing") return <Detailing marks={marks} valet={valet} photoPanels={photoPanels} onPhoto={onSelect} />;
  if (view === "wheels" || view === "mechanical") {
    return <ConditionParts mechanical={view === "mechanical"} marks={marks} selected={selected}
      onSelect={onSelect} photoPanels={photoPanels} fill={fill || centered} />;
  }
  return <PanelDiagram fill={fill} view={view} openDash={openDash} marks={marks} selected={selected} hovered={hovered} focused={focused} centered={centered}>
    {PANELS.filter(([id]) => layout[view][id]).map(([id, label]) => {
      const [x, y, w, h] = PANEL_GEOMETRY[id].hit;
      const mark = marks.find(panel => panel.panel === id);
      const photo = photoPanels.includes(id);
      const on = selected === id;
      return <Pressable key={id} onPress={() => onSelect(id)} testID={`panel-${id}`} accessibilityRole="button"
        accessibilityLabel={`${label}${mark?.state ? `: ${panelDetails(mark).join(", ").toLowerCase()}` : ""}${photo ? ", photo attached" : ""}`}
        accessibilityHint={mark?.recon_zar ? `Recon cost ${rand(mark.recon_zar)}` : mark?.microns ? `Paint meter reading: ${mark.microns} microns` : undefined}
        accessibilityState={{ selected: on }} aria-pressed={on}
        onHoverIn={() => setHovered(id)} onHoverOut={() => setHovered(value => value === id ? null : value)}
        onFocus={() => setFocused(id)} onBlur={() => setFocused(value => value === id ? null : value)}
        style={[s.pn, { left: pct(x), top: pct(y), width: pct(w), height: pct(h) }]}>
        {view === "dashboard" && !mark && !on ? <View pointerEvents="none" style={s.hotspot}>
          <NavIcon name="plus" size={15} color={C.white} />
        </View> : null}
        {photo ? <View pointerEvents="none" style={s.photoPin}><NavIcon name="camera" size={11} color={C.white} /></View> : null}
      </Pressable>;
    })}
  </PanelDiagram>;
}

const NO_PHOTOS: Record<string, string> = {};

/** Up to three photos of a part: a new one takes the first free slot. The car's own (`saved`) are only shown: they can be
 *  added to, never replaced or removed (#1533). */
export function PartPhotos({ panel, name, photos, saved = NO_PHOTOS, pick, remove }: {
  panel: string; name: string; photos: Record<string, string>; saved?: Record<string, string>;
  pick: (slot: string, source?: "gallery") => void; remove: (slot: string) => void;
}) {
  const touch = isTouchScreen();
  const slots = photoSlots(panel);
  const free = slots.find(key => !photos[key] && !(key in saved));
  const count = slots.filter(key => photos[key] || key in saved).length;
  return <View style={s.attachment}>
    <Text style={s.photoLabel}>{panel.endsWith("_tyre") ? "Tyre" : panel.endsWith("_rim") ? "Rim" : isDetail(panel) || viewFor(panel) === "mechanical" ? name : "Panel"} photos <Text style={s.optional}>(optional) · {count} of 3</Text></Text>
    <View style={s.photoActions}>
      {slots.filter(key => key in saved).map(key => <View key={key} style={s.tile}>
        {saved[key] ? <Image source={{ uri: photoUri(saved[key]) }} resizeMode="cover" style={s.stagedPhoto} accessibilityLabel={"Saved photo of " + name} />
          : <Text style={s.hint}>The photo is unavailable.</Text>}
        <Text style={s.hint}>Already saved</Text>
      </View>)}
      {slots.filter(key => photos[key]).map(key => <View key={key} style={s.tile}>
        <Pressable accessibilityRole="button" onPress={() => pick(key)} accessibilityLabel={"Replace photo of " + name}>
          <Image source={{ uri: photos[key] }} resizeMode="cover" style={s.stagedPhoto} accessibilityLabel={"Photo of " + name} />
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => remove(key)} style={s.remove}>
          <Text style={s.hint}>Remove photo</Text>
        </Pressable>
      </View>)}
      {/* One tile: the camera on a phone, the file picker on a computer. A phone also gets the photo library as a
          round button in the tile's corner, as on the Photos step (#1076, owner 15 Dec 2026). It is a sibling of the
          tile, never inside it, so one tap never fires both. */}
      {free ? <View style={s.tile}>
        <Pressable style={({ hovered, focused }: any) => [s.add, touch ? { paddingTop: 44, paddingBottom: 8 } : { aspectRatio: 1.7 },
          (hovered || focused) && { borderColor: C.green }]} accessibilityRole="button"
          accessibilityLabel={touch ? "Take a photo of " + name : "Add a photo of " + name}
          testID="add-panel-photo" onPress={() => pick(free)}>
          <NavIcon name="camera" size={24} color={C.paper} />
          <Text style={s.hint}>Add photo</Text>
        </Pressable>
        {touch ? <Pressable accessibilityRole="button" style={s.gallery}
          accessibilityLabel={"Choose a photo of " + name + " from your photos"}
          testID="choose-panel-photo" onPress={() => pick(free, "gallery")}>
          <View style={s.galleryIcon}><NavIcon name="gallery" size={17} color={C.white} /></View>
        </Pressable> : null}
      </View> : null}
    </View>
  </View>;
}

export function PanelMap({ vm, desk, savedPhotos = NO_PHOTOS }: { vm: SubmitVehicleVM; desk: boolean; savedPhotos?: Record<string, string> }) {
  const photos = vm.panelPhotos ?? {};
  const pins = photographedParts(Object.keys({ ...savedPhotos, ...photos }));
  const navigation = useConditionNavigation(vm.markedPanels);
  const valet = manualValet((vm.reconItems ?? []).map(r => ({ category: r.category, amount_zar: Number(r.amount.replace(/,/g, "")) })));
  return <PanelEditor valet={valet} navigation={navigation} marks={vm.markedPanels} setMarks={vm.setMarkedPanels} desk={desk}
    removePhoto={vm.removePanelPhoto}
    photoPanels={vm.markedPanels.filter(({ panel }) => pins.includes(panel)).map(({ panel }) => panel)}
    attachment={(panel, name) => <PartPhotos panel={panel} name={name} photos={photos} saved={savedPhotos}
      pick={vm.pickPanelPhoto} remove={vm.removePanelPhoto} />} />;
}

const icons: Record<string, string> = {
  Other: "M3 21l5-1L21 7l-4-4L4 16zM14 6l4 4",
  "Uneven wear": "M2 16L12 5M5 21L21 3M13 20l9-10",
  Puncture: "M4 3l7 7-3 3 5-1 7 8M15 3l-1 4M20 10l-4 1",
  "Leaking shock": "M12 2Q6 10 6 15A6 6 0 0 0 18 15Q18 10 12 2Z",
  "Requires diagnosis": "M10 3a7 7 0 1 0 .01 14 7 7 0 1 0-.01-14M15 15l6 6",
  [NONE]: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 7-7",
  Cracked: "M15 2L8 10L14 13L8 22M8 10L3 8M14 13L21 10",
  Cloudy: "M6 18A4 4 0 0 1 5 10A7 7 0 0 1 19 11A4 4 0 0 1 18 18Z",
  Moisture: "M12 2Q6 10 6 15A6 6 0 0 0 18 15Q18 10 12 2Z",
  "Not working": "M3 3L21 21M9 18H15M10 22H14M10 3Q22 3 18 13M5 7Q3 13 9 16",
  Torn: "M3 18L9 9L12 14L21 3M6 22L12 16L15 19L20 13",
  Worn: "M4 6H20M5 12H10M14 12H19M8 18H16",
  Scratches: "M2 16L12 5M5 21L21 3M13 20l9-10",
  Dents: "M1 10Q5 6 9 12T23 12",
  Resprayed: "M3 4h10v8H3zM6 12L3 21h4l3-9M13 7h3v3h-3M19 5l3-2M19 9h4M19 12l3 2",
  "Needs replacing": "M3 3l4 1 8 9 2-1 5 6-4 4-6-5 1-2-9-8zM14 8l3-5 4-1-2 4 3 2-4 2-2 2M9 13l-7 7 2 2 7-7",
};

function Choice({ label, checked, press, mechanical }: { mechanical?: boolean; label: string; checked: boolean; press: () => void }) {
  const title = mechanical && label === NONE ? CLEAR : label;
  const color = checked ? C.green : colors[label] ?? (label === NONE ? C.paper : "#FFBC43");
  return <Pressable accessibilityRole="checkbox" aria-checked={checked} accessibilityState={{ checked }}
    accessibilityLabel={title} testID={"pstate-" + label} onPress={press}
    style={({ focused, hovered, pressed }: any) => [s.choice, Platform.OS === "web" && { minHeight: 39 }, s.half,
      { borderColor: focused ? C.white : checked ? color : hovered ? C.sand : C.fog,
        backgroundColor: checked ? color + "21" : pressed || hovered ? C.mist : C.ink }]}>
    <Svg width={20} height={20} viewBox="0 0 24 24" aria-hidden>
      <Path d={icons[label] ?? (label === "Stained" ? icons.Moisture : label === "Broken" ? icons.Cracked : icons.Dents)} fill="none" stroke={label === NONE && !checked ? C.paper : color}
        strokeLinecap="round" strokeLinejoin="round" strokeWidth={label === "Dents" ? 2.8 : 1.8} />
    </Svg>
    <Text style={[s.choiceLabel, checked && { color }]}>{title}</Text>
    {checked ? <View style={[s.tick, { backgroundColor: color }]}><NavIcon name="check" size={13} color={C.void} /></View> : null}
  </Pressable>;
}

function useConditionNavigation(marks: MarkedPanel[]) {
  const [{ view, sel }, setTarget] = useState<{ view: ConditionView; sel: string | null }>({ view: "panels", sel: null });
  const [collapsed, setCollapsed] = useState(false);
  const [listing, setListing] = useState(false);
  const select = (id: string) => {
    setTarget({ view: viewFor(id), sel: id });
    setCollapsed(false);
    setListing(false);
  };
  const change = (next: ConditionView) => {
    if (view === next) return;
    setTarget({ view: next, sel: marks.find(m => viewFor(m.panel) === next)?.panel ??
      (next === "wheels" ? WHEELS[0] : next === "mechanical" ? "suspension" : null) });
    setCollapsed(false);
    setListing(false);
  };
  return { view, sel, select, change, collapsed, setCollapsed, listing, setListing };
}

function PanelEditor({ marks, setMarks, desk, attachment, photoPanels, removePhoto, navigation, valet }: {
  valet?: number;
  removePhoto?: (id: string) => void;
  marks: MarkedPanel[]; setMarks: (next: MarkedPanel[]) => void; desk: boolean;
  attachment?: (panel: string, name: string) => React.ReactNode; photoPanels?: string[];
  navigation: ReturnType<typeof useConditionNavigation>;
}) {
  const { view, sel, select, change, collapsed, setCollapsed, listing, setListing } = navigation;
  const [width, setWidth] = useState<number>();
  const stacked = !desk || (width != null && width < 620);
  const partsTotal = desk ? 0 : panelCostTotal(marks);
  const choices = statesFor(sel);
  const tyre = sel?.endsWith("_tyre");
  const options = tyre ? [NONE, "Needs replacing"] : [NONE, ...choices.filter(item => item !== CLEAR)];
  const idx = PANELS.findIndex(([id]) => id === sel);
  const name = PANELS[idx]?.[1];
  const cur = marks.find(p => p.panel === sel);
  const otherItem = isOtherPart(sel);
  const section = view === "panels" ? "body" : view === "dashboard" ? "interior" : view;
  const available = section === "detailing" ? undefined : otherParts(section)
    .find(id => !marks.some(mark => mark.panel === id) && !photoPanels?.includes(id));
  const conditions = panelConditions(cur);
  const [costError, setCostError] = useState<string | null>(null);
  const wheel = view === "wheels";
  const mechanical = view === "mechanical";
  const defaultChecked = mechanical ? conditions.includes(CLEAR) : !conditions.length && !cur?.recon_zar;
  const position = wheel && sel && !otherItem ? sel.slice(0, sel.lastIndexOf("_")) : null;
  const amount = (kind: string) => marks.find(m => m.panel === position + "_" + kind)?.recon_zar ?? 0;
  const invalid = panelError(marks);
  const conditionLabel = mechanical ? "Condition" : wheel ? (tyre ? "Tyre condition" : "Rim condition") :
    sel?.endsWith("light") ? "Light condition" : sel?.includes("seat") ? "Seat condition" :
    sel === "steering_wheel" ? "Steering wheel condition" : view === "panels" ? "Panel condition" : "Part condition";
  const set = (items: string[], cost?: number, microns = cur?.microns ?? null,
    other = cur?.other, tread: number | null = cur?.tread_mm ?? null) => {
    if (!sel) return;
    setCostError(null);
    const [state, ...others] = choices.filter(item => items.includes(item) && !(item === CLEAR && cost));
    const next: MarkedPanel = { panel: sel, state: state ?? null, microns, ...(cur?.note ? { note: cur.note } : {}), ...(cost ? { recon_zar: cost } : {}),
      ...(items.includes("Other") ? { other: other ?? "" } : {}),
      ...(tread != null ? { tread_mm: tread } : {}),
      ...(others.length ? { additional_states: others } : {}) };
    const all = new Map(marks.map(mark => [mark.panel, mark]));
    if (state || microns || cost || tread != null) all.set(sel, next);
    else all.delete(sel);
    setMarks(PANELS.flatMap(([id]) => all.get(id) ?? []));
  };
  const toggle = (value: string) => {
    if (tyre) {
      // Explicit changes replace the legacy condition choice, not a saved measurement or note.
      // Cost-only edits still use the complete legacy vocabulary and preserve historical findings.
      set(value === NONE ? [] : ["Needs replacing"], value === NONE ? undefined : cur?.recon_zar);
      return;
    }
    const faults = conditions.filter(state => state !== CLEAR);
    const items = value === NONE ? (mechanical && !conditions.includes(CLEAR) ? [CLEAR] : []) :
      faults.includes(value) ? faults.filter(state => state !== value) : [...faults, value];
    set(items, value === NONE ? undefined : cur?.recon_zar);
  };
  const step = (delta: number) => {
    if (view === "detailing") return;
    const regular = wheel ? WHEELS : mechanical ? Object.keys(MECHANICAL) : Object.keys(layout[view]);
    const ids = [...regular, ...marks.filter(m => isOtherPart(m.panel) && viewFor(m.panel) === view).map(m => m.panel)];
    const i = sel ? ids.indexOf(sel) : delta > 0 ? -1 : 0;
    select(ids[(i + delta + ids.length) % ids.length]);
  };
  const prompt = (desk ? "Click" : "Tap") + " a panel to record damage or a recon cost";
  return <View style={s.outer} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <View style={[s.section, { flexWrap: "wrap" }]}>
      <Text style={s.title} accessibilityRole="header">Damage and repairs</Text>
      <Text style={s.hint}>{marks.length + (valet == null ? 0 : 1)} marked</Text>
      {partsTotal > 0 ? (
        <Text style={[s.label, { color: C.green }]} testID="panel-map-total">Parts {rand(partsTotal)}</Text>
      ) : null}
    </View>
    <ViewSwitcher marks={marks} view={view} change={change} valet={valet} />
    {view === "detailing" ? <Detailing marks={marks} setMarks={setMarks} valet={valet} attachment={attachment} photoPanels={photoPanels} /> :
    <View style={[s.dmg, stacked && s.dmgPhone]} testID="panel-map">
      <View style={[s.mapColumn, stacked && { width: "100%" }]}>
        {listing ? <View style={s.parts}>{PANELS.filter(([key]) => !isOtherPart(key) &&
          (viewFor(key) === view || (view === "interior" && viewFor(key) === "dashboard")))
          .map(([key, label]) => <Pressable key={key} accessibilityRole="button" testID={"choose-" + key}
            onPress={() => select(key)} style={({ hovered, focused }: any) => [s.part, !desk && s.touch, (hovered || focused) && { borderColor: C.green }]}>
            <Badge marks={marks} panel={key} />
            <Text style={s.panelName}>{label}</Text>
          </Pressable>)}</View> :
          <InteractivePanelDiagram view={view} openDash={() => change("dashboard")} marks={marks}
            selected={sel} onSelect={select} photoPanels={photoPanels} centered={stacked} fill />}
        {!wheel && !mechanical ? <Btn small kind="graphite" label={listing ? "Back to map" : "View parts list"}
          onPress={() => setListing(!listing)} testID="toggle-parts" /> : null}
        {available ? <Btn kind="graphite" label="Add other item" testID="add-other-part" onPress={() => select(available)} /> : null}
      </View>
      <View style={[s.ed, !stacked && s.wide]}>
        <View style={s.section}>
          {sel && !wheel && !mechanical ? <Badge marks={marks} panel={sel} /> : null}
          <Text style={[s.title, { flex: 1 }]} accessibilityRole="header" accessibilityLiveRegion="polite">
            {name || (view === "panels" ? "Select a panel" : "Select a part")}
          </Text>
          {sel === "right_front_seat" ? <Text style={s.hint}>Driver</Text> : null}
          {([-1, 1] as const).map(delta => <Pressable key={delta} accessibilityRole="button"
            accessibilityLabel={delta < 0 ? "Previous panel" : "Next panel"} onPress={() => step(delta)}
            style={({ pressed, hovered }: any) => [s.arrow, !desk && s.touch, (pressed || hovered) && { backgroundColor: C.mist }]}>
            <NavIcon name={delta < 0 ? "back" : "chevron"} color={C.paper} size={19} />
          </Pressable>)}
          {stacked && sel ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed }}
            accessibilityLabel={collapsed ? "Expand panel controls" : "Collapse panel controls"}
            onPress={() => setCollapsed(!collapsed)} style={[s.arrow, !desk && s.touch]}>
            <NavIcon name={collapsed ? "down" : "chevUp"} size={17} color={C.white} />
          </Pressable> : null}
        </View>
        {!sel ? <Text style={s.hint}>{prompt}</Text> : <Reveal open={!stacked || !collapsed} style={{ gap: 8 }}>
          {!otherItem ? <>
          <View style={s.section}>
            <Text style={s.label}>{conditionLabel}</Text>
            <Text style={s.hint}>{tyre ? "Select one" : "Select all that apply"}</Text>
          </View>
          {Array.from({ length: Math.ceil(options.length / 2) }, (_, i) => options.slice(i * 2, i * 2 + 2)).map(pair => <View key={pair[0]} style={s.pair}>
            {pair.map(label => <Choice key={label} label={label} mechanical={mechanical}
              checked={label === NONE ? defaultChecked : conditions.includes(label)}
              press={() => toggle(label)} />)}
          </View>)}
          {tyre && conditions.some(value => value !== "Needs replacing") ? <Text style={s.hint}>
            Previously recorded: {panelDetails(cur ?? {}).join(" · ")}
          </Text> : null}
          </> : null}
          {otherItem || (!tyre && conditions.includes("Other")) ? <>
            <Text style={s.label}>{otherItem ? "Item and issue" : mechanical ? "Describe other issue" : "Describe other damage"}</Text>
            <Field value={cur?.other ?? ""} maxLength={OTHER_MAX} testID="panel-other" accessibilityLabel="Other description"
              placeholder="Required" bad={!!cur && !cur.other?.trim()}
              onChangeText={text => set(otherItem ? ["Other"] : conditions, cur?.recon_zar, cur?.microns, text)} />
            {otherItem && cur ? <Btn small kind="graphite" label="Remove item" testID="remove-other-part" onPress={() => {
              set([]);
              if (removePhoto) photoSlots(sel).forEach(removePhoto);
              step(1);
            }} /> : null}
          </> : null}
          <View style={s.cost}>
            <View style={s.pair}>
              <View style={[s.half, tyre && { flex: 1, flexBasis: "100%" }, { gap: 6 }]}>
                <Text style={s.label}>Recon cost <Text style={s.hint}>(optional)</Text></Text>
                <Field prefix="R" value={cur?.recon_zar ? rand(cur.recon_zar).slice(2) : ""} keyboardType="number-pad"
                  placeholder="0" accessibilityLabel="Panel recon cost in rand" testID="panel-cost"
                  onChangeText={value => {
                    const raw = value.trim().replace(/^R/i, "").replace(/\s/g, "");
                    if (!/^\d*$/.test(raw) || Number(raw) > 10_000_000) {
                      setCostError(sel);
                      return;
                    }
                    set(otherItem ? ["Other"] : conditions, Number(raw));
                  }} />
              </View>
            </View>
            {costError === sel ? <Text accessibilityRole="alert" style={s.hint}>Amount unchanged. Enter whole rand up to R 10 000 000.</Text>
              : <Text style={s.hint}>Included in the recon estimate automatically.</Text>}
            {!otherItem ? <PanelSuggestion key={sel} panel={sel} /> : null}
            {cur?.microns ? <View style={s.section}>
              <Text style={s.hint}>Previous reading · {cur.microns} µm</Text>
              <Btn small kind="graphite" label="Remove reading" onPress={() => set(conditions, cur.recon_zar, null)} />
            </View> : null}
          </View>
          {name && (cur || photoPanels?.includes(sel)) ? attachment?.(sel, name) : attachment ?
            <Text style={s.hint}>Mark damage or enter a recon cost to add photos.</Text> : null}
        </Reveal>}
        {position ? <View style={[s.section, { justifyContent: "space-between", flexWrap: "wrap" }]}>
          <Text style={s.hint}>Tyre {rand(amount("tyre"))}</Text>
          <Text style={s.hint}>Rim {rand(amount("rim"))}</Text>
          <Text style={s.label}>Wheel total {rand(amount("tyre") + amount("rim"))}</Text>
        </View> : mechanical ? <Text style={s.label}>Mechanical subtotal {rand(panelCostTotal(marks.filter(m => viewFor(m.panel) === "mechanical")))}</Text> : null}
        {invalid ? <Text accessibilityRole="alert" style={[s.hint, { color: C.red }]}>{invalid}</Text> : null}
        <PanelReadings marks={marks} selected={sel} onSelect={select} />
      </View>
    </View>}
  </View>;
}

const s = StyleSheet.create({
  outer: { gap: 12 },
  switchers: { width: "100%", gap: 6 },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tab: { flexGrow: 1, flexBasis: 0, minWidth: 0, minHeight: 46, flexDirection: "row", alignItems: "center",
    justifyContent: "center", gap: 7, borderRadius: 10, borderWidth: 1, borderColor: C.white + "29",
    backgroundColor: C.slate, paddingHorizontal: 5, paddingVertical: 7 },
  compactTab: { flexBasis: "45%" },
  tightTab: { gap: 4, paddingHorizontal: 3 },
  hoverTab: { borderColor: C.fog, backgroundColor: C.mist },
  activeTab: { backgroundColor: C.greenTint, borderColor: C.green },
  pressed: { opacity: 0.75 },
  indicator: { position: "absolute", bottom: 0, width: 32, height: 3, borderRadius: 2, backgroundColor: C.green },
  tabText: { ...body(700), fontSize: 13, color: C.white, textAlign: "center", flexShrink: 1 },
  count: { ...body(700), fontSize: 12, color: C.paper, textAlign: "center", minWidth: 20, lineHeight: 20,
    paddingHorizontal: 5, borderRadius: 10, overflow: "hidden", backgroundColor: C.washGlyph },
  activeCount: { color: C.ink, backgroundColor: C.green },
  subTabs: { flexDirection: "row", alignSelf: "center", maxWidth: "100%", borderBottomWidth: 1, borderColor: C.mist },
  subTab: { minHeight: 44, flexShrink: 1, paddingHorizontal: 16, justifyContent: "center", borderBottomWidth: 2, borderColor: "transparent" },
  activeSubTab: { borderColor: C.green },
  openDash: { position: "absolute", top: "6%", left: "28%", width: "44%", height: "19%",
    alignItems: "center", justifyContent: "center" },
  dashLabel: { backgroundColor: C.overPhoto, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8 },
  hotspot: { alignItems: "center", justifyContent: "center", width: 23, height: 23, backgroundColor: C.overPhoto,
    borderColor: C.white, borderWidth: 1, borderRadius: 12 },

  dmg: { flexDirection: "row", alignItems: "flex-start", gap: 18 },
  dmgPhone: { flexDirection: "column", alignItems: "stretch", gap: 14 },
  mapColumn: { width: "50%", gap: 8, alignItems: "center" },
  parts: { width: "100%", flexDirection: "row", flexWrap: "wrap", gap: 6 },
  part: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderRadius: 7, borderColor: C.fog,
    width: "48%", paddingHorizontal: 8, minHeight: 42 },
  diagram: { width: "50%", maxWidth: 530, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 },
  carPhone: { width: "100%", maxWidth: 390, alignSelf: "center" },
  car: { width: "100%", aspectRatio: 1 },
  orientation: { ...body(700), color: C.paper, letterSpacing: 2.6, fontSize: 11, lineHeight: 16 },
  sideLabel: { ...body(700), color: C.paper, position: "absolute", top: "49%", width: 14, textAlign: "center", fontSize: 12 },
  pn: { position: "absolute", alignItems: "center", justifyContent: "center", backgroundColor: "transparent" },
  section: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  title: { ...heading(700), fontSize: 21, lineHeight: 27, color: C.white },
  label: { ...body(700), fontSize: 15, lineHeight: 21, color: C.white },
  hint: { ...body(400), color: "#BEC1C6", fontSize: 13, lineHeight: 18, flexShrink: 1 },
  touch: { minWidth: 44, minHeight: 44 },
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
  tile: { width: "31%", minWidth: 78 },
  gallery: { position: "absolute", top: 0, right: 0, width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  galleryIcon: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: C.mist,
    backgroundColor: C.overPhoto, alignItems: "center", justifyContent: "center" },
  stagedPhoto: { width: "100%", aspectRatio: 1.45, borderRadius: 8, backgroundColor: C.void },
  remove: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  add: { minHeight: 66, borderWidth: 1, borderRadius: 8, borderStyle: "dashed",
    borderColor: C.sand, gap: 4, alignItems: "center", justifyContent: "center" },
  photoActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
