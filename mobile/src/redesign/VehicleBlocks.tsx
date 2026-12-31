import React, { useEffect, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import LayoutGrid from "lucide-react-native/icons/layout-grid";
import List from "lucide-react-native/icons/list";

import { body, TYPE } from "./fonts";
import { SelectBox } from "./give/SelectBox";
import { Hatch } from "./Hatch";
import { ListPhoto, type ListPicture } from "./ListPhoto";
import { NavIcon } from "./NavIcon";
import { ScrollRegion } from "./ScrollRegion";
import { useSidebarWidth } from "./sidebarWidth";
import { nextTableSort, type Col, type TableSort } from "./Table";
import { C, LAYOUT, radius } from "./tokens";
import { Btn, Plate } from "./ui";
import { VehicleListName, type VehicleListIdentity } from "./VehicleListName";

type Layout = "list" | "grid";

/** Remember the desktop layout for each screen. The Submissions key also works with its earlier grid. */
export function useVehicleLayout(screen: "give" | "submissions" | "home" | "get-cover" | "history" | "my-covers" | "deal-outcomes", initial: Layout = "list") {
  const key = `${screen}.viewMode`;
  const [layout, setLayout] = useState<Layout>(initial);
  const changed = useRef(false);

  useEffect(() => {
    let live = true;
    void AsyncStorage.getItem(key).then(saved => {
      if (live && !changed.current && (saved === "grid" || saved === "list")) setLayout(saved);
    }).catch(() => {});  // silent-ok: a display preference: the default layout is kept
    return () => { live = false; };
  }, [key]);

  function change(next: Layout) {
    changed.current = true;
    setLayout(next);
    void AsyncStorage.setItem(key, next).catch(() => {});  // silent-ok: a display preference: the screen already shows the choice, only the next start forgets it
  }

  return { layout, change };
}

const modes = [
  { key: "list", label: "List", Icon: List },
  { key: "grid", label: "Blocks", Icon: LayoutGrid },
] as const;

export function VehicleLayoutSwitch({ layout, onChange }: { layout: Layout; onChange: (next: Layout) => void }) {
  return (
    <View role="group" accessibilityLabel="Vehicle layout" style={s.switch}>
      {modes.map(({ key, label, Icon }) => {
        const active = layout === key;
        const color = active ? C.void : C.paper;
        return (
          <Pressable key={key} accessibilityRole="button" aria-pressed={active} testID={`vehicle-layout-${key}`}
            onPress={() => onChange(key)} style={({ hovered }) => [s.choice, hovered && s.choiceHover,
              active && s.choiceActive]} accessibilityLabel={key === "list" ? "List view" : "Blocks view"}>
            <Icon size={16} color={color} aria-hidden />
            <Text style={[TYPE.textXs, { color }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function VehicleBlockSort<T>({ columns, sort, onChange, testID }: {
  columns: Col<T>[]; sort?: TableSort; onChange: (sort: TableSort | undefined) => void; testID: string;
}) {
  const options = columns.filter(column => column.sortValue).map(column => ({ value: column.key, label: column.label }));
  return (
    <>
      <SelectBox label="Sort by" value={sort?.key ?? null} options={options}
        onChange={key => { if (!key) onChange(undefined); else if (key !== sort?.key) onChange(nextTableSort(sort, key)); }} testID={testID} />
      {sort ? (
        <Btn small icon={sort.dir === 1 ? "up" : "downArrow"} label={sort.dir === 1 ? "Ascending" : "Descending"}
          onPress={() => onChange(nextTableSort(sort, sort.key))} testID={`${testID}-direction`} />
      ) : null}
    </>
  );
}

const GAP = 14;
const MIN_WIDTH = 300;

export function VehicleBlocks<T>({ rows, rowKey, label, empty, renderBlock, testID, onEnd }: {
  onEnd?: () => void;
  rows: T[]; rowKey: (row: T) => string; label: string; empty?: React.ReactNode;
  renderBlock: (row: T) => React.ReactNode;
  testID: string;
}) {
  const { width: viewport } = useWindowDimensions();
  const menu = useSidebarWidth();
  const [measured, setMeasured] = useState(0);
  const available = Math.max(1, measured || viewport - menu - 2 * LAYOUT.gutterDesk);
  const columns = Math.max(1, Math.min(4, Math.floor((available + GAP) / (MIN_WIDTH + GAP))));
  const width = Math.floor((available - GAP * (columns - 1)) / columns);

  return (
    <ScrollRegion onEnd={onEnd} style={s.scroll} contentContainerStyle={s.scrollContent} testID={testID} accessibilityLabel={label}>
      {rows.length ? (
        <View style={s.grid} onLayout={e => setMeasured(Math.floor(e.nativeEvent.layout.width))}>
          {rows.map(row => <View key={rowKey(row)} style={{ width }}>{renderBlock(row)}</View>)}
        </View>
      ) : empty}
    </ScrollRegion>
  );
}

export function VehicleBlock({ photo, photoBadge, vehicle, fallback, titleBadge, description, plate, plateAside, children, action, aside, onPress, testID }: {
  photo?: ListPicture; vehicle: VehicleListIdentity; fallback?: string; description: string; plate?: string | null; children: React.ReactNode;
  photoBadge?: React.ReactNode; titleBadge?: React.ReactNode; plateAside?: React.ReactNode;
  action: string; onPress: () => void; testID: string;
  /** A second action, over the picture: beside the card's own button, never inside it. */
  aside?: React.ReactNode;
}) {
  const block = (
    <Pressable accessibilityRole="button" onPress={onPress} testID={testID}
      style={({ hovered }) => [s.block, hovered && s.blockHover]}>
      <View style={s.photo}>
        <View style={StyleSheet.absoluteFill} aria-hidden>
          <ListPhoto photo={photo}>
            {uri => uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : <Hatch />}
          </ListPhoto>
        </View>
        {photoBadge ? <View style={s.photoBadge}>{photoBadge}</View> : null}
      </View>
      <View style={s.content}>
        <View style={s.identity}>
          <View style={s.titleRow}>
            <View style={s.blockName}><VehicleListName vehicle={vehicle} fallback={fallback} small /></View>
            {titleBadge}
          </View>
          {description ? <Text style={s.description}>{description}</Text> : null}
          {plateAside ? (
            <View style={s.plateRow}>
              {plate ? <Plate small text={plate} /> : null}
              <View style={s.plateAside}>{plateAside}</View>
            </View>
          ) : plate ? <Plate small text={plate} /> : null}
        </View>
        {children}
      </View>
      <View style={s.action}>
        <Text style={s.actionText}>{action}</Text>
        <NavIcon name="chevron" size={18} color={C.paper} />
      </View>
    </Pressable>
  );
  return aside ? <View style={s.withAside}>{block}<View style={s.aside}>{aside}</View></View> : block;
}

export function VehicleBlockStats({ items }: { items: { label: string; value: React.ReactNode }[] }) {
  return (
    <View style={s.stats} testID="vehicle-block-stats">
      {items.map(({ label, value }) => (
        <View key={label} style={s.stat}>
          <Text style={s.statLabel}>{label}</Text>
          {typeof value === "string" || typeof value === "number" ? <Text style={s.value}>{value}</Text> : value}
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  switch: { flexDirection: "row", alignSelf: "flex-start", gap: 2, padding: 2, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.ink },
  choice: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 11, minHeight: 31, borderRadius: 5 },
  choiceHover: { backgroundColor: C.slate },
  choiceActive: { backgroundColor: C.white },
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: { paddingBottom: 16 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  block: { flex: 1, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, backgroundColor: C.ink, overflow: "hidden" },
  withAside: { flex: 1 },
  aside: { position: "absolute", top: 9, right: 9, borderRadius: radius.nav, backgroundColor: C.ink },
  blockHover: { borderColor: C.fog, backgroundColor: C.head },
  photo: { position: "relative", width: "100%", aspectRatio: 16 / 9, backgroundColor: C.slate },
  photoBadge: { position: "absolute", top: 9, left: 9, right: 9, alignItems: "flex-start", pointerEvents: "box-none" },
  content: { flex: 1, gap: 12, padding: 16 },
  identity: { gap: 4 },
  titleRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", columnGap: 8, rowGap: 4 },
  blockName: { flexGrow: 1, flexBasis: 120, minWidth: 120 },
  plateRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  plateAside: { marginLeft: "auto" },
  description: { ...TYPE.textSm, color: C.paper },
  stats: { marginTop: "auto", flexDirection: "row", columnGap: 10, borderTopWidth: 1, borderColor: C.mist, paddingTop: 8 },
  stat: { flex: 1, minWidth: 0, gap: 2 },
  statLabel: { ...TYPE.textXs, color: C.paper },
  value: { ...TYPE.displaySm, fontSize: 20, lineHeight: 24, color: C.white },
  action: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, borderTopWidth: 1, borderColor: C.mist, paddingHorizontal: 16, paddingVertical: 11 },
  actionText: { ...TYPE.textSm, ...body(600), color: C.white },
});
